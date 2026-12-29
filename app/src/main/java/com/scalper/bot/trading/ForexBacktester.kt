package com.scalper.bot.trading

import com.scalper.bot.data.Kline
import com.scalper.bot.strategy.Series
import kotlin.math.max

data class ForexBacktestTrade(
    val symbol: String, val side: String, val entryAt: Long, val exitAt: Long,
    val entry: Double, val exit: Double, val grossPct: Double, val netPct: Double,
    val result: String,
    /** Furthest the price went against the entry before the exit, in percent (zero or positive). */
    val adversePct: Double = 0.0,
    /** The signal's tags, so each optional confirmation can be measured against outcomes. */
    val tags: List<String> = emptyList()
)

/** A simulated trade the data ended before closing. It is reported, never counted in the results. */
data class ForexOpenTrade(
    val side: String, val entryAt: Long, val entry: Double, val stop: Double?, val target: Double,
    val last: Double, val netPct: Double, val adversePct: Double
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
    val validationNotes: List<String> = emptyList(),
    val open: ForexOpenTrade? = null
)

/** Where a simulated position left the market; [index] is the bar. */
data class ForexExit(val index: Int, val price: Double, val result: String)

/**
 * Conservative chronological replay. H1/H4 and M5 inputs are closed candles only; entry is next M5 open.
 * If stop and target are both touched in one candle, stop is assumed first. Costs are charged on entry and exit.
 * One setup is entered once per [SetupLedger.HOLD_MS], as in live trading.
 * News blackouts are not replayed: past calendar events are not stored.
 */
object ForexBacktester {
    const val ROUND_TRIP_COST_PCT = 0.18
    private const val M5_MS = 5L * 60_000L
    private const val H1_MS = 60L * 60_000L
    private fun allowedSession(at: Long): Boolean =
        TradingSession.values().any { SessionSchedule.isOpen(it, at) }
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

    /** Retired: the regime router is not the approved GBPUSD MTF strategy and cannot create research trades. */
    @Suppress("UNUSED_PARAMETER")
    fun runRegimeAware(symbol: String, candles: List<Kline>, sessionsOnly: Boolean = false,
        roundTripCostPct: Double = ROUND_TRIP_COST_PCT, entryAllowed: (Long) -> Boolean = { true }
    ): ForexBacktestReport = ForexBacktestReport(
        symbol, 0, candles.size, emptyList(), 0, 0, 0.0, 0.0, 0.0, 0.0, 0.0,
        candles.firstOrNull()?.t ?: 0L, candles.lastOrNull()?.t ?: 0L, "DISABLED_NON_APPROVED_STRATEGY",
        strategyId = "DISABLED:FOREX:REGIME_ROUTER",
        validationNotes = listOf("Only FOREX:MTF_BREAK_RETEST on GBPUSDUSDT perpetual is enabled.")
    )

    private fun disabledReport(symbol: String, h1: List<Kline>, m5: List<Kline>) =
        ForexBacktestReport(symbol, h1.size, m5.size, emptyList(), 0, 0, 0.0, 0.0, 0.0, 0.0, 0.0,
            h1.firstOrNull()?.t ?: 0L, m5.lastOrNull()?.t ?: 0L, "DISABLED_NON_TARGET_INSTRUMENT",
            validationNotes = listOf("Only GBPUSDUSDT perpetual may be backtested for trading."))

    fun run(
        symbol: String, h1: List<Kline>, m5: List<Kline>,
        sessionsOnly: Boolean = false, roundTripCostPct: Double = ROUND_TRIP_COST_PCT,
        entryAllowed: (Long) -> Boolean = { true },
        /** False replays a take-profit-only order: nothing closes a losing trade. */
        stopEnabled: Boolean = true,
        /** True replays only strong rejection candles (the earlier rule). */
        strictCandle: Boolean = false,
        /** Also replay the strict candle rule and report both results side by side. */
        compareCandleRule: Boolean = false
    ): ForexBacktestReport {
        if (symbol.trim().uppercase() != "GBPUSDUSDT") return disabledReport(symbol, h1, m5)
        val trades = ArrayList<ForexBacktestTrade>()
        var open: ForexOpenTrade? = null
        val usedSetups = HashMap<String, Long>()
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
                Series.from(m5.subList(maxOf(0, i + 1 - M5_WINDOW), i + 1)),
                strictCandle = strictCandle
            )
            val signal = decision.signal
            if (signal == null || SetupLedger.taken(usedSetups, signal.setupId, m5[i + 1].t)) { i++; continue }
            val entryBar = m5[i + 1]
            val dir = signal.direction
            val entry = entryBar.o
            val stop = entry * (1.0 - dir * signal.slPercent / 100.0)
            val target = entry * (1.0 + dir * signal.tpPercent / 100.0)
            SetupLedger.claim(usedSetups, signal.setupId, entryBar.t)
            val effectiveStop = when {
                stopEnabled -> stop
                dir > 0 -> Double.NEGATIVE_INFINITY
                else -> Double.POSITIVE_INFINITY
            }
            fun adverse(to: Int, exitPrice: Double?): Double {
                var worst = 0.0
                // The exit bar counts only up to the exit price: what it did afterwards did not happen to this trade.
                for (j in i + 1 until to) worst = max(worst, -dir * ((if (dir > 0) m5[j].l else m5[j].h) / entry - 1.0) * 100.0)
                val lastPoint = exitPrice ?: if (dir > 0) m5[to].l else m5[to].h
                return max(worst, -dir * (lastPoint / entry - 1.0) * 100.0)
            }
            // A trade still open when the data ends is not counted: its result is unknown.
            val exit = exitOf(dir, effectiveStop, target, m5, i + 1)
            if (exit == null) {
                val last = m5.last().c
                open = ForexOpenTrade(signal.side, entryBar.t, entry, stop.takeIf { stopEnabled }, target, last,
                    dir * (last / entry - 1.0) * 100.0 - roundTripCostPct, adverse(m5.lastIndex, null))
                break
            }
            val gross = dir * (exit.price / entry - 1.0) * 100.0
            trades += ForexBacktestTrade(symbol, signal.side, entryBar.t, m5[exit.index].t, entry, exit.price, gross,
                gross - roundTripCostPct, exit.result, adverse(exit.index, if (exit.result == "LOSS") exit.price else null), signal.tags)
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
            trades.size >= 30 && validationNotes.isEmpty() && expectancy > 0 && pf >= 1.2 && drawdown <= 10.0 -> "VALIDATED"
            trades.size >= 30 && (expectancy <= 0.0 || pf < 1.0 || validationNotes.any { it.contains("not profitable") || it.contains("fails net-profit") }) -> "FAILED"
            expectancy > 0.0 -> "PROMISING"
            else -> "UNPROVEN"
        }
        val candleRule = if (!compareCandleRule) emptyList() else {
            val strict = run(symbol, h1, m5, sessionsOnly, roundTripCostPct, entryAllowed, stopEnabled, strictCandle = true)
            listOf(String.format(java.util.Locale.US, "candle rule: flexible %d trades, net %+.3f%%; strict %d trades, net %+.3f%%",
                trades.size, trades.sumOf { it.netPct }, strict.trades.size, strict.netReturnPct))
        }
        return ForexBacktestReport(symbol, h1.size, m5.size, trades, wins, losses,
            if (trades.isEmpty()) 0.0 else wins.toDouble() / trades.size * 100.0,
            pf, expectancy, trades.sumOf { it.netPct }, drawdown,
            h1.firstOrNull()?.t ?: 0L, m5.lastOrNull()?.t ?: 0L,
            status,
            if (trades.isEmpty()) 0.0 else trades.sumOf { it.grossPct } / trades.size, roundTripCostPct,
            "FOREX:MTF_BREAK_RETEST", validationNotes + candleRule + ConfirmationImpact.notes(trades.map { it.tags to it.netPct }), open)
    }
}
