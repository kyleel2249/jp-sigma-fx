package com.scalper.bot.trading

/** Final device-side entry boundary for the approved GBPUSD and Gold perpetual strategies. */
object ForexAutoTradePolicy {
    fun refusal(symbol: String, strategyId: String?, session: String?, nowMs: Long? = null): String? {
        val canonical = TradingUniverse.canonical(symbol)
        val strategyAllowed = when (canonical) {
            TradingUniverse.ONLY_SYMBOL -> GbpUsdStrategyLock.allows(canonical, strategyId)
            TradingUniverse.GOLD_SYMBOL -> strategyId == GoldStrategy.DAY_STRATEGY_ID || strategyId == GoldStrategy.SCALP_STRATEGY_ID
            else -> false
        }
        if (!strategyAllowed) return "The instrument requires its assigned GBPUSD or Gold day/scalp strategy."
        return instrumentAndSessionRefusal(canonical, session, nowMs)
    }

    private fun instrumentAndSessionRefusal(symbol: String, session: String?, nowMs: Long?): String? {
        if (symbol !in TradingUniverse.defaultSymbols) return "Only approved GBPUSDUSDT and XAUUSDT Bitget perpetuals are enabled."
        val gold = symbol == TradingUniverse.GOLD_SYMBOL
        val active = when (session?.uppercase()) {
            "ASIA" -> if (gold) return "Gold entries are restricted to London and New York sessions." else TradingSession.ASIA
            "LONDON" -> TradingSession.LONDON
            "NEW_YORK" -> TradingSession.NEW_YORK
            else -> return if (gold) "Gold entries require an active London or New York session."
                else "Automated GBPUSDUSDT entries require an active Asia-Pacific, London or New York session; the FX market is closed at the weekend."
        }
        if (nowMs != null && !SessionSchedule.isOpen(active, nowMs)) {
            return if (gold) "The Gold strategy session has ended; wait for the next London or New York session."
                else "The GBPUSD MTF strategy session has ended; wait for the next configured session."
        }
        return null
    }

    private fun activeAllowedSession(nowMs: Long, symbol: String? = null): String? = when {
        SessionSchedule.isOpen(TradingSession.NEW_YORK, nowMs) -> TradingSession.NEW_YORK.name
        SessionSchedule.isOpen(TradingSession.LONDON, nowMs) -> TradingSession.LONDON.name
        symbol != TradingUniverse.GOLD_SYMBOL && SessionSchedule.isOpen(TradingSession.ASIA, nowMs) -> TradingSession.ASIA.name
        else -> null
    }

    fun entryRefusal(symbol: String, nowMs: Long = System.currentTimeMillis()): String? {
        val canonical = TradingUniverse.canonical(symbol)
        if (canonical !in TradingUniverse.defaultSymbols) return "Only approved GBPUSDUSDT and XAUUSDT Bitget perpetuals are enabled."
        return instrumentAndSessionRefusal(canonical, activeAllowedSession(nowMs, canonical), nowMs)
    }

    fun windowOpen(nowMs: Long): Boolean = activeAllowedSession(nowMs) != null

    fun nextWindow(nowMs: Long): Long? {
        if (windowOpen(nowMs)) return nowMs
        var t = (nowMs / 60_000L + 1) * 60_000L
        val end = nowMs + 7 * 24 * 60 * 60_000L
        while (t <= end) {
            if (windowOpen(t)) return t
            t += 60_000L
        }
        return null
    }
}
