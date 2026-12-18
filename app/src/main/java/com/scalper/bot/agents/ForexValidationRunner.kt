package com.scalper.bot.agents

import com.scalper.bot.data.ForexMarketUniverse
import com.scalper.bot.data.MarketRepository
import com.scalper.bot.desk.RegimeDetector
import com.scalper.bot.strategy.Series
import com.scalper.bot.trading.BacktestData
import com.scalper.bot.trading.DayTradingSquad
import com.scalper.bot.trading.ForexBacktestReport
import com.scalper.bot.trading.ForexBacktester
import com.scalper.bot.trading.UsdBrlRetest
import com.scalper.bot.trading.ForexPairStore
import com.scalper.bot.trading.ForexRegimeCandidate
import com.scalper.bot.trading.ForexRegimeStrategies
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

data class ForexForwardTestReport(
    val symbol: String, val observedAt: Long, val session: String?,
    val status: String, val note: String, val botAssessments: List<com.scalper.bot.trading.DayBotAssessment>,
    val h1Bars: Int, val m5Bars: Int,
    val researchCandidate: ForexRegimeCandidate? = null
)

/** Runs each supported Forex pair independently. Missing feeds are reported, never replaced with synthetic history. */
object ForexValidationRunner {
    /** Scalp and Day CFD selections as plain pairs (AUDCAD.s -> AUDCAD) so one pair is tested once, not per account suffix. */
    fun selectedForexPairs(): List<String> =
        (ForexPairStore.selection.scalping + ForexPairStore.selection.day).map { ForexMarketUniverse.canonicalForexPair(it) }.distinct()

    /** Only the pairs explicitly selected in the Scalp and/or Day picker are eligible for research. */
    fun backtestPairs(): List<String> = selectedForexPairs().distinct().sorted()

    /** Re-check the live selection between pair jobs so a deselected pair is not processed later in the same batch. */
    private fun stillSelected(pair: String): Boolean = pair in selectedForexPairs()

    /** Replays the H4/H1/M5 strategy per pair on long history, open-market entries in every session, as it trades. */
    suspend fun backtestAll(onProgress: (String, List<ForexBacktestReport>) -> Unit = { _, _ -> }): List<ForexBacktestReport> {
        val out = ArrayList<ForexBacktestReport>()
        for (pair in backtestPairs()) {
            if (!stillSelected(pair)) continue
            onProgress(pair, out.toList())
            val usdBrl = UsdBrlRetest.isUsdBrl(pair)
            var source = "Bitget CFD history"
            if (!stillSelected(pair)) continue
            var h1 = BacktestData.forex(pair, "1h", BacktestData.FOREX_H1_BARS)
            if (!stillSelected(pair)) continue
            var m5 = BacktestData.forex(pair, "5m", BacktestData.FOREX_M5_BARS)
            if (usdBrl && (h1.isEmpty() || m5.isEmpty())) {
                // The CFD feed gave nothing: test the same market on the public USDT perpetual rather than skip it.
                val perpH1 = BacktestData.forex(UsdBrlRetest.PERPETUAL, "1h", BacktestData.FOREX_H1_BARS)
                val perpM5 = BacktestData.forex(UsdBrlRetest.PERPETUAL, "5m", BacktestData.FOREX_M5_BARS)
                if (perpH1.isNotEmpty() && perpM5.isNotEmpty()) { h1 = perpH1; m5 = perpM5; source = "Bitget ${UsdBrlRetest.PERPETUAL} perpetual history (CFD feed empty)" }
            }
            if (h1.isEmpty() || m5.isEmpty()) {
                val empty = ForexBacktestReport(pair, h1.size, m5.size, emptyList(), 0, 0, 0.0, 0.0, 0.0, 0.0, 0.0,
                    h1.firstOrNull()?.t ?: 0L, m5.lastOrNull()?.t ?: 0L, "DATA_UNAVAILABLE")
                out += if (usdBrl) empty.copy(validationNotes = UsdBrlRetest.lines(UsdBrlRetest.assess(empty, "none: CFD and perpetual history both empty"))) else empty
            } else if (!usdBrl) {
                out += withContext(Dispatchers.Default) { ForexBacktester.run(pair, h1, m5, sessionsOnly = true, roundTripCostPct = ForexBacktester.ROUND_TRIP_COST_PCT) }
            } else {
                val cost = ForexBacktester.USDBRL_ROUND_TRIP_COST_PCT
                withContext(Dispatchers.Default) {
                    // Both replays use the same modeled round-trip transaction cost and entry window; each gets its own evidence block.
                    val breakRetest = ForexBacktester.run(pair, h1, m5, sessionsOnly = true, roundTripCostPct = cost, entryAllowed = UsdBrlRetest::windowOpen)
                    val regime = ForexBacktester.runRegimeAware(pair, m5, sessionsOnly = true, roundTripCostPct = cost, entryAllowed = UsdBrlRetest::windowOpen)
                    listOf(breakRetest, regime).map {
                        it.copy(validationNotes = it.validationNotes + UsdBrlRetest.lines(UsdBrlRetest.assess(it, source)))
                    }
                }.let { out += it }
            }
        }
        return out
    }

    suspend fun forwardTestAll(): List<ForexForwardTestReport> {
        val now = System.currentTimeMillis()
        val session = SessionRuntime.current()?.name
        val out = ArrayList<ForexForwardTestReport>()
        for (pair in selectedForexPairs()) {
            if (!stillSelected(pair)) continue
            val h1 = MarketRepository.forexKlines(pair, "1h", 420)
            if (!stillSelected(pair)) continue
            val m5 = MarketRepository.forexKlines(pair, "5m", 300)
            if (h1.isEmpty() || m5.isEmpty()) {
                out += ForexForwardTestReport(pair, now, session, "DATA_UNAVAILABLE",
                    "Validated live FX data unavailable; no synthetic candles used.", emptyList(), h1.size, m5.size)
                continue
            }
            val h1Series = Series.from(h1)
            val m5Series = Series.from(m5)
            val decision = DayTradingSquad.evaluateForex(pair, h1Series, m5Series)
            val regime = RegimeDetector.detect(m5Series).regime
            val researchCandidate = if (pair == "USDJPY") {
                ForexRegimeStrategies.usdJpyPulse(m5Series, regime)
                    ?: ForexRegimeStrategies.usdJpyMeanReversion(m5Series, regime)
            } else ForexRegimeStrategies.evaluate(pair, m5Series)
            val status = when {
                decision.signal != null -> "SIGNAL_REQUIRES_SESSION_AND_SERVER_APPROVAL"
                researchCandidate != null -> "REGIME_CANDIDATE_REQUIRES_DEMO_FORWARD_PROMOTION"
                else -> "WAITING"
            }
            val note = researchCandidate?.let { "${it.strategyId} candidate (${it.regime}): ${it.reasons.joinToString("; ")}. Demo forward sample and promotion are still required." }
                ?: decision.note
            out += ForexForwardTestReport(pair, now, session, status, note, decision.botAssessments, h1.size, m5.size, researchCandidate)
        }
        return out
    }
}
