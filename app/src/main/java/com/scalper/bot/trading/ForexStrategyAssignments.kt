package com.scalper.bot.trading

/** One executable GBPUSD day-trading bot owns the complete H4/H1/M5 setup. */
object ForexStrategyAssignments {
    const val STRATEGY_ID = "FOREX:MTF_BREAK_RETEST"
    const val EXECUTION_OWNER = "execution_agent"
    data class Assignment(val botId: String, val name: String, val responsibility: String, val stage: String)
    val bots = listOf(
        Assignment("gbp_day", "GBP Day Trader", "Owns H4 trend and zones, H1 close breakout, M5 retest and rejection; evaluates both LONG and SHORT setups", "COMPLETE_MTF_SETUP")
    )
    fun assignedBotIds(): Set<String> = bots.map { it.botId }.toSet()
    /** Only the canonical Bitget perpetual is an executable strategy instrument. */
    fun isDedicatedPair(symbol: String): Boolean = symbol.trim().uppercase() == GbpUsdStrategyLock.PERPETUAL
    fun supports(symbol: String): Boolean = isDedicatedPair(symbol)
}
