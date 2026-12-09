package com.scalper.bot.agents

import com.scalper.bot.data.ForexMarketUniverse
import com.scalper.bot.data.MarketRepository
import com.scalper.bot.strategy.Series
import com.scalper.bot.trading.DayTradingSquad
import com.scalper.bot.trading.ForexBacktestReport
import com.scalper.bot.trading.ForexBacktester
import com.scalper.bot.trading.ForexPairStore

data class ForexForwardTestReport(
    val symbol: String, val observedAt: Long, val session: String?,
    val status: String, val note: String, val botAssessments: List<com.scalper.bot.trading.DayBotAssessment>,
    val h1Bars: Int, val m5Bars: Int
)

/** Runs each supported Forex pair independently. Missing feeds are reported, never replaced with synthetic history. */
object ForexValidationRunner {
    suspend fun backtestAll(): List<ForexBacktestReport> {
        val out = ArrayList<ForexBacktestReport>()
        for (pair in (ForexMarketUniverse.STRATEGY_PAIRS + ForexPairStore.selection.day).distinct().sorted()) {
            val h1 = MarketRepository.forexKlines(pair, "1h", 2000)
            val m5 = MarketRepository.forexKlines(pair, "5m", 5000)
            if (h1.isEmpty() || m5.isEmpty()) {
                out += ForexBacktestReport(pair, h1.size, m5.size, emptyList(), 0, 0, 0.0, 0.0, 0.0, 0.0, 0.0,
                    h1.firstOrNull()?.t ?: 0L, m5.lastOrNull()?.t ?: 0L, "DATA_UNAVAILABLE")
            } else out += ForexBacktester.run(pair, h1, m5)
        }
        return out
    }

    suspend fun forwardTestAll(): List<ForexForwardTestReport> {
        val now = System.currentTimeMillis()
        val session = SessionRuntime.current()?.name
        val out = ArrayList<ForexForwardTestReport>()
        for (pair in (ForexMarketUniverse.STRATEGY_PAIRS + ForexPairStore.selection.day).distinct().sorted()) {
            val h1 = MarketRepository.forexKlines(pair, "1h", 420)
            val m5 = MarketRepository.forexKlines(pair, "5m", 300)
            if (h1.isEmpty() || m5.isEmpty()) {
                out += ForexForwardTestReport(pair, now, session, "DATA_UNAVAILABLE",
                    "Validated live FX data unavailable; no synthetic candles used.", emptyList(), h1.size, m5.size)
                continue
            }
            val decision = DayTradingSquad.evaluateForex(pair, Series.from(h1), Series.from(m5))
            out += ForexForwardTestReport(pair, now, session,
                if (decision.signal == null) "WAITING" else "SIGNAL_REQUIRES_SESSION_AND_SERVER_APPROVAL",
                decision.note, decision.botAssessments, h1.size, m5.size)
        }
        return out
    }
}
