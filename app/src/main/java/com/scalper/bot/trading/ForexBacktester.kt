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
    val firstBarAt: Long, val lastBarAt: Long, val status: String,
    /** Average per trade before costs, to show how much of the result costs take. */
    val grossExpectancyPct: Double = 0.0,
    val roundTripCostPct: Double = ForexBacktester.ROUND_TRIP_COST_PCT,
    val strategyId: String = "FOREX:MTF_BREAK_RETEST",
    val validationNotes: List<String> = emptyList()
)

/** Where a simulated position left the market; [index] is the bar. */
data class ForexExit(val index: Int, val price: Double, val result: String)

/**
 * Conservative chronological replay. H1/H4 and M5 inputs are closed candles only; entry is next M5 open.
 * If stop and target are both touched in one candle, stop is assumed first. Costs are charged on entry and exit.
 * News blackouts are not replayed: past calendar events are not stored.
 */
object ForexBacktester {
    const val ROUND_TRIP_COST_PCT = 0.18
    const val USDBRL_ROUND_TRIP_COST_PCT = 0.40
    private const val M5_MS = 5L * 60_000L
    private const val H1_MS = 60L * 60_000L
    private fun allowedSession(at: Long): Boolean =
        SessionSchedule.status(at).open.any { it.name.uppercase() in setOf("LONDON", "NEW_YORK") }
    /** The same amount of history the live evaluation reads. */
    const val H1_WINDOW = 420
    const val M5_WINDOW = 300

    /**
     * First bar from [from] that reaches the stop or the target; the stop wins when one bar reaches both. A bar that opens
     * beyond the stop fills at its open, not at the stop price. Null while still open at the end of the data.
     */
    fun exitOf(direction: Int, stop: Double, target: Double, bars: List<Kline>, from: Int): ForexExit? {
        for (j in from until bars.size) {
            val bar = bars[j]
            val stopHit = if (direction > 0) bar.l <= stop else bar.h >= stop
            if (stopHit) return ForexExit(j, if (direction > 0) minOf(stop, bar.o) else maxOf(stop, bar.o), "LOSS")
            if (if (direction > 0) bar.h >= target else bar.l <= target) return ForexExit(j, target, "WIN")
        }
        return null
    }

    /** Independent chronological replay of regime-specific candidates; entries occur at the next candle open. */
    fun runRegimeAware(symbol: String, candles: List<Kline>, sessionsOnly: Boolean = false,
        roundTripCostPct: Double = if (symbol.equals("USDBRL", true)) USDBRL_ROUND_TRIP_COST_PCT else ROUND_TRIP_COST_PCT,
        entryAllowed: (Long) -> Boolean = { true }
    ): ForexBacktestReport {
        val trades = ArrayList<ForexBacktestTrade>()
        var i = ForexRegimeStrategies.MIN_BARS - 1
        while (i < candles.size - 1) {
            if ((sessionsOnly && !allowedSession(candles[i + 1].t)) || !entryAllowed(candles[i + 1].t)) { i++; continue }
            val candidate = ForexRegimeStrategies.evaluate(symbol, Series.from(candles.subList(maxOf(0, i + 1 - M5_WINDOW), i + 1)))
            if (candidate == null) { i++; continue }
            val entryBar = candles[i + 1]; val dir = candidate.direction; val entry = entryBar.o
            val stop = entry * (1.0 - dir * candidate.stopPct / 100.0)
            val target = entry * (1.0 + dir * candidate.targetPct / 100.0)
            val exit = exitOf(dir, stop, target, candles, i + 1) ?: break
            val gross = dir * (exit.price / entry - 1.0) * 100.0
            trades += ForexBacktestTrade(symbol, if (dir > 0) "LONG" else "SHORT", entryBar.t, candles[exit.index].t, entry, exit.price, gross, gross - roundTripCostPct, exit.result)
            i = exit.index + 1
        }
        val wins = trades.count { it.netPct > 0.0 }; val losses = trades.count { it.netPct <= 0.0 }
        val positive = trades.filter { it.netPct > 0.0 }.sumOf { it.netPct }
        val negative = -trades.filter { it.netPct < 0.0 }.sumOf { it.netPct }
        var equity = 0.0; var peak = 0.0; var drawdown = 0.0
        trades.forEach { equity += it.netPct; peak = max(peak, equity); drawdown = max(drawdown, peak - equity) }
        val expectancy = trades.map { it.netPct }.average().takeIf { it.isFinite() } ?: 0.0
        val pf = if (negative > 0.0) positive / negative else if (positive > 0.0) Double.POSITIVE_INFINITY else 0.0
        val status = if (trades.size < 30) "INSUFFICIENT_SAMPLE" else if (expectancy > 0.0 && pf >= 1.2 && drawdown <= 10.0) "PROMISING_REQUIRES_FORWARD_TEST" else "NOT_PROMISING"
        val notes = listOf("Independent regime-router replay; next-candle entries and stop-first same-bar handling.",
            "Round-trip cost assumption: $roundTripCostPct%; venue spread/fee snapshots are required before promotion.",
            "Low-liquidity and unknown regimes are no-trade states.")
        return ForexBacktestReport(symbol, 0, candles.size, trades, wins, losses, if (trades.isEmpty()) 0.0 else wins.toDouble() / trades.size * 100.0,
            pf, expectancy, trades.sumOf { it.netPct }, drawdown, candles.firstOrNull()?.t ?: 0L, candles.lastOrNull()?.t ?: 0L, status,
            if (trades.isEmpty()) 0.0 else trades.sumOf { it.grossPct } / trades.size, roundTripCostPct, "FOREX:REGIME_ROUTER", notes)
    }
    fun run(
        symbol: String, h1: List<Kline>, m5: List<Kline>,
        sessionsOnly: Boolean = false, roundTripCostPct: Double = ROUND_TRIP_COST_PCT,
        entryAllowed: (Long) -> Boolean = { true }
    ): ForexBacktestReport {
        val trades = ArrayList<ForexBacktestTrade>()
        var i = 60
        var closedH1 = 0
        while (i < m5.size - 1) {
            val closeAt = m5[i].t + M5_MS
            while (closedH1 < h1.size && h1[closedH1].t + H1_MS <= closeAt) closedH1++
            if (closedH1 < ForexMultiTimeframeBreakRetest.MIN_H4_BARS * 4 ||
                (sessionsOnly && !allowedSession(m5[i + 1].t)) || !entryAllowed(m5[i + 1].t)) { i++; continue }
            val decision = ForexMultiTimeframeBreakRetest.evaluateFromH1(
                symbol,
                Series.from(h1.subList(maxOf(0, closedH1 - H1_WINDOW), closedH1)),
                Series.from(m5.subList(maxOf(0, i + 1 - M5_WINDOW), i + 1))
            )
            val signal = decision.signal
            if (signal == null) { i++; continue }
            val entryBar = m5[i + 1]
            val dir = signal.direction
            val entry = entryBar.o
            val stop = entry * (1.0 - dir * signal.slPercent / 100.0)
            val target = entry * (1.0 + dir * signal.tpPercent / 100.0)
            // A trade still open when the data ends is not counted: its result is unknown.
            val exit = exitOf(dir, stop, target, m5, i + 1) ?: break
            val gross = dir * (exit.price / entry - 1.0) * 100.0
            trades += ForexBacktestTrade(symbol, signal.side, entryBar.t, m5[exit.index].t, entry, exit.price, gross,
                gross - roundTripCostPct, exit.result)
            i = exit.index + 1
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
        val isCoreMajor = symbol.equals("GBPUSD", true) || symbol.equals("GBPUSDT", true) || symbol.equals("GBPUSDUSDT", true)
        val firstAt = m5.firstOrNull()?.t ?: 0L
        val span = (m5.lastOrNull()?.t ?: 0L) - firstAt
        val validationStart = firstAt + (span * 0.60).toLong()
        val unseenStart = firstAt + (span * 0.80).toLong()
        val validationTrades = trades.filter { it.entryAt >= validationStart && it.entryAt < unseenStart }
        val unseenTrades = trades.filter { it.entryAt >= unseenStart }
        val outOfSample = trades.filter { it.entryAt >= validationStart }
        val validationNotes = ArrayList<String>()
        if (isCoreMajor) {
            if (validationTrades.size < 3) validationNotes += "validation segment has fewer than 3 trades"
            if (unseenTrades.size < 3) validationNotes += "unseen segment has fewer than 3 trades"
            if (outOfSample.size < 8) validationNotes += "out-of-sample sample has fewer than 8 trades"
            if (validationTrades.sumOf { it.netPct } <= 0.0) validationNotes += "validation segment is not profitable after costs"
            val unseenNet = unseenTrades.sumOf { it.netPct }
            val unseenLoss = -unseenTrades.filter { it.netPct < 0.0 }.sumOf { it.netPct }
            val unseenGain = unseenTrades.filter { it.netPct > 0.0 }.sumOf { it.netPct }
            val unseenPf = if (unseenLoss > 0.0) unseenGain / unseenLoss else if (unseenGain > 0.0) Double.POSITIVE_INFINITY else 0.0
            if (unseenNet <= 0.0 || unseenPf < 1.05) validationNotes += "unseen segment fails net-profit/profit-factor gate"
        }
        val status = when {
            trades.size < 30 -> "INSUFFICIENT_SAMPLE"
            isCoreMajor && validationNotes.isNotEmpty() -> "MAJOR_VALIDATION_FAILED"
            expectancy > 0 && pf >= 1.2 && drawdown <= 10.0 -> "PROMISING_REQUIRES_FORWARD_TEST"
            else -> "NOT_PROMISING"
        }
        return ForexBacktestReport(symbol, h1.size, m5.size, trades, wins, losses,
            if (trades.isEmpty()) 0.0 else wins.toDouble() / trades.size * 100.0,
            pf, expectancy, trades.sumOf { it.netPct }, drawdown,
            h1.firstOrNull()?.t ?: 0L, m5.lastOrNull()?.t ?: 0L,
            status,
            if (trades.isEmpty()) 0.0 else trades.sumOf { it.grossPct } / trades.size, roundTripCostPct,
            "FOREX:MTF_BREAK_RETEST", validationNotes)
    }
}
