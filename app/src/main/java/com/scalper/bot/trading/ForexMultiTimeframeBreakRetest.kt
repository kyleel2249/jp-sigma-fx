package com.scalper.bot.trading
import com.scalper.bot.strategy.Indicators
import com.scalper.bot.strategy.Series
import kotlin.math.max
import kotlin.math.min

/** Closed-candle-only Forex H4/H1/M5 breakout-retest evaluator. */
object ForexMultiTimeframeBreakRetest {
    const val TAG = "forex_mtf_break_retest"
    val SUPPORTED_PAIRS = setOf("GBPUSD", "GBPUSDT", "GBPUSDUSDT", "EURUSD", "AUDUSD", "NZDUSD", "USDJPY", "USDCAD", "USDCHF", "GBPJPY", "EURGBP", "EURJPY", "USDBRL")
    const val MIN_H4_BARS = 55
    const val MIN_H1_BARS = 25
    const val MIN_M5_BARS = 60
    /** M5 bars (one hour) searched for a touch of the broken zone. The Forex council's Retest Agent reads the same value. */
    const val RETEST_LOOKBACK = 12
    /** The rejection close may be the latest closed M5 candle or one of the previous [CONFIRM_GRACE_BARS] - 1, so a late scan does not lose the setup. */
    private const val CONFIRM_GRACE_BARS = 3
    private const val ZONE_BARS = 20
    private const val BREAK_LOOKBACK = 8
    private const val ATR_PERIOD = 14
    private const val RETEST_TOL_ATR = 0.35
    private const val MIN_WICK_SHARE = 0.30
    private const val MIN_CLOSE_LOCATION = 0.65
    private const val RR = 2.0

    fun evaluate(symbol: String, h4: Series, h1: Series, m5: Series, paused: Set<String> = emptySet()): DeptDecision {
        val pair = symbol.trim().uppercase()
        if (!ForexStrategyAssignments.supports(pair)) return DeptDecision(null, "Forex MTF strategy is assigned only to GBPUSD/GBPUSDT; $pair is not eligible")
        if (TAG in paused) return DeptDecision(null, "Forex MTF breakout/retest is paused")
        if (h4.size < MIN_H4_BARS || h1.size < MIN_H1_BARS || m5.size < MIN_M5_BARS)
            return DeptDecision(null, "insufficient closed candles: H4 ${h4.size}/$MIN_H4_BARS, H1 ${h1.size}/$MIN_H1_BARS, M5 ${m5.size}/$MIN_M5_BARS")
        val e20 = Indicators.ema(h4.c, 20)
        val e50 = Indicators.ema(h4.c, 50)
        val hi = h4.size - 1
        val dir = when {
            !e20[hi].isNaN() && !e50[hi].isNaN() && e20[hi] > e50[hi] && h4.c[hi] > e50[hi] -> 1
            !e20[hi].isNaN() && !e50[hi].isNaN() && e20[hi] < e50[hi] && h4.c[hi] < e50[hi] -> -1
            else -> 0
        }
        if (dir == 0) return DeptDecision(null, "H4 trend is neutral or unavailable")
        val zoneStart = hi - ZONE_BARS
        val zone = if (dir > 0) (zoneStart until hi).maxOf { h4.h[it] } else (zoneStart until hi).minOf { h4.l[it] }
        val h1Last = h1.size - 1
        val fromBreak = max(0, h1Last - BREAK_LOOKBACK + 1)
        val breakout = (fromBreak..h1Last).lastOrNull { i ->
            if (dir > 0) h1.c[i] > zone && h1.c[i] > h1.o[i] else h1.c[i] < zone && h1.c[i] < h1.o[i]
        } ?: return DeptDecision(null, "waiting for H1 candle close beyond the H4 structural zone")
        if ((h1.c[h1Last] - zone) * dir <= 0.0) return DeptDecision(null, "H1 breakout no longer holds beyond the structural zone")
        val breakoutClosedAt = h1.t[breakout] + 60L * 60L * 1000L
        val h1Atr = Indicators.atr(h1.h, h1.l, h1.c, ATR_PERIOD)[breakout]
        if (h1Atr.isNaN() || h1Atr <= 0.0 || (h1.c[breakout] - zone) * dir < 0.05 * h1Atr && !EntryPolicy.bypass("H1 breakout size"))
            return DeptDecision(null, "H1 close did not decisively clear the H4 zone")
        val m5Atr = Indicators.atr(m5.h, m5.l, m5.c, ATR_PERIOD)
        val last = m5.size - 1
        val from = max(0, last - RETEST_LOOKBACK + 1)
        if (m5Atr[last].isNaN() || m5Atr[last] <= 0.0) return DeptDecision(null, "M5 ATR unavailable")
        val tolerance = RETEST_TOL_ATR * m5Atr[last]
        fun touchedAt(i: Int): Boolean =
            m5.t[i] >= breakoutClosedAt && (if (dir > 0) m5.l[i] <= zone + tolerance else m5.h[i] >= zone - tolerance)
        if (!(from..last).any { touchedAt(it) }) return DeptDecision(null, "waiting for M5 retest of the broken H4 zone")
        ForexEntryFilters.structureRefusal(h1, breakout, zone, dir, h1Atr, m5.c[last], m5.t[last])
            ?.let {
                // A closed market always blocks; a failed or extended breakout is a quality judgement.
                if (ForexEntryFilters.marketClosed(m5.t[last] + 5 * 60_000L) || !EntryPolicy.bypass("Breakout structure")) return DeptDecision(null, it)
            }
        /** A directional close at [k]: body with the trend, close beyond the zone and, unless [relaxShape], a real rejection wick and close location. */
        fun rejectsAt(k: Int, relaxShape: Boolean): Boolean {
            val candleRange = m5.h[k] - m5.l[k]
            if (candleRange <= 0.0) return false
            if ((m5.c[k] - m5.o[k]) * dir <= 0.0 || (m5.c[k] - zone) * dir <= 0.0) return false
            if (relaxShape) return true
            val wick = if (dir > 0) min(m5.o[k], m5.c[k]) - m5.l[k] else m5.h[k] - max(m5.o[k], m5.c[k])
            val closeLocation = if (dir > 0) (m5.c[k] - m5.l[k]) / candleRange else (m5.h[k] - m5.c[k]) / candleRange
            return wick / candleRange >= MIN_WICK_SHARE && closeLocation >= MIN_CLOSE_LOCATION
        }
        // Newest first. The zone must have been touched at or before the confirming candle, and the structure checks above
        // already ran on the current price, so a stale or run-away setup is refused.
        val earliest = max(from, last - CONFIRM_GRACE_BARS + 1)
        var confirm: Int? = (last downTo earliest).firstOrNull { k -> rejectsAt(k, false) && (from..k).any { touchedAt(it) } }
        if (confirm == null && rejectsAt(last, true) && EntryPolicy.bypass("M5 rejection shape")) confirm = last
        if (confirm == null) {
            return DeptDecision(null, if (m5.h[last] - m5.l[last] <= 0.0) "M5 confirmation candle is invalid" else "M5 retest has not produced a directional rejection close")
        }
        val barsAgo = last - confirm
        val price = m5.c[last]
        var extreme = if (dir > 0) m5.l[last] else m5.h[last]
        for (i in from..last) extreme = if (dir > 0) min(extreme, m5.l[i]) else max(extreme, m5.h[i])
        val structuralStop = (price - (extreme - dir * 0.25 * m5Atr[last])) * dir / price * 100.0
        if (!structuralStop.isFinite() || structuralStop <= 0.0 || structuralStop > 2.0)
            return DeptDecision(null, "M5 structural invalidation distance is not acceptable")
        val tags = listOf(TAG, "h4_trend", "h4_zone", "h1_close_breakout", "m5_retest", "m5_rejection")
        val reasons = listOf(
            "H4 " + (if (dir > 0) "bullish" else "bearish") + " EMA20/EMA50 trend establishes bias",
            "H4 " + (if (dir > 0) "resistance" else "support") + " zone: $zone",
            "H1 candle closed beyond the H4 zone; wick-only breaks are ignored",
            "M5 returned to the broken zone and printed a directional rejection candle",
            "Target is 2R from structural invalidation"
        ) + (if (barsAgo > 0) listOf("Rejection closed $barsAgo M5 candle(s) ago; price still holds beyond the zone and is not extended") else emptyList())
        // Keyed to the confirming candle, so the same rejection cannot be signalled again on the next scan.
        return DeptDecision(DeptSignal(TradingDept.DAY, dir, 80, structuralStop * RR, structuralStop, m5.t[confirm], tags, reasons,
            botId = "day_vector", botName = "Vector"), "forex MTF breakout/retest qualified")
    }
    /** Build complete UTC H4 candles from closed H1 bars, then evaluate with the supplied closed M5 series. */
    fun evaluateFromH1(symbol: String, h1: Series, m5: Series, paused: Set<String> = emptySet()): DeptDecision {
        val fourHours = 4L * 60L * 60L * 1000L
        val groups = h1.t.indices.groupBy { h1.t[it] / fourHours }
            .toSortedMap()
            .values
            .filter { it.size == 4 && h1.t[it.last()] - h1.t[it.first()] == 3L * 60L * 60L * 1000L }
        val h4 = Series(
            LongArray(groups.size) { g -> h1.t[groups[g].first()] },
            DoubleArray(groups.size) { g -> h1.o[groups[g].first()] },
            DoubleArray(groups.size) { g -> groups[g].maxOf { h1.h[it] } },
            DoubleArray(groups.size) { g -> groups[g].minOf { h1.l[it] } },
            DoubleArray(groups.size) { g -> h1.c[groups[g].last()] },
            DoubleArray(groups.size) { g -> groups[g].sumOf { h1.v[it] } }
        )
        return evaluate(symbol, h4, h1, m5, paused)
    }

}
