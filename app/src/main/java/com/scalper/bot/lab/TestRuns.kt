package com.scalper.bot.lab

import com.scalper.bot.data.Kline
import com.scalper.bot.strategy.Series
import com.scalper.bot.trading.ForexBacktestTrade
import com.scalper.bot.trading.ForexBacktester
import com.scalper.bot.trading.ForexMultiTimeframeBreakRetest
import com.scalper.bot.trading.ForexOpenTrade
import kotlin.math.max

/**
 * Backtest: the strategy replayed over candles that already happened.
 * Forward test: the same replay, limited to entries after the moment the test was started, so it is judged on prices
 * that did not exist when it began. Neither places an order. Pure Kotlin.
 */
enum class TestKind(val label: String) { BACKTEST("Backtest"), FORWARD("Forward test") }

/** Totals of closed trades. Percentages are price moves after costs, without leverage, added trade by trade. */
data class TestStats(
    val trades: Int, val wins: Int, val winRatePct: Double, val netPct: Double, val averagePct: Double,
    /** Null when there is no losing trade to divide by. */
    val profitFactor: Double?, val maxDrawdownPct: Double, val worstAdversePct: Double
) {
    val losses: Int get() = trades - wins

    companion object {
        fun of(list: List<ForexBacktestTrade>, open: ForexOpenTrade? = null): TestStats {
            var equity = 0.0
            var peak = 0.0
            var drawdown = 0.0
            list.forEach { equity += it.netPct; peak = max(peak, equity); drawdown = max(drawdown, peak - equity) }
            val wins = list.count { it.netPct > 0.0 }
            val gain = list.filter { it.netPct > 0.0 }.sumOf { it.netPct }
            val loss = -list.filter { it.netPct < 0.0 }.sumOf { it.netPct }
            return TestStats(
                list.size, wins, if (list.isEmpty()) 0.0 else wins * 100.0 / list.size, equity,
                if (list.isEmpty()) 0.0 else equity / list.size, if (loss > 0.0) gain / loss else null, drawdown,
                max(list.maxOfOrNull { it.adversePct } ?: 0.0, open?.adversePct ?: 0.0)
            )
        }
    }
}

/** One replay: the strategy with its stop, and the same signals as a take-profit-only order (how Live sends them). */
data class TestRun(
    val kind: TestKind,
    val atMs: Long,
    /** First and last candle entries could come from. */
    val fromMs: Long,
    val toMs: Long,
    val candles: Int,
    val trades: List<ForexBacktestTrade>,
    val open: ForexOpenTrade?,
    val noStopTrades: List<ForexBacktestTrade>,
    val noStopOpen: ForexOpenTrade?,
    /** What the strategy is waiting for on the newest closed candle. */
    val nowNote: String
) {
    val stats: TestStats get() = TestStats.of(trades, open)
    val noStopStats: TestStats get() = TestStats.of(noStopTrades, noStopOpen)
}

object TestRuns {
    const val M5_MS = 5L * 60_000L
    const val H1_MS = 60L * 60_000L
    const val DAY_MS = 24L * H1_MS
    /** The most M5 candles one download can reach (about 57 days). */
    const val MAX_M5_BARS = 16_500
    /** A forward test replays at most this far back; older closed trades come from the saved copy. */
    const val MAX_FORWARD_REPLAY_MS = 50L * DAY_MS
    private const val SYMBOL = "GBPUSDUSDT"
    private val H1_WARMUP = ForexMultiTimeframeBreakRetest.MIN_H4_BARS * 4

    fun m5Target(fromMs: Long, nowMs: Long): Int =
        ((nowMs - fromMs) / M5_MS + ForexBacktester.M5_WINDOW + 12).coerceIn(600L, MAX_M5_BARS.toLong()).toInt()

    fun h1Target(fromMs: Long, nowMs: Long): Int =
        ((nowMs - fromMs).coerceAtLeast(0L) / H1_MS + ForexBacktester.H1_WINDOW + 4).toInt()

    /** Earliest entry the downloaded candles can judge fairly, or null when there are too few. */
    fun earliestEntry(h1: List<Kline>, m5: List<Kline>): Long? {
        val a = m5.getOrNull(ForexBacktester.M5_WINDOW)?.t ?: return null
        val b = h1.getOrNull(H1_WARMUP)?.t ?: return null
        return max(a, b)
    }

    /** Replays entries from [fromMs] (or the earliest the candles allow). Null when there is not enough history. */
    fun replay(
        kind: TestKind, h1: List<Kline>, m5: List<Kline>, fromMs: Long, nowMs: Long, check: () -> Unit = {}
    ): TestRun? {
        val from = max(fromMs, earliestEntry(h1, m5) ?: return null)
        fun run(stop: Boolean) = ForexBacktester.run(
            SYMBOL, h1, m5, sessionsOnly = true, entryAllowed = { check(); it >= from }, stopEnabled = stop
        )
        val withStop = run(true)
        val noStop = run(false)
        val checked = m5.count { it.t >= from }
        return TestRun(
            kind, nowMs, from, m5.last().t + M5_MS, checked, withStop.trades, withStop.open, noStop.trades, noStop.open,
            nowNote(h1, m5)
        )
    }

    private fun nowNote(h1: List<Kline>, m5: List<Kline>): String {
        val closeAt = m5.last().t + M5_MS
        val closed = h1.filter { it.t + H1_MS <= closeAt }
        val decision = ForexMultiTimeframeBreakRetest.evaluateFromH1(
            SYMBOL, Series.from(closed.takeLast(ForexBacktester.H1_WINDOW)), Series.from(m5.takeLast(ForexBacktester.M5_WINDOW))
        )
        val side = decision.signal?.side?.let { "$it signal: " } ?: ""
        return side + decision.note
    }

    /** Saved trades older than the replayed window stay; everything inside it is what the replay just found. */
    fun merge(saved: List<ForexBacktestTrade>, fresh: List<ForexBacktestTrade>, replayedFromMs: Long): List<ForexBacktestTrade> =
        (saved.filter { it.entryAt < replayedFromMs } + fresh).distinctBy { it.entryAt }.sortedBy { it.entryAt }

    /** Where the next replay of a forward test starts: the start itself while it is in reach. */
    fun forwardFrom(startMs: Long, saved: List<ForexBacktestTrade>, nowMs: Long): Long {
        val reach = nowMs - MAX_FORWARD_REPLAY_MS
        if (startMs >= reach) return startMs
        // Never open a trade while a saved one was still running.
        return max(reach, saved.filter { it.entryAt < reach }.maxOfOrNull { it.exitAt + M5_MS } ?: reach)
    }
}
