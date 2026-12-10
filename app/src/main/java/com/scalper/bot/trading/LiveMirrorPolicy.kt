package com.scalper.bot.trading

import com.scalper.bot.data.TradingModeStore

/** When an agent's Demo order is also sent to Live, and in what shape. Pure Kotlin. */
object LiveMirrorPolicy {
    /** Only an agent's order, requested for Demo while Demo is selected, with the switch on. Manual orders are never copied. */
    fun applies(enabled: Boolean, requestedMode: String, selectedMode: String, agent: String?): Boolean =
        enabled && !agent.isNullOrBlank() && requestedMode == TradingModeStore.DEMO && selectedMode == TradingModeStore.DEMO

    /** Demo may size above the configured capital for tight stops; a Live order never does. */
    fun capital(demoCapitalUsd: Double, configuredUsd: Double): Double = minOf(demoCapitalUsd, configuredUsd)

    /** A mirrored order always carries a strategy id, so the Forex-only and London/New York policy applies to it. */
    fun strategyId(strategyId: String?, agent: String): String = strategyId?.takeIf { it.isNotBlank() } ?: "AGENT:$agent"
}
