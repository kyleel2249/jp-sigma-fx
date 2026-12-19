package com.scalper.bot.trading

/** Final device-side entry boundary. Only the Bitget GBPUSDUSDT perpetual may be opened. */
object ForexAutoTradePolicy {
    fun refusal(symbol: String, strategyId: String?, session: String?, nowMs: Long? = null): String? {
        val canonical = TradingUniverse.canonical(symbol)
        if (canonical != TradingUniverse.ONLY_SYMBOL) return "Only GBPUSDUSDT Bitget perpetual is enabled; $symbol is disabled for new entries."
        if (strategyId == null) return instrumentAndSessionRefusal(canonical, session, nowMs)
        GbpUsdStrategyLock.refusal(canonical, strategyId)?.let { return it }
        return instrumentAndSessionRefusal(canonical, session, nowMs)
    }

    private fun instrumentAndSessionRefusal(symbol: String, session: String?, nowMs: Long?): String? {
        if (symbol != TradingUniverse.ONLY_SYMBOL) return "Only GBPUSDUSDT Bitget perpetual is enabled."
        val active = when (session?.uppercase()) {
            "LONDON" -> TradingSession.LONDON
            "NEW_YORK" -> TradingSession.NEW_YORK
            else -> return "Automated GBPUSDUSDT entries require an active London or New York strategy session."
        }
        if (nowMs != null && !SessionSchedule.isOpen(active, nowMs)) {
            return "The GBPUSD MTF strategy session has ended; wait for the next configured session."
        }
        return null
    }

    private fun activeAllowedSession(nowMs: Long): String? = when {
        SessionSchedule.isOpen(TradingSession.NEW_YORK, nowMs) -> TradingSession.NEW_YORK.name
        SessionSchedule.isOpen(TradingSession.LONDON, nowMs) -> TradingSession.LONDON.name
        else -> null
    }

    fun entryRefusal(symbol: String, nowMs: Long = System.currentTimeMillis()): String? {
        if (TradingUniverse.canonical(symbol) != TradingUniverse.ONLY_SYMBOL) return "Only GBPUSDUSDT Bitget perpetual is enabled."
        return instrumentAndSessionRefusal(TradingUniverse.ONLY_SYMBOL, activeAllowedSession(nowMs), nowMs)
    }
    fun windowOpen(nowMs: Long): Boolean = activeAllowedSession(nowMs) != null
    fun nextWindow(nowMs: Long): Long? {
        if (windowOpen(nowMs)) return nowMs
        var t = (nowMs / 60_000L + 1) * 60_000L
        val end = nowMs + 7 * 24 * 60 * 60_000L
        while (t <= end) { if (windowOpen(t)) return t; t += 60_000L }
        return null
    }
}
