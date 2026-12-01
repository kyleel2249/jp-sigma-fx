package com.scalper.bot.agents

import com.scalper.bot.AppGraph

/** Used by the Trade loop. Returns null when no real candles exist (simulation only); the Agents tab can opt into simulated candles. */
object AgentCycleRunner {
    suspend fun run(
        symbol: String,
        broker: String,
        capitalUsd: Double,
        leverage: Int,
        leadAgent: String,
        interval: String = "5m"
    ): CycleReport? = AppGraph.hub.runCycle(symbol, broker, capitalUsd, leverage, leadAgent, interval, allowSimulated = false)
}
