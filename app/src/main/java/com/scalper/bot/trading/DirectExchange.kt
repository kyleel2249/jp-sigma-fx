package com.scalper.bot.trading

import com.scalper.bot.data.ApiClient
import com.scalper.bot.data.HttpResult
import com.scalper.bot.data.Instrument
import com.scalper.bot.data.VenueCredentials
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import org.json.JSONObject
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import javax.net.ssl.SSLHandshakeException

/** Transport seam so the direct clients can be tested without a network. */
interface DirectHttp {
    suspend fun send(method: String, url: String, headers: Map<String, String>, body: String?): HttpResult
}

object DefaultDirectHttp : DirectHttp {
    override suspend fun send(method: String, url: String, headers: Map<String, String>, body: String?): HttpResult =
        ApiClient.send(method, url, headers, body)
}

enum class DirectStatus {
    /** The exchange confirmed the order. */
    ACCEPTED,
    /** The exchange (or local sizing) refused the order; nothing was opened. */
    REJECTED,
    /** The request provably never reached the exchange (DNS/connect/TLS failure); safe to retry. */
    NOT_SENT,
    /** The request may have reached the exchange but no answer arrived; must be reconciled by client order id, never retried blindly. */
    AMBIGUOUS
}

data class DirectOutcome(val status: DirectStatus, val exchangeOrderId: String?, val message: String) {
    val accepted: Boolean get() = status == DirectStatus.ACCEPTED
}

data class DirectOrder(
    val clientOrderId: String, val symbol: String, val side: String,
    val capitalUsd: Double, val leverage: Int, val tpPercent: Double, val slPercent: Double,
    /** Optional ceiling on position size, below capital x leverage. */
    val maxNotionalUsd: Double? = null
)

sealed interface OrderLookup {
    data class Found(val status: String, val exchangeOrderId: String?, val avgPrice: Double?) : OrderLookup
    object NotFound : OrderLookup
    object Unknown : OrderLookup
}

data class ExchangePosition(
    val symbol: String, val side: String, val size: Double, val entryPrice: Double,
    val stopLoss: Double?, val takeProfit: Double?, val notionalUsd: Double
) {
    /** Protected only when the exchange itself reports a stop-loss on the position. A take-profit alone is not protection. */
    val isProtected: Boolean get() = stopLoss != null
}

/** Pure normalisers for open-position payloads (mirrors backend/functions/_lib/positions.js). */
object ExchangePositions {
    private fun pos(v: String?): Double? = v?.toDoubleOrNull()?.takeIf { it.isFinite() && it > 0.0 }

    fun fromBybit(body: String): List<ExchangePosition>? {
        val root = try { JSONObject(body) } catch (_: Exception) { return null }
        if (root.optInt("retCode", -1) != 0) return null
        val list = root.optJSONObject("result")?.optJSONArray("list") ?: return null
        val out = ArrayList<ExchangePosition>()
        for (i in 0 until list.length()) {
            val p = list.optJSONObject(i) ?: continue
            val size = pos(p.optString("size")) ?: continue
            val side = when (p.optString("side")) { "Buy" -> "LONG"; "Sell" -> "SHORT"; else -> continue }
            val symbol = p.optString("symbol").takeIf { it.isNotEmpty() } ?: continue
            val mark = pos(p.optString("markPrice")) ?: 0.0
            out += ExchangePosition(
                symbol, side, size, pos(p.optString("avgPrice")) ?: 0.0,
                pos(p.optString("stopLoss")), pos(p.optString("takeProfit")),
                pos(p.optString("positionValue")) ?: (size * mark)
            )
        }
        return out
    }

    fun fromBitget(body: String): List<ExchangePosition>? {
        val root = try { JSONObject(body) } catch (_: Exception) { return null }
        if (root.optString("code") != "00000") return null
        val data = root.optJSONArray("data") ?: return null
        val out = ArrayList<ExchangePosition>()
        for (i in 0 until data.length()) {
            val p = data.optJSONObject(i) ?: continue
            val size = pos(p.optString("total")) ?: continue
            val side = when (p.optString("holdSide")) { "long" -> "LONG"; "short" -> "SHORT"; else -> continue }
            val symbol = p.optString("symbol").takeIf { it.isNotEmpty() } ?: continue
            val entry = pos(p.optString("openPriceAvg")) ?: 0.0
            val mark = pos(p.optString("markPrice")) ?: entry
            out += ExchangePosition(symbol, side, size, entry, pos(p.optString("stopLoss")), pos(p.optString("takeProfit")), size * mark)
        }
        return out
    }

    /** The backend's /api/positions payload. */
    fun fromBackend(body: String): List<ExchangePosition>? {
        val root = try { JSONObject(body) } catch (_: Exception) { return null }
        if (!root.optBoolean("ok", false)) return null
        val arr = root.optJSONArray("positions") ?: return null
        val out = ArrayList<ExchangePosition>()
        for (i in 0 until arr.length()) {
            val p = arr.optJSONObject(i) ?: continue
            val symbol = p.optString("symbol").takeIf { it.isNotEmpty() } ?: continue
            val side = p.optString("side").takeIf { it == "LONG" || it == "SHORT" } ?: continue
            fun opt(key: String): Double? = if (p.isNull(key) || !p.has(key)) null else p.optDouble(key).takeIf { it.isFinite() && it > 0.0 }
            out += ExchangePosition(symbol, side, p.optDouble("size", 0.0), p.optDouble("entryPrice", 0.0), opt("stopLoss"), opt("takeProfit"), p.optDouble("notionalUsd", 0.0))
        }
        return out
    }
}

/**
 * Signed, direct-to-exchange execution for Bybit v5 and Bitget v2 USDT perpetuals, used only when the backend cannot
 * carry an order. It mirrors backend/functions/api/orders.js: explicit leverage first, then a market order with
 * exchange-side take-profit and structural stop-loss (see [EntryStopPolicy]), using the client order id as the exchange-side
 * idempotency key.
 */
class DirectExchange(
    private val http: DirectHttp = DefaultDirectHttp,
    private val clock: () -> Long = { System.currentTimeMillis() },
    /** How long a post-only entry may rest before falling back to a market order. Null or zero sends a market order at once. */
    private val makerWaitMs: (() -> Long)? = null
) {
    companion object {
        const val BYBIT = "https://api.bybit.com"
        const val BITGET = "https://api.bitget.com"
        const val MARKET_SUFFIX = "m"
        private val SYMBOL = Regex("^[A-Z0-9]{3,20}$")
        private val CLIENT_ID = Regex("^[A-Za-z0-9_-]{8,50}$")
        private val NOT_FOUND = Regex("not\\s*exist|not\\s*found", RegexOption.IGNORE_CASE)

        /** True only for failures that happen before any request bytes can have reached the exchange. */
        fun definitelyNotSent(e: Throwable): Boolean =
            e is UnknownHostException || e is ConnectException || e is SSLHandshakeException ||
                (e is SocketTimeoutException && e.message.orEmpty().contains("connect", ignoreCase = true))

        fun describe(e: Throwable): String = (e.message ?: e.javaClass.simpleName).take(100)
    }

    private sealed interface Reply {
        class Got(val r: HttpResult) : Reply
        class Failed(val e: Exception) : Reply
    }

    private suspend fun call(method: String, url: String, headers: Map<String, String>, body: String?): Reply =
        try { Reply.Got(http.send(method, url, headers, body)) }
        catch (e: CancellationException) { throw e }
        catch (e: Exception) { Reply.Failed(e) }

    private fun json(s: String): JSONObject? = try { JSONObject(s) } catch (_: Exception) { null }

    suspend fun place(exchange: String, c: VenueCredentials, o: DirectOrder, inst: Instrument, price: Double): DirectOutcome = when (exchange.lowercase()) {
        "bybit" -> placeBybit(c, o, inst, price)
        "bitget" -> placeBitget(c, o, inst, price)
        else -> DirectOutcome(DirectStatus.REJECTED, null, "Unsupported exchange for direct execution.")
    }

    suspend fun placeBybit(c: VenueCredentials, o: DirectOrder, inst: Instrument, price: Double): DirectOutcome {
        if (!SYMBOL.matches(o.symbol) || !CLIENT_ID.matches(o.clientOrderId)) return DirectOutcome(DirectStatus.REJECTED, null, "Invalid symbol or client order id.")
        val sized = OrderMath.size(inst, o.side, o.capitalUsd, o.leverage, o.tpPercent, o.slPercent, price, o.maxNotionalUsd)
        val s = sized.order ?: return DirectOutcome(DirectStatus.REJECTED, null, sized.error ?: "Order sizing failed.")

        val levBody = JSONObject().put("category", "linear").put("symbol", o.symbol)
            .put("buyLeverage", o.leverage.toString()).put("sellLeverage", o.leverage.toString()).toString()
        when (val lev = call("POST", "$BYBIT/v5/position/set-leverage", DirectSigner.bybitHeaders(c.apiKey, c.secret, levBody, clock()), levBody)) {
            is Reply.Failed -> return DirectOutcome(DirectStatus.NOT_SENT, null, "Bybit unreachable while setting leverage: ${describe(lev.e)}")
            is Reply.Got -> {
                val code = json(lev.r.body)?.optInt("retCode", -1) ?: -1
                // 110043 means the leverage already has the requested value.
                if (code != 0 && code != 110043) return DirectOutcome(DirectStatus.REJECTED, null, "bybit_leverage_rejected:$code")
            }
        }

        val long = o.side == "LONG"
        val body = JSONObject().put("category", "linear").put("symbol", o.symbol).put("side", if (long) "Buy" else "Sell")
            .put("orderType", "Market").put("qty", s.qty).put("takeProfit", s.takeProfit).put("stopLoss", s.stopLoss)
            .put("orderLinkId", o.clientOrderId).toString()
        return when (val reply = call("POST", "$BYBIT/v5/order/create", DirectSigner.bybitHeaders(c.apiKey, c.secret, body, clock()), body)) {
            is Reply.Failed ->
                if (definitelyNotSent(reply.e)) DirectOutcome(DirectStatus.NOT_SENT, null, "Bybit unreachable: ${describe(reply.e)}")
                else DirectOutcome(DirectStatus.AMBIGUOUS, null, "Bybit order outcome unknown (${describe(reply.e)}); it will be reconciled by client order id.")
            is Reply.Got -> {
                val j = json(reply.r.body)
                when {
                    j == null ->
                        if (reply.r.code >= 500) DirectOutcome(DirectStatus.AMBIGUOUS, null, "Bybit answered HTTP ${reply.r.code}; outcome unknown.")
                        else DirectOutcome(DirectStatus.REJECTED, null, "Bybit answered HTTP ${reply.r.code}.")
                    j.optInt("retCode", -1) == 0 ->
                        DirectOutcome(DirectStatus.ACCEPTED, j.optJSONObject("result")?.optString("orderId")?.takeIf { it.isNotEmpty() }, "Bybit order accepted via direct route.")
                    else -> DirectOutcome(DirectStatus.REJECTED, null, "bybit_rejected:${j.optInt("retCode", -1)} ${j.optString("retMsg")}".trim())
                }
            }
        }
    }

    suspend fun placeBitget(c: VenueCredentials, o: DirectOrder, inst: Instrument, price: Double): DirectOutcome {
        if (!SYMBOL.matches(o.symbol) || !CLIENT_ID.matches(o.clientOrderId)) return DirectOutcome(DirectStatus.REJECTED, null, "Invalid symbol or client order id.")
        if (c.extra.isBlank()) return DirectOutcome(DirectStatus.REJECTED, null, "Bitget passphrase is missing from the vault.")
        val sized = OrderMath.size(inst, o.side, o.capitalUsd, o.leverage, o.tpPercent, o.slPercent, price, o.maxNotionalUsd)
        val s = sized.order ?: return DirectOutcome(DirectStatus.REJECTED, null, sized.error ?: "Order sizing failed.")

        val levPath = "/api/v2/mix/account/set-leverage"
        val levBody = JSONObject().put("productType", "USDT-FUTURES").put("symbol", o.symbol).put("marginCoin", "USDT")
            .put("leverage", o.leverage.toString()).toString()
        when (val lev = call("POST", BITGET + levPath, DirectSigner.bitgetHeaders(c.apiKey, c.secret, c.extra, "POST", levPath, levBody, clock()), levBody)) {
            is Reply.Failed -> return DirectOutcome(DirectStatus.NOT_SENT, null, "Bitget unreachable while setting leverage: ${describe(lev.e)}")
            is Reply.Got -> {
                val code = json(lev.r.body)?.optString("code").orEmpty()
                if (code != "00000") return DirectOutcome(DirectStatus.REJECTED, null, "bitget_leverage_rejected:${code.ifEmpty { lev.r.code.toString() }}")
            }
        }

        val path = "/api/v2/mix/order/place-order"
        val long = o.side == "LONG"
        var marketId = o.clientOrderId
        val wait = makerWaitMs?.invoke() ?: 0L
        if (wait > 0L && o.clientOrderId.length < 50) {
            when (val maker = makerEntry(c, o, inst, s, wait)) {
                is Maker.Done -> return maker.outcome
                Maker.FallBack -> marketId = o.clientOrderId + MARKET_SUFFIX
                Maker.Skipped -> Unit
            }
        }
        val body = JSONObject().put("productType", "USDT-FUTURES").put("symbol", o.symbol).put("marginMode", "crossed").put("marginCoin", "USDT")
            .put("size", s.qty).put("side", if (long) "buy" else "sell").put("tradeSide", "open").put("orderType", "market").put("force", "GTC")
            .put("clientOid", marketId).put("presetStopSurplusPrice", s.takeProfit).put("presetStopLossPrice", s.stopLoss).toString()
        return when (val reply = call("POST", BITGET + path, DirectSigner.bitgetHeaders(c.apiKey, c.secret, c.extra, "POST", path, body, clock()), body)) {
            is Reply.Failed ->
                if (definitelyNotSent(reply.e)) DirectOutcome(DirectStatus.NOT_SENT, null, "Bitget unreachable: ${describe(reply.e)}")
                else DirectOutcome(DirectStatus.AMBIGUOUS, null, "Bitget order outcome unknown (${describe(reply.e)}); it will be reconciled by client order id.")
            is Reply.Got -> {
                val j = json(reply.r.body)
                when {
                    j == null ->
                        if (reply.r.code >= 500) DirectOutcome(DirectStatus.AMBIGUOUS, null, "Bitget answered HTTP ${reply.r.code}; outcome unknown.")
                        else DirectOutcome(DirectStatus.REJECTED, null, "Bitget answered HTTP ${reply.r.code}.")
                    j.optString("code") == "00000" -> {
                        val id = j.optJSONObject("data")?.optString("orderId").orEmpty()
                        if (id.isNotEmpty()) DirectOutcome(DirectStatus.ACCEPTED, id, "Bitget order accepted via direct route.")
                        else DirectOutcome(DirectStatus.AMBIGUOUS, null, "Bitget acknowledged without an order id; outcome unknown.")
                    }
                    else -> DirectOutcome(DirectStatus.REJECTED, null, "bitget_order_rejected:${j.optString("code")} ${j.optString("msg")}".trim())
                }
            }
        }
    }

    private sealed interface Maker {
        class Done(val outcome: DirectOutcome) : Maker
        /** The post-only order is provably gone with nothing filled; a market order is safe. */
        object FallBack : Maker
        /** No post-only order was sent. */
        object Skipped : Maker
    }

    private data class Detail(val state: String, val filled: Double, val orderId: String)

    private suspend fun signedGet(c: VenueCredentials, path: String): Reply =
        call("GET", BITGET + path, DirectSigner.bitgetHeaders(c.apiKey, c.secret, c.extra, "GET", path, "", clock()), null)

    private suspend fun signedPost(c: VenueCredentials, path: String, body: String): Reply =
        call("POST", BITGET + path, DirectSigner.bitgetHeaders(c.apiKey, c.secret, c.extra, "POST", path, body, clock()), body)

    private suspend fun detail(c: VenueCredentials, symbol: String, clientOid: String): Detail? {
        val reply = signedGet(c, "/api/v2/mix/order/detail?symbol=$symbol&productType=USDT-FUTURES&clientOid=$clientOid") as? Reply.Got ?: return null
        val d = json(reply.r.body)?.takeIf { it.optString("code") == "00000" }?.optJSONObject("data") ?: return null
        return Detail(d.optString("state").lowercase(), d.optString("baseVolume").toDoubleOrNull() ?: 0.0, d.optString("orderId"))
    }

    /** Rests a post-only order at the touch, waits, then cancels. Any unknown state is reported as AMBIGUOUS, never re-sent. */
    private suspend fun makerEntry(c: VenueCredentials, o: DirectOrder, inst: Instrument, s: SizedOrder, waitMs: Long): Maker {
        val quote = call("GET", "$BITGET/api/v2/mix/market/ticker?productType=USDT-FUTURES&symbol=${o.symbol}", emptyMap(), null) as? Reply.Got
            ?: return Maker.Skipped
        val root = json(quote.r.body) ?: return Maker.Skipped
        val row = root.optJSONArray("data")?.optJSONObject(0) ?: root.optJSONObject("data") ?: return Maker.Skipped
        val long = o.side == "LONG"
        val touch = row.optString(if (long) "bidPr" else "askPr").toDoubleOrNull()?.takeIf { it > 0.0 } ?: return Maker.Skipped
        val body = JSONObject().put("productType", "USDT-FUTURES").put("symbol", o.symbol).put("marginMode", "crossed").put("marginCoin", "USDT")
            .put("size", s.qty).put("side", if (long) "buy" else "sell").put("tradeSide", "open").put("orderType", "limit").put("force", "post_only")
            .put("price", OrderMath.format(OrderMath.roundToTick(touch, inst.tickSize), inst.tickSize))
            .put("clientOid", o.clientOrderId).put("presetStopSurplusPrice", s.takeProfit).put("presetStopLossPrice", s.stopLoss).toString()
        fun unknown(why: String) = Maker.Done(DirectOutcome(DirectStatus.AMBIGUOUS, null, "Bitget post-only order outcome unknown ($why); it will be reconciled by client order id."))
        when (val reply = signedPost(c, "/api/v2/mix/order/place-order", body)) {
            is Reply.Failed ->
                return if (definitelyNotSent(reply.e)) Maker.Done(DirectOutcome(DirectStatus.NOT_SENT, null, "Bitget unreachable: ${describe(reply.e)}"))
                else unknown(describe(reply.e))
            is Reply.Got -> {
                val j = json(reply.r.body) ?: return unknown("HTTP ${reply.r.code}")
                if (j.optString("code") != "00000") return if (reply.r.code >= 500) unknown("HTTP ${reply.r.code}") else Maker.FallBack
            }
        }
        fun filled(d: Detail, text: String) = Maker.Done(DirectOutcome(DirectStatus.ACCEPTED, d.orderId.ifEmpty { null }, text))
        repeat((waitMs / 1_000L).toInt().coerceAtLeast(1)) {
            delay(1_000L)
            val d = detail(c, o.symbol, o.clientOrderId)
            if (d != null && d.state == "filled") return filled(d, "Bitget post-only entry filled.")
        }
        signedPost(c, "/api/v2/mix/order/cancel-order",
            JSONObject().put("productType", "USDT-FUTURES").put("symbol", o.symbol).put("marginCoin", "USDT").put("clientOid", o.clientOrderId).toString())
        val last = detail(c, o.symbol, o.clientOrderId) ?: return unknown("state unreadable after cancel")
        return when {
            last.state == "filled" -> filled(last, "Bitget post-only entry filled.")
            last.state.startsWith("cancel") && last.filled > 0.0 -> filled(last, "Bitget post-only entry partly filled; the rest was cancelled.")
            last.state.startsWith("cancel") -> Maker.FallBack
            else -> unknown("still ${last.state} after cancel")
        }
    }

    /** Closes [qty] of an open Bitget position at market. Tries hedge mode first, then one-way reduce-only. */
    suspend fun closePartial(c: VenueCredentials, symbol: String, side: String, qty: String, clientOid: String): DirectOutcome {
        if (!SYMBOL.matches(symbol) || !CLIENT_ID.matches(clientOid) || c.extra.isBlank()) return DirectOutcome(DirectStatus.REJECTED, null, "Invalid partial close request.")
        val long = side == "LONG"
        fun base() = JSONObject().put("productType", "USDT-FUTURES").put("symbol", symbol).put("marginMode", "crossed").put("marginCoin", "USDT")
            .put("size", qty).put("orderType", "market").put("clientOid", clientOid)
        val hedge = base().put("side", if (long) "buy" else "sell").put("tradeSide", "close").toString()
        val oneWay = base().put("side", if (long) "sell" else "buy").put("reduceOnly", "YES").toString()
        var last = DirectOutcome(DirectStatus.REJECTED, null, "Partial close refused.")
        for (body in listOf(hedge, oneWay)) {
            when (val reply = signedPost(c, "/api/v2/mix/order/place-order", body)) {
                is Reply.Failed -> return if (definitelyNotSent(reply.e)) DirectOutcome(DirectStatus.NOT_SENT, null, describe(reply.e))
                    else DirectOutcome(DirectStatus.AMBIGUOUS, null, describe(reply.e))
                is Reply.Got -> {
                    val j = json(reply.r.body) ?: return DirectOutcome(DirectStatus.AMBIGUOUS, null, "HTTP ${reply.r.code}")
                    if (j.optString("code") == "00000") return DirectOutcome(DirectStatus.ACCEPTED, j.optJSONObject("data")?.optString("orderId"), "Partial close accepted.")
                    last = DirectOutcome(DirectStatus.REJECTED, null, "${j.optString("code")} ${j.optString("msg")}".trim())
                    val modeMismatch = j.optString("code") == "40774" || j.optString("msg").contains("unilateral", ignoreCase = true)
                    if (!modeMismatch) return last
                }
            }
        }
        return last
    }

    /** Did the order with this client id reach the exchange? Used to resolve AMBIGUOUS outcomes without ever resubmitting. */
    suspend fun lookupOrder(exchange: String, c: VenueCredentials, symbol: String, clientOrderId: String): OrderLookup {
        val first = lookupOne(exchange, c, symbol, clientOrderId)
        if (makerWaitMs == null || !exchange.equals("bitget", true) || clientOrderId.length >= 50) return first
        if (first == OrderLookup.Unknown || (first is OrderLookup.Found && !first.status.lowercase().contains("cancel"))) return first
        // A post-only entry that fell back to market lives under the suffixed id.
        return when (val second = lookupOne(exchange, c, symbol, clientOrderId + MARKET_SUFFIX)) {
            is OrderLookup.Found -> second
            OrderLookup.NotFound -> first
            OrderLookup.Unknown -> OrderLookup.Unknown
        }
    }

    private suspend fun lookupOne(exchange: String, c: VenueCredentials, symbol: String, clientOrderId: String): OrderLookup {
        if (!SYMBOL.matches(symbol) || !CLIENT_ID.matches(clientOrderId)) return OrderLookup.Unknown
        if (exchange.equals("bybit", true)) {
            for (path in listOf("/v5/order/realtime", "/v5/order/history")) {
                val query = "category=linear&symbol=$symbol&orderLinkId=$clientOrderId"
                val reply = call("GET", "$BYBIT$path?$query", DirectSigner.bybitHeaders(c.apiKey, c.secret, query, clock()), null)
                if (reply !is Reply.Got) return OrderLookup.Unknown
                val j = json(reply.r.body)
                if (j == null || j.optInt("retCode", -1) != 0) return OrderLookup.Unknown
                val item = j.optJSONObject("result")?.optJSONArray("list")?.optJSONObject(0)
                if (item != null) {
                    return OrderLookup.Found(item.optString("orderStatus"), item.optString("orderId").ifEmpty { null }, item.optString("avgPrice").toDoubleOrNull()?.takeIf { it > 0.0 })
                }
            }
            return OrderLookup.NotFound
        }
        val path = "/api/v2/mix/order/detail?symbol=$symbol&productType=USDT-FUTURES&clientOid=$clientOrderId"
        val reply = call("GET", BITGET + path, DirectSigner.bitgetHeaders(c.apiKey, c.secret, c.extra, "GET", path, "", clock()), null)
        if (reply !is Reply.Got) return OrderLookup.Unknown
        val j = json(reply.r.body) ?: return OrderLookup.Unknown
        val d = j.optJSONObject("data")
        if (j.optString("code") == "00000" && d != null && d.optString("orderId").isNotEmpty()) {
            val state = d.optString("state")
            val partly = state.lowercase().startsWith("cancel") && (d.optString("baseVolume").toDoubleOrNull() ?: 0.0) > 0.0
            return OrderLookup.Found(if (partly) "partially_filled" else state, d.optString("orderId"), d.optString("priceAvg").toDoubleOrNull()?.takeIf { it > 0.0 })
        }
        return if (NOT_FOUND.containsMatchIn(j.optString("msg"))) OrderLookup.NotFound else OrderLookup.Unknown
    }

    /** The account's open USDT perpetual positions, or null when the exchange could not be read. */
    suspend fun positions(exchange: String, c: VenueCredentials): List<ExchangePosition>? {
        if (exchange.equals("bybit", true)) {
            val query = "category=linear&settleCoin=USDT&limit=200"
            val reply = call("GET", "$BYBIT/v5/position/list?$query", DirectSigner.bybitHeaders(c.apiKey, c.secret, query, clock()), null)
            return if (reply is Reply.Got && reply.r.code == 200) ExchangePositions.fromBybit(reply.r.body) else null
        }
        val path = "/api/v2/mix/position/all-position?productType=USDT-FUTURES&marginCoin=USDT"
        val reply = call("GET", BITGET + path, DirectSigner.bitgetHeaders(c.apiKey, c.secret, c.extra, "GET", path, "", clock()), null)
        return if (reply is Reply.Got && reply.r.code == 200) ExchangePositions.fromBitget(reply.r.body) else null
    }

    /**
     * Places the first profit-locking stop, or tightens an existing one, without touching take-profit.
     * Caller must verify the stop locks profit and only tightens.
     */
    suspend fun amendStopLoss(exchange: String, c: VenueCredentials, position: ExchangePosition, stopPrice: Double): Boolean {
        if (!stopPrice.isFinite() || stopPrice <= 0.0 || position.entryPrice <= 0.0) return false
        val long = position.side == "LONG"
        if (exchange.equals("bybit", true)) {
            val body = JSONObject().put("category", "linear").put("symbol", position.symbol)
                .put("tpslMode", "Full").put("positionIdx", 0).put("stopLoss", stopPrice.toString())
                .put("slTriggerBy", "MarkPrice").toString()
            return when (val r = call("POST", "$BYBIT/v5/position/trading-stop", DirectSigner.bybitHeaders(c.apiKey, c.secret, body, clock()), body)) {
                is Reply.Got -> json(r.r.body)?.optInt("retCode", -1) == 0
                is Reply.Failed -> false
            }
        }
        if (!exchange.equals("bitget", true) || c.extra.isBlank()) return false
        val path = "/api/v2/mix/order/place-tpsl-order"
        val body = JSONObject().put("productType", "USDT-FUTURES").put("symbol", position.symbol)
            .put("marginCoin", "USDT").put("planType", "pos_loss").put("holdSide", if (long) "long" else "short")
            .put("triggerPrice", stopPrice.toString()).put("triggerType", "mark_price")
            .put("executePrice", "0").put("clientOid", "trail_" + java.util.UUID.randomUUID().toString().replace("-", "").take(24)).toString()
        return when (val r = call("POST", BITGET + path, DirectSigner.bitgetHeaders(c.apiKey, c.secret, c.extra, "POST", path, body, clock()), body)) {
            is Reply.Got -> json(r.r.body)?.optString("code") == "00000"
            is Reply.Failed -> false
        }
    }
}
