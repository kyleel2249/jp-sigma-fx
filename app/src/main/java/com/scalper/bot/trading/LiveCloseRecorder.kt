package com.scalper.bot.trading

import android.content.Context
import android.util.Log
import com.scalper.bot.AppGraph
import com.scalper.bot.agents.LossQueue
import com.scalper.bot.agents.PendingLoss
import com.scalper.bot.agents.RuleText
import com.scalper.bot.data.ApiClient
import com.scalper.bot.data.AuthRepository
import com.scalper.bot.data.BackendConfig
import com.scalper.bot.data.TradingModeStore
import com.scalper.bot.history.EventType
import com.scalper.bot.history.JournalEvent
import com.scalper.bot.history.TradeHistory
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.util.Locale

/** One closed Bitget position as reported by the exchange. [netProfit] is after fees and funding. */
data class ClosedPosition(
    val symbol: String,
    val side: String,
    val openAvg: Double,
    val closeAvg: Double,
    val pnl: Double,
    val netProfit: Double,
    val openedAt: Long,
    val closedAt: Long
) {
    /** The exchange's net profit when it supplied one, otherwise its gross PnL. NaN when neither is usable. */
    val realized: Double get() = if (netProfit.isFinite()) netProfit else pnl
}

/** Pure parsing and matching of Bitget closed-position history (testable without a network). */
object ClosedPositions {
    private fun num(o: JSONObject, key: String): Double = o.optString(key).toDoubleOrNull()?.takeIf { it.isFinite() } ?: Double.NaN
    private fun time(o: JSONObject, key: String): Long = o.optString(key).toDoubleOrNull()?.toLong() ?: 0L

    /** Bitget v2 /api/v2/mix/position/history-position, called directly with the device's own keys. */
    fun parseBitget(body: String): List<ClosedPosition>? {
        val root = try { JSONObject(body) } catch (_: Exception) { return null }
        if (root.optString("code") != "00000") return null
        val list = root.optJSONObject("data")?.optJSONArray("list") ?: return null
        val out = ArrayList<ClosedPosition>()
        for (i in 0 until list.length()) {
            val p = list.optJSONObject(i) ?: continue
            val side = when (p.optString("holdSide")) { "long" -> "LONG"; "short" -> "SHORT"; else -> continue }
            val symbol = p.optString("symbol").takeIf { it.isNotEmpty() } ?: continue
            out += ClosedPosition(symbol, side, num(p, "openAvgPrice"), num(p, "closeAvgPrice"), num(p, "pnl"), num(p, "netProfit"), time(p, "ctime"), time(p, "utime"))
        }
        return out
    }

    /** The backend's /api/positions/history payload, which uses the same fields already normalised. */
    fun parseBackend(body: String): List<ClosedPosition>? {
        val root = try { JSONObject(body) } catch (_: Exception) { return null }
        if (!root.optBoolean("ok", false)) return null
        val arr = root.optJSONArray("closed") ?: return null
        val out = ArrayList<ClosedPosition>()
        for (i in 0 until arr.length()) {
            val p = arr.optJSONObject(i) ?: continue
            val side = p.optString("side").takeIf { it == "LONG" || it == "SHORT" } ?: continue
            val symbol = p.optString("symbol").takeIf { it.isNotEmpty() } ?: continue
            out += ClosedPosition(symbol, side, num(p, "openAvgPrice"), num(p, "closeAvgPrice"), num(p, "pnl"), num(p, "netProfit"), time(p, "openedAt"), time(p, "closedAt"))
        }
        return out
    }

    fun usable(p: ClosedPosition): Boolean = p.openAvg.isFinite() && p.openAvg > 0.0 && p.closeAvg.isFinite() && p.closeAvg > 0.0 && p.realized.isFinite()

    /** Whether an already recorded Live trade is this exchange position. */
    fun sameTrade(p: ClosedPosition, symbol: String, side: String, entry: Double, exit: Double): Boolean =
        p.symbol == symbol && p.side == side && kotlin.math.abs(p.openAvg - entry) <= entry * 1e-9 && kotlin.math.abs(p.closeAvg - exit) <= exit * 1e-9

    /** The earliest closed position of the same symbol and side that opened after the order was created. */
    fun match(entry: LedgerEntry, list: List<ClosedPosition>): ClosedPosition? =
        list.filter {
            it.symbol == entry.symbol && it.side == entry.side &&
                it.openedAt >= entry.createdAt - 120_000L && it.closedAt >= entry.createdAt &&
                it.openAvg.isFinite() && it.openAvg > 0.0 && it.closeAvg.isFinite() && it.closeAvg > 0.0 && it.realized.isFinite()
        }.minByOrNull { it.closedAt }

    /** Price move in the trade's favour as a percentage (negative for a loss). */
    fun movePct(side: String, open: Double, close: Double): Double {
        if (open <= 0.0) return 0.0
        val raw = (close / open - 1.0) * 100.0
        return if (side == "SHORT") -raw else raw
    }
}

/**
 * Feeds Live results back into the agents. The execution router closes a ledger entry when the exchange no longer
 * reports the position, but it does not know the realised PnL. This reads it from Bitget's closed-position history
 * (never estimated), then writes the trade report and journal event, credits the strategy, and, for a loss, queues it
 * for the Critic so the strategy's rules are rewritten.
 */
object LiveCloseRecorder {
    private const val INTERVAL_MS = 30_000L
    private const val GIVE_UP_MS = 24L * 3600 * 1000
    private const val PER_PASS = 5

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val done = HashSet<String>()
    @Volatile private var started = false
    @Volatile private var doneFile: File? = null

    @Synchronized
    fun start(context: Context) {
        if (started) return
        started = true
        DeptRecords.init(context)
        DepartmentStore.init(context)
        val f = File(context.applicationContext.filesDir, "history/live_closed_done.txt")
        doneFile = f
        try { if (f.isFile) synchronized(done) { done.addAll(f.readLines()) } } catch (_: Exception) { /* start with none processed */ }
        scope.launch {
            while (isActive) {
                try { processOnce(); importExternal(context.applicationContext) } catch (e: CancellationException) { throw e } catch (e: Exception) { Log.w("LiveCloseRecorder", "pass failed", e) }
                delay(INTERVAL_MS)
            }
        }
    }

    private fun isDone(id: String) = synchronized(done) { id in done }

    private fun markDone(id: String) {
        synchronized(done) { done += id }
        try {
            val f = doneFile ?: return
            f.parentFile?.mkdirs()
            f.appendText(id + "\n")
        } catch (_: Exception) { /* worst case the entry is re-checked after a restart and matched again */ }
    }

    suspend fun processOnce() {
        val now = System.currentTimeMillis()
        val pending = OrderLedger.all().filter {
            it.mode == TradingModeStore.LIVE && it.state == OrderState.CLOSED && ExchangePolicy.allowed(it.exchange) && !isDone(it.clientOrderId)
        }.take(PER_PASS)
        for (e in pending) {
            val list = try { fetch(e) } catch (c: CancellationException) { throw c } catch (_: Exception) { null }
            val match = list?.let { ClosedPositions.match(e, it) }
            if (match == null) {
                if (now - e.updatedAt > GIVE_UP_MS) {
                    TradeHistory.event(JournalEvent(now, EventType.REPORT, e.symbol, "LIVE ${e.side} closed on the exchange; realised PnL could not be retrieved",
                        listOf("The exchange history did not return a matching closed position within 24 hours, so no PnL was recorded or estimated.",
                            "strategy used: ${e.strategyId ?: "not recorded"}")))
                    markDone(e.clientOrderId)
                }
                continue
            }
            record(e, match)
            markDone(e.clientOrderId)
        }
    }

    private const val IMPORT_EVERY_MS = 5 * 60_000L
    private const val SETTLE_MS = 5 * 60_000L
    private var lastImportMs = 0L

    /**
     * Brings in Live positions the app did not place or no longer tracks (opened or closed on Bitget directly), so the
     * journal and the Critic see every Live trade. Starts from 24 hours before the first run.
     */
    private suspend fun importExternal(context: Context) {
        val now = System.currentTimeMillis()
        if (now - lastImportMs < IMPORT_EVERY_MS) return
        lastImportMs = now
        val prefs = context.getSharedPreferences("jp_sigma_live_import", Context.MODE_PRIVATE)
        val since = prefs.getLong("since", 0L).takeIf { it > 0L } ?: (now - GIVE_UP_MS).also { prefs.edit().putLong("since", it).apply() }
        val list = fetchAll(maxOf(since, now - 7 * GIVE_UP_MS)) ?: return
        val known = withContext(Dispatchers.Main.immediate) { AppGraph.hub.fullJournal() }.filter { it.executionMode == "LIVE" }
        for (p in list.sortedBy { it.closedAt }) {
            val id = "ext:${p.symbol}:${p.side}:${p.openedAt}:${p.closedAt}"
            if (p.closedAt < since || now - p.closedAt < SETTLE_MS || isDone(id)) continue
            if (!ClosedPositions.usable(p)) continue
            if (known.any { ClosedPositions.sameTrade(p, it.symbol, it.side, it.entryPrice, it.exitPrice) }) { markDone(id); continue }
            // An order this app placed is recorded by the ledger path, with its strategy.
            if (OrderLedger.all().any { it.mode == TradingModeStore.LIVE && it.symbol == p.symbol && it.side == p.side && (it.active || (it.state == OrderState.CLOSED && !isDone(it.clientOrderId))) }) continue
            val pct = ClosedPositions.movePct(p.side, p.openAvg, p.closeAvg)
            withContext(Dispatchers.Main.immediate) {
                AppGraph.hub.onTradeClosed(p.symbol, ExchangePolicy.LABEL, p.side, p.openAvg, p.closeAvg, pct, p.realized,
                    "EXCHANGE CLOSE (imported from Bitget history)", null, null, "LIVE", p.closedAt, p.openedAt)
                if (p.realized < 0.0) LossQueue.add(PendingLoss(p.symbol, ExchangePolicy.LABEL, null))
            }
            TradeHistory.event(JournalEvent(p.closedAt, EventType.REPORT, p.symbol,
                "LIVE ${p.side} imported from Bitget history: net ${String.format(Locale.US, "%.4f", p.realized)} USDT",
                listOf("entry ${p.openAvg}, exit ${p.closeAvg}", "strategy used: none recorded (not matched to an order tracked by the app)")))
            markDone(id)
        }
    }

    private suspend fun fetchAll(start: Long): List<ClosedPosition>? {
        val creds = withContext(Dispatchers.IO) { AppGraph.secureStore?.credentials(ExchangePolicy.ONLY_EXCHANGE) }
        if (creds != null && creds.extra.isNotBlank()) {
            val path = "/api/v2/mix/position/history-position?productType=USDT-FUTURES&startTime=$start&limit=100"
            val r = ApiClient.send("GET", DirectExchange.BITGET + path, DirectSigner.bitgetHeaders(creds.apiKey, creds.secret, creds.extra, "GET", path, "", System.currentTimeMillis()), null)
            return if (r.code == 200) ClosedPositions.parseBitget(r.body) else null
        }
        if (!BackendConfig.isConfigured) return null
        val token = AuthRepository.idToken() ?: return null
        val r = ApiClient.get("/api/positions/history?exchange=${ExchangePolicy.ONLY_EXCHANGE}&startTime=$start", token)
        return if (r.code == 200) ClosedPositions.parseBackend(r.body) else null
    }

    private suspend fun fetch(e: LedgerEntry): List<ClosedPosition>? {
        val ex = e.exchange.lowercase(Locale.US)
        val start = e.createdAt - 120_000L
        if (e.route.startsWith("direct")) {
            val c = withContext(Dispatchers.IO) { AppGraph.secureStore?.credentials(ex) } ?: return null
            if (c.extra.isBlank()) return null
            val path = "/api/v2/mix/position/history-position?productType=USDT-FUTURES&symbol=${e.symbol}&startTime=$start&limit=20"
            val r = ApiClient.send("GET", DirectExchange.BITGET + path, DirectSigner.bitgetHeaders(c.apiKey, c.secret, c.extra, "GET", path, "", System.currentTimeMillis()), null)
            return if (r.code == 200) ClosedPositions.parseBitget(r.body) else null
        }
        if (!BackendConfig.isConfigured) return null
        val token = AuthRepository.idToken() ?: return null
        val r = ApiClient.get("/api/positions/history?exchange=$ex&symbol=${e.symbol}&startTime=$start", token)
        return if (r.code == 200) ClosedPositions.parseBackend(r.body) else null
    }

    private suspend fun record(e: LedgerEntry, m: ClosedPosition) {
        val now = System.currentTimeMillis()
        val pct = ClosedPositions.movePct(e.side, m.openAvg, m.closeAvg)
        val net = m.realized
        val reason = "EXCHANGE CLOSE (take-profit, trailing profit stop, manual or liquidation)"
        DeptTradeCodec.parseStrategyId(e.strategyId)?.let { (dept, tags) ->
            if (e.notionalUsd > 0.0) DeptRecords.add(DeptTrade(m.closedAt.takeIf { it > 0L } ?: now, dept, e.symbol, true,
                net / e.notionalUsd * 100.0, tags, DeptBacktester.sessionLabel(e.createdAt)))
        }
        val rules = e.strategyId?.let { id -> AppGraph.strategyBook.get(id)?.spec?.let { RuleText.describe(it) } }
        withContext(Dispatchers.Main.immediate) {
            AppGraph.hub.onTradeClosed(e.symbol, ExchangePolicy.LABEL, e.side, m.openAvg, m.closeAvg, pct, net, reason, null, e.strategyId, "LIVE",
                m.closedAt.takeIf { it > 0L } ?: now, m.openedAt)
            AppGraph.riskGuardFor(TradingModeStore.LIVE).recordRealized(net)
            if (net < 0.0) LossQueue.add(PendingLoss(e.symbol, ExchangePolicy.LABEL, e.strategyId))
        }
        val f = { d: Double, dp: Int -> String.format(Locale.US, "%.${dp}f", d) }
        val summary = "LIVE ${e.side} closed ${e.symbol}: net ${f(net, 4)} USDT (${f(pct, 3)}% price move)"
        TradeHistory.record("[LIVE CLOSED] ${e.symbol} ${e.side} net ${f(net, 4)} USDT, entry ${m.openAvg}, exit ${m.closeAvg}", now)
        TradeHistory.event(
            JournalEvent(
                now, EventType.REPORT, e.symbol, summary,
                listOfNotNull(
                    "entry ${m.openAvg}, exit ${m.closeAvg}; exchange gross PnL ${f(m.pnl, 4)} USDT, net after fees and funding ${f(net, 4)} USDT",
                    "strategy used: ${e.strategyId ?: "not recorded for this order"}",
                    rules?.let { "strategy rules: $it" },
                    "route: ${e.route}; order ${e.exchangeOrderId ?: e.clientOrderId}",
                    if (net < 0.0) "Critic: this loss was queued; the Critic will rewrite this strategy's rules and every attempt is journaled." else null
                )
            )
        )
    }
}
