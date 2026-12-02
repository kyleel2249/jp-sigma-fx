package com.scalper.bot.data

import android.content.Context
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URLEncoder

/** One tradable USDT-margined perpetual contract on a venue, with the rules needed to size an order for it. */
data class Instrument(
    val symbol: String,
    val exchange: String, // "bybit" | "bitget"
    val base: String,
    val quote: String,
    val tickSize: Double,
    val qtyStep: Double,
    val minQty: Double,
    val maxMarketQty: Double,
    val minNotionalUsd: Double,
    val maxLeverage: Double,
    val contractSize: Double
) {
    val key: String get() = "$exchange:$symbol"
    val brokerLabel: String get() = if (exchange == "bybit") "Bybit" else "Bitget"
}

/** Pure parsers (no Android, no network) so they can be unit tested on the JVM. */
object InstrumentParsers {
    data class Page(val instruments: List<Instrument>, val nextCursor: String?)

    private fun d(v: Any?): Double? = v?.toString()?.toDoubleOrNull()?.takeIf { it.isFinite() }

    fun parseBybit(body: String): Page? {
        val root = JSONObject(body)
        if (root.optInt("retCode", -1) != 0) return null
        val result = root.optJSONObject("result") ?: return null
        val list = result.optJSONArray("list") ?: return null
        val out = ArrayList<Instrument>(list.length())
        for (i in 0 until list.length()) {
            val o = list.optJSONObject(i) ?: continue
            if (o.optString("status") != "Trading" || o.optString("contractType") != "LinearPerpetual" || o.optString("quoteCoin") != "USDT") continue
            val symbol = o.optString("symbol")
            val tick = d(o.optJSONObject("priceFilter")?.opt("tickSize")) ?: continue
            val lot = o.optJSONObject("lotSizeFilter")
            val step = d(lot?.opt("qtyStep")) ?: continue
            if (symbol.isEmpty() || o.optString("quoteCoin") != "USDT" || o.optString("settleCoin") != "USDT" || !symbol.endsWith("USDT") || tick <= 0.0 || step <= 0.0) continue
            out += Instrument(
                symbol, "bybit", o.optString("baseCoin"), "USDT", tick, step,
                d(lot?.opt("minOrderQty")) ?: 0.0, d(lot?.opt("maxMktOrderQty")) ?: 0.0, d(lot?.opt("minNotionalValue")) ?: 0.0,
                d(o.optJSONObject("leverageFilter")?.opt("maxLeverage")) ?: 0.0, 1.0
            )
        }
        val cursor = result.optString("nextPageCursor")
        return Page(out, cursor.takeIf { it.isNotEmpty() })
    }

    fun parseBitget(body: String): Page? {
        val root = JSONObject(body)
        if (root.optString("code") != "00000") return null
        val data = root.optJSONArray("data") ?: return null
        val out = ArrayList<Instrument>(data.length())
        for (i in 0 until data.length()) {
            val o = data.optJSONObject(i) ?: continue
            if (o.optString("symbolStatus") != "normal") continue
            val type = o.optString("symbolType")
            if (type.isNotEmpty() && type != "perpetual") continue
            val symbol = o.optString("symbol")
            val pricePlace = o.optString("pricePlace").toIntOrNull() ?: continue
            if (symbol.isEmpty() || !symbol.endsWith("USDT") || o.optString("quoteCoin").ifEmpty { "USDT" } != "USDT" || pricePlace !in 0..12) continue
            val endStep = d(o.opt("priceEndStep")) ?: 1.0
            val tick = endStep / Math.pow(10.0, pricePlace.toDouble())
            val multiplier = d(o.opt("sizeMultiplier"))
            val volumePlace = o.optString("volumePlace").toIntOrNull()
            val step = if (multiplier != null && multiplier > 0.0) multiplier
                else if (volumePlace != null && volumePlace in 0..12) Math.pow(10.0, -volumePlace.toDouble()) else continue
            if (tick <= 0.0) continue
            out += Instrument(
                symbol, "bitget", o.optString("baseCoin"), o.optString("quoteCoin").ifEmpty { "USDT" }, tick, step,
                d(o.opt("minTradeNum")) ?: 0.0, d(o.opt("maxMarketOrderQty")) ?: 0.0, d(o.opt("minTradeUSDT")) ?: 0.0,
                d(o.opt("maxLever")) ?: 0.0, multiplier ?: 1.0
            )
        }
        return Page(out, null)
    }

    /** The backend's normalised /api/market/instruments payload. */
    fun parseBackend(exchange: String, body: String): List<Instrument>? {
        val root = JSONObject(body)
        if (!root.optBoolean("ok", false)) return null
        val arr = root.optJSONArray("instruments") ?: return null
        val out = ArrayList<Instrument>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val symbol = o.optString("symbol")
            val tick = d(o.opt("tickSize")) ?: continue
            val step = d(o.opt("qtyStep")) ?: continue
            if (symbol.isEmpty() || tick <= 0.0 || step <= 0.0) continue
            out += Instrument(
                symbol, exchange, o.optString("base"), o.optString("quote").ifEmpty { "USDT" }, tick, step,
                d(o.opt("minQty")) ?: 0.0, d(o.opt("maxMarketQty")) ?: 0.0, d(o.opt("minNotionalUsd")) ?: 0.0,
                d(o.opt("maxLeverage")) ?: 0.0, d(o.opt("contractSize")) ?: 1.0
            )
        }
        return out
    }

    fun toJson(list: List<Instrument>, savedAt: Long): String {
        val arr = JSONArray()
        list.forEach {
            arr.put(JSONObject().put("s", it.symbol).put("x", it.exchange).put("b", it.base).put("q", it.quote).put("t", it.tickSize)
                .put("st", it.qtyStep).put("mq", it.minQty).put("mm", it.maxMarketQty).put("mn", it.minNotionalUsd)
                .put("ml", it.maxLeverage).put("cs", it.contractSize))
        }
        return JSONObject().put("savedAt", savedAt).put("items", arr).toString()
    }

    fun fromJson(text: String): Pair<List<Instrument>, Long>? {
        val root = JSONObject(text)
        val arr = root.optJSONArray("items") ?: return null
        val out = ArrayList<Instrument>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            out += Instrument(
                o.optString("s"), o.optString("x"), o.optString("b"), o.optString("q"), o.optDouble("t"), o.optDouble("st"),
                o.optDouble("mq", 0.0), o.optDouble("mm", 0.0), o.optDouble("mn", 0.0), o.optDouble("ml", 0.0), o.optDouble("cs", 1.0)
            )
        }
        return out to root.optLong("savedAt", 0L)
    }
}

data class InstrumentSyncStatus(
    val lastSyncAt: Long? = null,
    val bybitCount: Int = 0,
    val bitgetCount: Int = 0,
    val syncing: Boolean = false,
    val source: String = "none",
    val error: String? = null
)

/**
 * Every perpetual pair on Bybit and Bitget, synced from the exchanges (backend first, public endpoints as fallback),
 * cached on disk so the picker works offline, and refreshed periodically by the trading runtime.
 */
object InstrumentRepository {
    private const val REFRESH_MS = 30 * 60_000L
    private const val BYBIT = "https://api.bybit.com"
    private const val BITGET = "https://api.bitget.com"

    private val _all = MutableStateFlow<List<Instrument>>(emptyList())
    val all: StateFlow<List<Instrument>> = _all.asStateFlow()
    private val _status = MutableStateFlow(InstrumentSyncStatus())
    val status: StateFlow<InstrumentSyncStatus> = _status.asStateFlow()
    @Volatile private var cacheFile: File? = null
    private val mutex = Mutex()

    fun init(context: Context) {
        if (cacheFile != null) return
        val f = File(context.applicationContext.filesDir, "instruments_cache.json")
        cacheFile = f
        try {
            if (f.isFile) {
                InstrumentParsers.fromJson(f.readText())?.let { (list, savedAt) ->
                    _all.value = list
                    _status.value = InstrumentSyncStatus(savedAt.takeIf { it > 0 }, list.count { it.exchange == "bybit" }, list.count { it.exchange == "bitget" }, false, "cache", null)
                }
            }
        } catch (_: Exception) { /* a corrupt cache is simply re-synced */ }
    }

    fun find(exchange: String, symbol: String): Instrument? {
        val ex = exchange.lowercase()
        return _all.value.firstOrNull { it.exchange == ex && it.symbol == symbol }
    }

    /** Cached contract rules, syncing once if the pair is unknown. */
    suspend fun resolve(exchange: String, symbol: String): Instrument? {
        find(exchange, symbol)?.let { return it }
        sync(force = true)
        return find(exchange, symbol)
    }

    suspend fun sync(force: Boolean = false): Boolean = mutex.withLock {
        val before = _status.value
        val fresh = before.lastSyncAt?.let { System.currentTimeMillis() - it < REFRESH_MS } == true
        if (!force && fresh && _all.value.isNotEmpty()) return@withLock true
        _status.value = before.copy(syncing = true, error = null)
        val current = _all.value
        val bybit = fetchExchange("bybit")
        val bitget = fetchExchange("bitget")
        if (bybit == null && bitget == null) {
            _status.value = _status.value.copy(syncing = false, error = if (current.isEmpty()) "No exchange answered; no pairs available yet." else "Exchanges unreachable; showing the last synced list.")
            return@withLock false
        }
        val merged = (bybit?.first ?: current.filter { it.exchange == "bybit" }) + (bitget?.first ?: current.filter { it.exchange == "bitget" })
        val now = System.currentTimeMillis()
        _all.value = merged.sortedWith(compareBy({ it.symbol }, { it.exchange }))
        val partial = bybit == null || bitget == null
        _status.value = InstrumentSyncStatus(
            now, merged.count { it.exchange == "bybit" }, merged.count { it.exchange == "bitget" }, false,
            listOfNotNull(bybit?.second, bitget?.second).distinct().joinToString("+"),
            if (partial) "One exchange did not answer; its previous list was kept." else null
        )
        try { cacheFile?.writeText(InstrumentParsers.toJson(_all.value, now)) } catch (_: Exception) { }
        true
    }

    private suspend fun fetchExchange(ex: String): Pair<List<Instrument>, String>? {
        if (BackendConfig.isConfigured) {
            try {
                val r = ApiClient.get("/api/market/instruments?exchange=$ex")
                if (r.code == 200) {
                    InstrumentParsers.parseBackend(ex, r.body)?.takeIf { it.isNotEmpty() }?.let { return it to "backend" }
                }
            } catch (e: CancellationException) { throw e } catch (_: Exception) { /* fall through to the public endpoint */ }
        }
        return try {
            direct(ex)?.takeIf { it.isNotEmpty() }?.let { it to "direct" }
        } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
    }

    private suspend fun direct(ex: String): List<Instrument>? {
        if (ex == "bitget") {
            val r = ApiClient.getUrl("$BITGET/api/v2/mix/market/contracts?productType=USDT-FUTURES")
            return if (r.code == 200) InstrumentParsers.parseBitget(r.body)?.instruments else null
        }
        val out = ArrayList<Instrument>()
        var cursor: String? = null
        for (page in 0 until 6) {
            val url = "$BYBIT/v5/market/instruments-info?category=linear&limit=1000" + (cursor?.let { "&cursor=" + URLEncoder.encode(it, "UTF-8") } ?: "")
            val r = ApiClient.getUrl(url)
            if (r.code != 200) return null
            val p = InstrumentParsers.parseBybit(r.body) ?: return null
            out += p.instruments
            cursor = p.nextCursor
            if (cursor == null) break
        }
        return out
    }
}
