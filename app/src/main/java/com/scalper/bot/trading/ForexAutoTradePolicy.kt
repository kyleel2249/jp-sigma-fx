package com.scalper.bot.trading

/**
 * Strategy-only entry authorization.
 *
 * The assigned strategy owns direction and setup qualification. Session clocks, evidence quorums,
 * economic calendars and advisory agents must not independently veto a qualified setup.
 * Exchange identity, valid side, credentials, contract rules and order idempotency remain execution concerns.
 */
object ForexAutoTradePolicy {
    fun refusal(symbol: String, strategyId: String?, session: String?, nowMs: Long? = null): String? {
        val canonical = TradingUniverse.canonical(symbol)
        val strategyAllowed = when (canonical) {
            TradingUniverse.ONLY_SYMBOL -> GbpUsdStrategyLock.allows(canonical, strategyId)
            TradingUniverse.GOLD_SYMBOL -> strategyId == GoldStrategy.DAY_STRATEGY_ID ||
                strategyId == GoldStrategy.SCALP_STRATEGY_ID
            else -> false
        }
        if (!strategyAllowed) return "The instrument requires its assigned GBPUSD or Gold day/scalp strategy."
        if (canonical !in TradingUniverse.defaultSymbols)
            return "Only approved GBPUSDUSDT and XAUUSDT Bitget perpetuals are enabled."
        return null
    }

    /** Scanning is continuous; each strategy decides whether its own setup is qualified. */
    fun windowOpen(nowMs: Long): Boolean = true

    fun nextWindow(nowMs: Long): Long? = nowMs
}
