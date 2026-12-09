package com.scalper.bot.agents

import com.scalper.bot.AppGraph

/** Used by the Trade loop. Returns null when no real candles exist (simulation only); the Agents tab can opt into simulated candles. */
object AgentCycleRunner {
    /** Dedicated FX Day Trading path; spot FX is server-simulated and never routed to Bitget live execution. */
    suspend fun runForex(symbol: String, capitalUsd: Double, leverage: Int): ForexCycleReport? =
        ForexAgentCycleRunner.run(symbol, capitalUsd, leverage)

    /** Independent candle-confirmed Bitget CFD Forex Scalp department. */
    suspend fun runForexScalp(symbol: String, capitalUsd: Double, leverage: Int): ForexScalpCycleReport? =
        ForexScalpCycleRunner.run(symbol, capitalUsd, leverage)

    suspend fun backtestAllForexPairs() = ForexValidationRunner.backtestAll()
    suspend fun forwardTestAllForexPairs() = ForexValidationRunner.forwardTestAll()

    suspend fun run(
        symbol: String,
        broker: String,
        capitalUsd: Double,
        leverage: Int,
        leadAgent: String,
        interval: String = "5m"
    ): CycleReport? = AppGraph.hub.runCycle(symbol, broker, capitalUsd, leverage, leadAgent, interval, allowSimulated = false)
}
