package com.scalper.bot.data

import kotlinx.coroutines.CancellationException
import org.json.JSONObject

/**
 * Read-only market data. The backend (Cloudflare Pages market endpoints under /api/market/) is tried first; if it is not configured, unreachable
 * or returns something unusable, the same public Bybit/Bitget endpoints are read directly. Either way Demo and Live both see
 * live market data; nothing here is simulated. Returns null/empty only when no source answered.
 */
object MarketRepository {
    private fun exchangeParam(broker: String): String? = when (broker.lowercase()) {
        "bybit" -> "bybit"
        "bitget" -> "bitget"
        else -> null // MT5 has no public HTTP market API; needs a bridge
    }

    private suspend fun <T> backendThenDirect(
        backendPath: String,
        directUrl: String?,
        parseBackend: (String) -> T?,
        parseDirect: (String) -> T?
    ): T? {
        if (BackendConfig.isConfigured) {
            try {
                val r = ApiClient.get(backendPath)
                if (r.code == 200) parseBackend(r.body)?.let { return it }
            } catch (e: CancellationException) { throw e } catch (e: Exception) { /* fall through to direct */ }
        }
        if (directUrl == null) return null
        return try {
            val r = ApiClient.getUrl(directUrl)
            if (r.code == 200) parseDirect(r.body) else null
        } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
    }


    /** Complete active USDT perpetual universe, backend-first with public exchange fallback. */
    suspend fun instruments(broker: String): List<String> {
        val ex = exchangeParam(broker) ?: return emptyList()
        val backend = if (BackendConfig.isConfigured) try {
            val r = ApiClient.get("/api/market/instruments?exchange=$ex")
            if (r.code == 200) {
                val root = JSONObject(r.body)
                if (root.optBoolean("ok")) {
                    val rows = root.optJSONArray("symbols")
                    if (rows != null) (0 until rows.length()).mapNotNull { rows.optString(it).takeIf(DirectMarketData::isValidSymbol) }.distinct().sorted()
                    else emptyList()
                } else emptyList()
            } else emptyList()
        } catch (e: CancellationException) { throw e } catch (_: Exception) { emptyList() } else emptyList()
        if (backend.isNotEmpty()) return backend
        val url = DirectMarketData.instrumentsUrl(ex) ?: return emptyList()
        return try {
            val r = ApiClient.getUrl(url)
            if (r.code == 200) DirectMarketData.parseInstruments(ex, r.body) else emptyList()
        } catch (e: CancellationException) { throw e } catch (_: Exception) { emptyList() }
    }

    suspend fun tickers(broker: String): List<Ticker> {
        val ex = exchangeParam(broker) ?: return emptyList()
        return backendThenDirect(
            "/api/market/tickers?exchange=$ex", DirectMarketData.tickersUrl(ex),
            { MarketParsers.parseTickers(it).takeIf { l -> l.isNotEmpty() } },
            { DirectMarketData.parseTickers(ex, it).takeIf { l -> l.isNotEmpty() } }
        ) ?: emptyList()
    }

    suspend fun ticker(symbol: String, broker: String): Ticker? {
        val ex = exchangeParam(broker) ?: return null
        if (!DirectMarketData.isValidSymbol(symbol)) return null
        return backendThenDirect(
            "/api/market/tickers?exchange=$ex&symbol=$symbol", DirectMarketData.tickersUrl(ex),
            { MarketParsers.parseTickers(it).firstOrNull { t -> t.symbol == symbol } },
            { DirectMarketData.parseTickers(ex, it).firstOrNull { t -> t.symbol == symbol } }
        )
    }

    suspend fun lastPrice(symbol: String, broker: String): Double? = ticker(symbol, broker)?.last

    suspend fun klines(symbol: String, broker: String, interval: String, limit: Int = 200): List<Kline> {
        val ex = exchangeParam(broker) ?: return emptyList()
        if (!DirectMarketData.isValidSymbol(symbol)) return emptyList()
        return backendThenDirect(
            "/api/market/klines?exchange=$ex&symbol=$symbol&interval=$interval&limit=$limit",
            DirectMarketData.klinesUrl(ex, symbol, interval, limit),
            { MarketParsers.parseKlines(it).takeIf { l -> l.isNotEmpty() } },
            { DirectMarketData.parseKlines(ex, it).takeIf { l -> l.isNotEmpty() } }
        ) ?: emptyList()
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
