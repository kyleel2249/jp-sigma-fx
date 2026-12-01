package com.scalper.bot.data

/** Read-only market data from the backend. Returns null/empty when the backend is not configured or unreachable. */
object MarketRepository {
    private fun exchangeParam(broker: String): String? = when (broker.lowercase()) {
        "bybit" -> "bybit"
        "bitget" -> "bitget"
        else -> null // MT5 has no public HTTP market API; needs a bridge
    }

    suspend fun lastPrice(symbol: String, broker: String): Double? {
        if (!BackendConfig.isConfigured) return null
        val ex = exchangeParam(broker) ?: return null
        return try {
            val r = ApiClient.get("/api/market/tickers?exchange=$ex&symbol=$symbol")
            if (r.code != 200) null else MarketParsers.parseTickers(r.body).firstOrNull { it.symbol == symbol }?.last
        } catch (e: Exception) {
            null
        }
    }

    suspend fun klines(symbol: String, broker: String, interval: String, limit: Int = 200): List<Kline> {
        if (!BackendConfig.isConfigured) return emptyList()
        val ex = exchangeParam(broker) ?: return emptyList()
        return try {
            val r = ApiClient.get("/api/market/klines?exchange=$ex&symbol=$symbol&interval=$interval&limit=$limit")
            if (r.code != 200) emptyList() else MarketParsers.parseKlines(r.body)
        } catch (e: Exception) {
            emptyList()
        }
    }

    /** All perps on a venue (used for market breadth). Empty when unavailable. */
    suspend fun tickers(broker: String): List<Ticker> {
        if (!BackendConfig.isConfigured) return emptyList()
        val ex = exchangeParam(broker) ?: return emptyList()
        return try {
            val r = ApiClient.get("/api/market/tickers?exchange=$ex")
            if (r.code != 200) emptyList() else MarketParsers.parseTickers(r.body)
        } catch (e: Exception) {
            emptyList()
        }
    }
}
