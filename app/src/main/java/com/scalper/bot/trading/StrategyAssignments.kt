package com.scalper.bot.trading

/**
 * Who may open what. Each agent owns one instrument and one strategy, and may open LONG or SHORT from that strategy's
 * setup. An agent can never submit another agent's strategy or instrument. Pure Kotlin.
 * The server applies the same table in backend/functions/_lib/forex-policy.js.
 */
object StrategyAssignments {
    data class Assignment(val agentId: String, val symbol: String, val strategyId: String)

    val all: List<Assignment> = listOf(
        Assignment("gbp_day", TradingUniverse.ONLY_SYMBOL, ForexMultiTimeframeBreakRetest.STRATEGY_ID),
        Assignment(ForexScalpStrategy.BOT_ID, TradingUniverse.ONLY_SYMBOL, ForexScalpStrategy.STRATEGY_ID),
        Assignment(GoldStrategy.DAY_AGENT_ID, GoldStrategy.SYMBOL, GoldStrategy.DAY_STRATEGY_ID),
        Assignment(GoldStrategy.SCALP_AGENT_ID, GoldStrategy.SYMBOL, GoldStrategy.SCALP_STRATEGY_ID)
    )

    fun of(agentId: String): Assignment? = all.firstOrNull { it.agentId.equals(agentId.trim(), ignoreCase = true) }

    /** Why [agentId] may not open this order, or null when it is the agent's own instrument and strategy. */
    fun refusal(agentId: String, symbol: String, strategyId: String?): String? {
        val own = of(agentId) ?: return "Agent assignment: $agentId has no assigned strategy."
        return if (TradingUniverse.canonical(symbol) == own.symbol && strategyId == own.strategyId) null
        else "Agent assignment: ${own.agentId} may only trade ${own.symbol} with ${own.strategyId}."
    }
}
