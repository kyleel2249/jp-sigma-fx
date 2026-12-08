package com.scalper.bot.trading

import com.scalper.bot.data.Kline
import com.scalper.bot.strategy.Series
import kotlin.math.max

data class ForexBacktestTrade(
    val symbol: String, val side: String, val entryAt: Long, val exitAt: Long,
    val entry: Double, val exit: Double, val grossPct: Double, val netPct: Double,
    val result: String
)

data class ForexBacktestReport(
    val symbol: String, val h1Bars: Int, val m5Bars: Int, val trades: List<ForexBacktestTrade>,
    val wins: Int, val losses: Int, val winRatePct: Double, val profitFactor: Double,
    val expectancyPct: Double, val netReturnPct: Double, val maxDrawdownPct: Double,
    val firstBarAt: Long, val lastBarAt: Long, val status: String
)

/**
 * Conservative chronological replay. H1/H4 and M5 inputs are closed candles only; entry is next M5 open.
 * If stop and target are both touched in one candle, stop is assumed first. Costs are charged on entry and exit.
 */
object ForexBacktester {
    const val ROUND_TRIP_COST_PCT = 0.18
    private const val M5_MS = 5L * 60_000L
    private const val H1_MS = 60L * 60_000L

    private fun sliceUntil(rows: List<Kline>, endExclusive: Int): Series = Series.from(rows.subList(0, endExclusive))

    fun run(symbol: String, h1: List<Kline>, m5: List<Kline>): ForexBacktestReport {
        val trades = ArrayList<ForexBacktestTrade>()
        var i = 60
        while (i < m5.size - 1) {
            val closeAt = m5[i].t + M5_MS
            val closedH1 = h1.indexOfLast { it.t + H1_MS <= closeAt } + 1
            if (closedH1 < ForexMultiTimeframeBreakRetest.MIN_H4_BARS * 4 || i + 1 >= m5.size) { i++; continue }
            val decision = ForexMultiTimeframeBreakRetest.evaluateFromH1(
                symbol, sliceUntil(h1, closedH1), sliceUntil(m5, i + 1)
            )
            val signal = decision.signal
            if (signal == null) { i++; continue }
            val entryBar = m5[i + 1]
            val dir = signal.direction
            val entry = entryBar.o * (1.0 + dir * 0.0003)
            val stop = entry * (1.0 - dir * signal.slPercent / 100.0)
            val target = entry * (1.0 + dir * signal.tpPercent / 100.0)
            var exit = Double.NaN
            var exitAt = 0L
            var result = "OPEN"
            var j = i + 1
            while (j < m5.size) {
                val bar = m5[j]
                val stopHit = if (dir > 0) bar.l <= stop else bar.h >= stop
                val targetHit = if (dir > 0) bar.h >= target else bar.l <= target
                if (stopHit) { exit = stop; exitAt = bar.t; result = "LOSS"; break }
                if (targetHit) { exit = target; exitAt = bar.t; result = "WIN"; break }
                j++
            }
            if (!exit.isFinite()) break
            val gross = dir * (exit / entry - 1.0) * 100.0
            trades += ForexBacktestTrade(symbol, signal.side, entryBar.t, exitAt, entry, exit, gross,
                gross - ROUND_TRIP_COST_PCT, result)
            i = j + 1
        }
        val wins = trades.count { it.netPct > 0.0 }
        val losses = trades.count { it.netPct <= 0.0 }
        val positive = trades.filter { it.netPct > 0.0 }.sumOf { it.netPct }
        val negative = -trades.filter { it.netPct < 0.0 }.sumOf { it.netPct }
        var equity = 0.0
        var peak = 0.0
        var drawdown = 0.0
        trades.forEach { t -> equity += t.netPct; peak = max(peak, equity); drawdown = max(drawdown, peak - equity) }
        val expectancy = trades.map { it.netPct }.average().takeIf { it.isFinite() } ?: 0.0
        val pf = if (negative > 0.0) positive / negative else if (positive > 0.0) Double.POSITIVE_INFINITY else 0.0
        return ForexBacktestReport(symbol, h1.size, m5.size, trades, wins, losses,
            if (trades.isEmpty()) 0.0 else wins.toDouble() / trades.size * 100.0,
            pf, expectancy, trades.sumOf { it.netPct }, drawdown,
            h1.firstOrNull()?.t ?: 0L, m5.lastOrNull()?.t ?: 0L,
            if (trades.size < 30) "INSUFFICIENT_SAMPLE" else if (expectancy > 0 && pf >= 1.2 && drawdown <= 10.0) "PROMISING_REQUIRES_FORWARD_TEST" else "NOT_PROMISING")
    }
}
