package com.scalper.bot.trading

import com.scalper.bot.data.Kline
import com.scalper.bot.engine.AlphaAgentEngine
import com.scalper.bot.engine.AlphaAgentPersona
import com.scalper.bot.engine.CandleAnalysis
import com.scalper.bot.engine.EconomicEventContext
import com.scalper.bot.engine.ExecutionCostProfile
import com.scalper.bot.engine.LiquidityIntelSnapshot
import com.scalper.bot.engine.LiveCandleAnalyzer
import com.scalper.bot.engine.PositionRiskContext
import com.scalper.bot.engine.ScalperBotPersona
import com.scalper.bot.engine.SessionOpeningRange
import com.scalper.bot.engine.SpecializedBotEngine
import com.scalper.bot.engine.TradeSignalType

/**
 * Brings the specialised scalper bots and alpha agents into the shared strategy vote, computed only from real candles
 * (and the real order book when supplied). Personas that are filters rather than directional strategies, or that need
 * data the app does not have, are listed with a neutral vote and the reason, so nothing is invented.
 */
object PersonaStrategies {
    private const val DAY_MS = 86_400_000L

    private val botFamily = mapOf(
        ScalperBotPersona.NYX to StrategyFamily.MOMENTUM,
        ScalperBotPersona.VEGA to StrategyFamily.SMART_MONEY_CONCEPTS,
        ScalperBotPersona.CIPHER to StrategyFamily.SMART_MONEY_CONCEPTS,
        ScalperBotPersona.PULSE to StrategyFamily.MOMENTUM,
        ScalperBotPersona.WRAITH to StrategyFamily.MEAN_REVERSION,
        ScalperBotPersona.VECTOR to StrategyFamily.BREAKOUT,
        ScalperBotPersona.SHADE to StrategyFamily.MEAN_REVERSION
    )
    private val agentFamily = mapOf(
        AlphaAgentPersona.ATLAS to StrategyFamily.TREND_FOLLOWING,
        AlphaAgentPersona.LYRA to StrategyFamily.BREAKOUT,
        AlphaAgentPersona.KESTREL to StrategyFamily.TREND_FOLLOWING,
        AlphaAgentPersona.MORPHEUS to StrategyFamily.MEAN_REVERSION
    )

    private fun direction(s: TradeSignalType) = when (s) {
        TradeSignalType.BUY, TradeSignalType.ALPHA_BUY, TradeSignalType.LIQ_SWEEP_LONG -> SetupDirection.LONG
        TradeSignalType.SELL, TradeSignalType.ALPHA_SELL, TradeSignalType.LIQ_SWEEP_SHORT -> SetupDirection.SHORT
        TradeSignalType.NONE -> SetupDirection.NEUTRAL
    }

    /** Higher-timeframe bias from every third candle close, anchored on the latest one. */
    private fun higherBias(rows: List<CandleAnalysis>): String {
        val closes = rows.indices.reversed().filter { (rows.lastIndex - it) % 3 == 0 }.reversed().map { rows[it].close.toDouble() }.toDoubleArray()
        if (closes.size < 20) return "unknown"
        val fast = LiveCandleAnalyzer.ema(closes, 9).last()
        val slow = LiveCandleAnalyzer.ema(closes, 21).last()
        return if (fast > slow) "HTF \u2191" else if (fast < slow) "HTF \u2193" else "HTF flat"
    }

    /** First six candles of the latest candle's UTC day, once the day has moved past them. */
    private fun openingRange(candles: List<MarketCandle>): SessionOpeningRange? {
        val day = candles.last().openTime / DAY_MS
        val today = candles.filter { it.openTime / DAY_MS == day }
        if (today.size <= 6) return null
        val first = today.take(6)
        val high = first.maxOf { it.high }.toFloat()
        val low = first.minOf { it.low }.toFloat()
        val last = candles.last().close.toFloat()
        return SessionOpeningRange("UTC day open", high, low, last > high || last < low)
    }

    fun evaluate(candles: List<MarketCandle>, orderFlow: OrderBookStrategyAssessment? = null): List<StrategySignal> {
        val rows = LiveCandleAnalyzer.analyze(candles.map { Kline(it.openTime, it.open, it.high, it.low, it.close, it.volume) })
        if (rows.size < 4) return emptyList()
        val imbalance = orderFlow?.takeIf { it.executable }?.imbalancePct?.toFloat() ?: 0f
        val intel = LiquidityIntelSnapshot(imbalance, 0f, "not supplied", "not supplied", higherBias(rows), "not supplied", 0f)
        // Execution cost is enforced by the spread and risk checks on the order path, not by these votes.
        val costs = ExecutionCostProfile(0f, 1f, 0f, 0f, 1f)
        val range = openingRange(candles)
        val calendar = EconomicEventContext(Int.MAX_VALUE, "no calendar feed", 0)
        val risk = PositionRiskContext(0, 1, 0f, -100f)
        val out = ArrayList<StrategySignal>()
        fun neutral(id: String, why: String) { out += StrategySignal(id, StrategyFamily.VOLATILITY_FILTER, SetupDirection.NEUTRAL, 0, why) }
        fun vote(id: String, family: StrategyFamily, signal: TradeSignalType, confidence: Int, why: String) {
            val d = direction(signal)
            out += StrategySignal(id, family, d, if (d == SetupDirection.NEUTRAL) 0 else confidence.coerceIn(0, 100), why)
        }

        ScalperBotPersona.values().forEach { bot ->
            val id = "bot_" + bot.name.lowercase(java.util.Locale.US)
            val family = botFamily[bot]
            if (family == null) neutral(id, "Execution-cost filter, not a directional strategy; enforced by spread and risk checks")
            else SpecializedBotEngine.evaluate(bot, rows, intel, costs).let { vote(id, family, it.signal, it.confidence, it.reason) }
        }
        AlphaAgentPersona.values().forEach { agent ->
            val id = "agent_" + agent.name.lowercase(java.util.Locale.US)
            val family = agentFamily[agent]
            when {
                family == null -> neutral(id, when (agent) {
                    AlphaAgentPersona.ORACLE -> "Abstains: no economic calendar feed is configured"
                    AlphaAgentPersona.MERIDIAN -> "Abstains: no correlated-market feed for this pair"
                    else -> "Risk, regime and emergency-veto filter, not a directional strategy"
                })
                agent == AlphaAgentPersona.LYRA && range == null -> neutral(id, "Abstains: the opening range is not complete")
                else -> AlphaAgentEngine.evaluate(agent, rows, intel, range ?: SessionOpeningRange("none", 0f, 0f, false), calendar, risk)
                    .let { vote(id, family, it.signal, it.confidence, it.reason) }
            }
        }
        return out
    }
}
