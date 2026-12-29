package com.scalper.bot.trading

import com.scalper.bot.strategy.Indicators
import com.scalper.bot.strategy.Series

/**
 * M15 breakout-quality assessment for the GBPUSD Multi-Timeframe Strategy. Only a structural reversal rejects a setup the
 * H4/H1/M5 rules have already qualified; anything else just changes its confidence score. It can never create a signal, flip its
 * direction or send an order. Candles are built from the same closed M5 series the entry uses, so both share
 * one set of timestamps. Pure Kotlin.
 */
object ForexM15Quality {
    enum class State { ALIGNED, WEAKENING, PULLBACK, REVERSAL, INSUFFICIENT }

    data class Assessment(val state: State, val score: Int, val note: String) {
        /** True when the setup may be entered now. */
        val allows: Boolean get() = state != State.REVERSAL
    }

    const val MIN_BARS = 20
    private const val M5_MS = 300_000L
    private const val M15_MS = 900_000L
    private const val ATR_PERIOD = 14
    private const val EMA_PERIOD = 20
    /** A close this far back through the H4 zone is a lost level, the same tolerance the M5 retest uses. */
    private const val ZONE_TOL_ATR = 0.35
    private const val SWING_BARS = 12
    /** The newest bars are the retest itself and are left out of the swing that defines a structural break. */
    private const val RECENT_BARS = 4

    /** Complete M15 candles only: all three M5 bars present. A forming or gapped candle is dropped. */
    fun fromM5(m5: Series): Series {
        val groups = (0 until m5.size).groupBy { m5.t[it] / M15_MS }.toSortedMap().values
            .filter { it.size == 3 && m5.t[it.last()] - m5.t[it.first()] == 2 * M5_MS }
        return Series(
            LongArray(groups.size) { m5.t[groups[it].first()] },
            DoubleArray(groups.size) { m5.o[groups[it].first()] },
            DoubleArray(groups.size) { g -> groups[g].maxOf { m5.h[it] } },
            DoubleArray(groups.size) { g -> groups[g].minOf { m5.l[it] } },
            DoubleArray(groups.size) { m5.c[groups[it].last()] },
            DoubleArray(groups.size) { g -> groups[g].sumOf { m5.v[it] } }
        )
    }

    fun assess(m15: Series, direction: Int, zone: Double): Assessment {
        fun insufficient(why: String) = Assessment(State.INSUFFICIENT, 50, "M15 evidence is insufficient: $why")
        if (m15.size < MIN_BARS) return insufficient("${m15.size}/$MIN_BARS complete candles")
        val last = m15.size - 1
        val atr = Indicators.atr(m15.h, m15.l, m15.c, ATR_PERIOD)[last]
        val ema = Indicators.ema(m15.c, EMA_PERIOD)[last]
        if (atr.isNaN() || atr <= 0.0 || ema.isNaN()) return insufficient("ATR or EMA unavailable")
        val close = m15.c[last]
        val swing = (last - RECENT_BARS - SWING_BARS + 1..last - RECENT_BARS)
        val swingLevel = if (direction > 0) swing.minOf { m15.l[it] } else swing.maxOf { m15.h[it] }
        if ((close - zone) * direction < -ZONE_TOL_ATR * atr)
            return Assessment(State.REVERSAL, 0, "M15 closed back through the H4 level: structural reversal")
        if ((close - swingLevel) * direction < 0.0)
            return Assessment(State.REVERSAL, 0, "M15 broke its prior swing against the trade: structural reversal")
        val counter = (close - m15.o[last]) * direction < 0.0
        val extending = (close - if (direction > 0) m15.l[last - 1] else m15.h[last - 1]) * direction < 0.0
        if (counter && extending)
            return Assessment(State.PULLBACK, 55, "M15 pullback still extending: confidence reduced")
        val weak = listOfNotNull(
            "last candle against the trade".takeIf { counter },
            "no net progress over 3 candles".takeIf { (close - m15.c[last - 3]) * direction <= 0.0 },
            "close on the wrong side of EMA20".takeIf { (close - ema) * direction < 0.0 }
        )
        return if (weak.isEmpty()) Assessment(State.ALIGNED, 80, "M15 momentum and structure agree")
        else Assessment(State.WEAKENING, 65, "M15 momentum weakening (${weak.joinToString(", ")}): confidence reduced")
    }
}
