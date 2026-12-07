package com.scalper.bot.data

import com.scalper.bot.trading.BackendHealthMonitor
import com.scalper.bot.trading.BackendState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject

/**
 * Read-only market data. The backend (Cloudflare Pages market endpoints under /api/market/) is tried first; if it is not configured, offline,
 * unreachable or returns something unusable, the same public Bitget endpoints are read directly. Either way Demo and Live both see
 * live market data; nothing here is simulated. Returns null/empty only when no source answered.
 *
 * While [BackendHealthMonitor] says the backend is OFFLINE the backend attempt is skipped entirely, so a dead backend does not add
 * its connect timeout to every market call. The monitor keeps probing and traffic returns to the backend as soon as it reconnects.
 *
 * Performance rules (the trading loop and the screens all call this object, often from the main thread):
 *  - Every response is parsed on [Dispatchers.Default], never on the caller's thread. A full Bitget ticker list or 600 candles
 *    used to be parsed on the main thread several times per scan, which froze the UI.
 *  - The full ticker list is shared: concurrent and back-to-back callers within [TICKERS_TTL_MS] reuse one download.
 *  - Candle requests are cached for [KLINES_TTL_MS]; a smaller request is served from a larger cached window.
 *  - A backend that keeps returning unusable market data is skipped for [BACKEND_COOLDOWN_MS] instead of costing a timeout per call.
 *  - [lastPrice] prefers the live websocket quote (at most [STREAM_QUOTE_MAX_AGE_MS] old) so open positions update in real time.
 */
object MarketRepository {
    private const val TICKERS_TTL_MS = 1_500L
    private const val KLINES_TTL_MS = 3_000L
    private const val KLINE_CACHE_MAX = 64
    private const val STREAM_QUOTE_MAX_AGE_MS = 3_000L
    private const val BACKEND_STRIKES = 3
    private const val BACKEND_COOLDOWN_MS = 20_000L

    @Volatile private var backendStrikes = 0
    @Volatile private var backendPausedUntilMs = 0L

    private class TickerSnapshot(val exchange: String, val atMs: Long, val list: List<Ticker>)
    @Volatile private var tickerSnapshot: TickerSnapshot? = null
    private val tickerLock = Mutex()

    private class KlineEntry(val atMs: Long, val requestedLimit: Int, val list: List<Kline>)
    private val klineCache = object : LinkedHashMap<String, KlineEntry>(64, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, KlineEntry>?): Boolean = size > KLINE_CACHE_MAX
    }

    private fun exchangeParam(broker: String): String? = when (broker.lowercase()) {
        "bitget" -> "bitget"
        else -> null
    }

    /** Configured, not known to be down and not in a cooldown after repeated unusable answers. UNKNOWN (cold start) and DEGRADED still try the backend. */
    private fun backendWorthTrying(): Boolean =
        BackendConfig.isConfigured &&
            BackendHealthMonitor.health.value.state != BackendState.OFFLINE &&
            System.currentTimeMillis() >= backendPausedUntilMs

    private fun backendWorked() { backendStrikes = 0 }

    private fun backendMissed() {
        backendStrikes += 1
        if (backendStrikes >= BACKEND_STRIKES) {
            backendStrikes = 0
            backendPausedUntilMs = System.currentTimeMillis() + BACKEND_COOLDOWN_MS
        }
    }

    private suspend fun <T> backendThenDirect(
        backendPath: String,
        directUrl: String?,
        parseBackend: (String) -> T?,
        parseDirect: (String) -> T?
    ): T? = withContext(Dispatchers.Default) {
        if (backendWorthTrying()) {
            try {
                val r = ApiClient.get(backendPath)
                val parsed = if (r.code == 200) parseBackend(r.body) else null
                if (parsed != null) {
                    backendWorked()
                    return@withContext parsed
                }
                backendMissed()
            } catch (e: CancellationException) { throw e } catch (e: Exception) {
                backendMissed()
                BackendHealthMonitor.kick() // a network error is a reason to re-check health now, not on the next timer
            }
        }
        if (directUrl == null) return@withContext null
        try {
            val r = ApiClient.getUrl(directUrl)
            if (r.code == 200) parseDirect(r.body) else null
        } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
    }

    /** Complete active USDT perpetual universe, backend-first with public exchange fallback. */
    suspend fun instruments(broker: String): List<String> = withContext(Dispatchers.Default) {
        val ex = exchangeParam(broker) ?: return@withContext emptyList<String>()
        val backend: List<String> = if (backendWorthTrying()) try {
            val r = ApiClient.get("/api/market/instruments?exchange=$ex")
            if (r.code == 200) {
                val root = JSONObject(r.body)
                if (root.optBoolean("ok")) {
                    val rows = root.optJSONArray("symbols")
                    if (rows != null) (0 until rows.length()).mapNotNull { rows.optString(it).takeIf(DirectMarketData::isValidSymbol) }.distinct().sorted()
                    else emptyList()
                } else emptyList()
            } else emptyList()
        } catch (e: CancellationException) { throw e } catch (_: Exception) {
            BackendHealthMonitor.kick()
            emptyList()
        } else emptyList()
        if (backend.isNotEmpty()) return@withContext backend
        val url = DirectMarketData.instrumentsUrl(ex) ?: return@withContext emptyList<String>()
        try {
            val r = ApiClient.getUrl(url)
            if (r.code == 200) DirectMarketData.parseInstruments(ex, r.body) else emptyList()
        } catch (e: CancellationException) { throw e } catch (_: Exception) { emptyList() }
    }

    private fun freshTickers(ex: String): List<Ticker>? =
        tickerSnapshot?.takeIf { it.exchange == ex && System.currentTimeMillis() - it.atMs <= TICKERS_TTL_MS }?.list

    private suspend fun fetchTickers(ex: String): List<Ticker> = backendThenDirect(
        "/api/market/tickers?exchange=$ex", DirectMarketData.tickersUrl(ex),
        { MarketParsers.parseTickers(it).takeIf { l -> l.isNotEmpty() } },
        { DirectMarketData.parseTickers(ex, it).takeIf { l -> l.isNotEmpty() } }
    ) ?: emptyList()

    /** The whole ticker list. One download is shared by every caller within [TICKERS_TTL_MS]. */
    suspend fun tickers(broker: String): List<Ticker> {
        val ex = exchangeParam(broker) ?: return emptyList()
        freshTickers(ex)?.let { return it }
        return tickerLock.withLock {
            freshTickers(ex) ?: fetchTickers(ex).also { list ->
                if (list.isNotEmpty()) tickerSnapshot = TickerSnapshot(ex, System.currentTimeMillis(), list)
            }
        }
    }

    suspend fun ticker(symbol: String, broker: String): Ticker? {
        if (exchangeParam(broker) == null) return null
        if (!DirectMarketData.isValidSymbol(symbol)) return null
        return tickers(broker).firstOrNull { it.symbol == symbol }
    }

    /**
     * Latest traded price. The live websocket quote is used when it is at most [STREAM_QUOTE_MAX_AGE_MS] old, which needs no
     * network call and moves with the market; otherwise the shared ticker list is read. Null only when no source answered.
     */
    suspend fun lastPrice(symbol: String, broker: String): Double? {
        if (exchangeParam(broker) != null) {
            BitgetStream.freshTicker(symbol, STREAM_QUOTE_MAX_AGE_MS)?.last?.takeIf { it.isFinite() && it > 0.0 }?.let { return it }
        }
        return ticker(symbol, broker)?.last
    }

    suspend fun klines(symbol: String, broker: String, interval: String, limit: Int = 200): List<Kline> {
        val ex = exchangeParam(broker) ?: return emptyList()
        if (!DirectMarketData.isValidSymbol(symbol)) return emptyList()
        val key = "$ex|$symbol|$interval"
        val cached = synchronized(klineCache) { klineCache[key] }
        if (cached != null && System.currentTimeMillis() - cached.atMs <= KLINES_TTL_MS && cached.requestedLimit >= limit) {
            return if (cached.list.size <= limit) cached.list else cached.list.takeLast(limit)
        }
        val fresh = backendThenDirect(
            "/api/market/klines?exchange=$ex&symbol=$symbol&interval=$interval&limit=$limit",
            DirectMarketData.klinesUrl(ex, symbol, interval, limit),
            { MarketParsers.parseKlines(it).takeIf { l -> l.isNotEmpty() } },
            { DirectMarketData.parseKlines(ex, it).takeIf { l -> l.isNotEmpty() } }
        ) ?: emptyList()
        if (fresh.isNotEmpty()) synchronized(klineCache) { klineCache[key] = KlineEntry(System.currentTimeMillis(), limit, fresh) }
        return fresh
    }

    /** Recent public trades, read directly from the exchange. Empty when unavailable; callers then fall back to candle proxies. */
    suspend fun recentTrades(symbol: String, broker: String): List<com.scalper.bot.trading.TapePrint> {
        val ex = exchangeParam(broker) ?: return emptyList()
        val url = DirectMarketData.tradesUrl(ex, symbol) ?: return emptyList()
        return withContext(Dispatchers.Default) {
            try {
                val r = ApiClient.getUrl(url)
                if (r.code == 200) DirectMarketData.parseTrades(ex, r.body) else emptyList()
            } catch (e: CancellationException) { throw e } catch (_: Exception) { emptyList() }
        }
    }

    suspend fun orderBook(symbol: String, broker: String, limit: Int = 10): OrderBook? {
        val ex = exchangeParam(broker) ?: return null
        if (!DirectMarketData.isValidSymbol(symbol)) return null
        return backendThenDirect(
            "/api/market/orderbook?exchange=$ex&symbol=$symbol&limit=$limit",
            DirectMarketData.orderBookUrl(ex, symbol, limit),
            { MarketParsers.parseOrderBook(it) },
            { DirectMarketData.parseOrderBook(ex, it) }
        )
    }
}
