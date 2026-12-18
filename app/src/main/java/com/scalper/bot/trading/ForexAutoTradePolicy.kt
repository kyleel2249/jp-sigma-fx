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
        if (session?.uppercase() !in setOf("LONDON", "NEW_YORK")) return "Automated GBPUSDUSDT entries wait for the London or New York session."
        if (nowMs != null) FxMarketHours.refusal(nowMs)?.let { return it }
        return null
    }

    private fun activeAllowedSession(nowMs: Long): String? =
        SessionSchedule.status(nowMs).open.firstOrNull { it.name.uppercase() in setOf("LONDON", "NEW_YORK") }?.name

    fun entryRefusal(symbol: String, nowMs: Long = System.currentTimeMillis()): String? {
        if (TradingUniverse.canonical(symbol) != TradingUniverse.ONLY_SYMBOL) return "Only GBPUSDUSDT Bitget perpetual is enabled."
        return instrumentAndSessionRefusal(TradingUniverse.ONLY_SYMBOL, activeAllowedSession(nowMs), nowMs)
    }
    fun windowOpen(nowMs: Long): Boolean = activeAllowedSession(nowMs) != null && FxMarketHours.refusal(nowMs) == null
    fun nextWindow(nowMs: Long): Long? {
        if (windowOpen(nowMs)) return nowMs
        var t = (nowMs / 60_000L + 1) * 60_000L
        val end = nowMs + 7 * 24 * 60 * 60_000L
        while (t <= end) { if (windowOpen(t)) return t; t += 60_000L }
        return null
    }
}
