package com.scalper.bot.trading

import java.util.Locale
import java.util.Random
import kotlin.math.ceil
import kotlin.math.sqrt

/** 90% range for the average result of one trade. */
data class MeanInterval(val lowPct: Double, val highPct: Double)

/**
 * How much a backtest result can be trusted: coverage, consistency over time and the uncertainty of the average.
 * Reported alongside validation; it does not change what passes. Deterministic and pure Kotlin.
 */
object BacktestEvidence {
    const val FOLDS = 5
    private const val RESAMPLES = 2_000
    private const val MIN_FOR_INTERVAL = 5
    private const val Z_ONE_SIDED_95 = 1.645
    private const val DAY_MS = 86_400_000.0

    fun meanInterval(netPcts: List<Double>, seed: Long = 17L): MeanInterval? {
        val n = netPcts.size
        if (n < MIN_FOR_INTERVAL) return null
        val random = Random(seed)
        val values = netPcts.toDoubleArray()
        val means = DoubleArray(RESAMPLES) {
            var sum = 0.0
            repeat(n) { sum += values[random.nextInt(n)] }
            sum / n
        }
        means.sort()
        return MeanInterval(means[(RESAMPLES * 0.05).toInt()], means[(RESAMPLES * 0.95).toInt() - 1])
    }

    /** Equal stretches of time: how many with trades there were, and how many of those earned. */
    fun folds(trades: List<DeptTrade>, firstMs: Long, lastMs: Long, count: Int = FOLDS): Pair<Int, Int> {
        val span = (lastMs - firstMs).coerceAtLeast(1L)
        val groups = trades.groupBy { ((it.atMs - firstMs) * count / span).toInt().coerceIn(0, count - 1) }
        return groups.values.count { fold -> fold.sumOf { it.netPct } > 0.0 } to groups.size
    }

    /** Roughly how many trades are needed before an average this size can be told apart from zero. Null when not positive. */
    fun tradesNeeded(netPcts: List<Double>): Int? {
        if (netPcts.size < 2) return null
        val mean = netPcts.average()
        if (mean <= 0.0) return null
        val sd = sqrt(netPcts.sumOf { (it - mean) * (it - mean) } / (netPcts.size - 1))
        val needed = ceil((Z_ONE_SIDED_95 * sd / mean).let { it * it })
        return needed.coerceIn(1.0, 1_000_000.0).toInt()
    }

    fun lines(report: BacktestReport): List<String> {
        val nets = report.trades.map { it.netPct }
        val days = (report.lastMs - report.firstMs).coerceAtLeast(0L) / DAY_MS
        val out = ArrayList<String>()
        out += String.format(Locale.US, "Coverage: %d candles over %.1f days, %d trades", report.bars, days, nets.size)
        val (profitable, used) = folds(report.trades, report.firstMs, report.lastMs)
        if (used > 0) out += "Consistency: $profitable of $used time slices profitable"
        meanInterval(nets)?.let {
            val verdict = when {
                it.lowPct > 0.0 -> "above zero"
                it.highPct < 0.0 -> "below zero"
                else -> "not distinguishable from zero"
            }
            out += String.format(Locale.US, "Average per trade, 90%% range: %+.3f%% to %+.3f%% (%s)", it.lowPct, it.highPct, verdict)
        }
        tradesNeeded(nets)?.let { if (it > nets.size) out += "Sample: about $it trades needed to confirm this average, ${nets.size} so far" }
        return out
    }

    /** One line per department with every tested pair's trades together. */
    fun pooled(reports: List<BacktestReport>): List<String> = reports.groupBy { it.dept }.map { (dept, list) ->
        val nets = list.flatMap { r -> r.trades }.sortedBy { it.atMs }.map { it.netPct }
        val range = meanInterval(nets)?.let { String.format(Locale.US, " | 90%% range %+.3f%% to %+.3f%%", it.lowPct, it.highPct) } ?: ""
        "${dept.label}, ${list.size} pair(s) together: ${TradeStats.of(nets).describe()}$range"
    }
}
