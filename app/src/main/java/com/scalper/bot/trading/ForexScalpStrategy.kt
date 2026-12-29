package com.scalper.bot.trading

import com.scalper.bot.strategy.Indicators
import com.scalper.bot.strategy.Series
import java.util.Locale

/**
 * GBPUSDUSDT scalper: M5 EMA20/EMA50 bias, then an M1 pullback to EMA9 that closes back with the bias. It trades LONG
 * and SHORT independently of the day trader. RSI, fair-value gaps and liquidity sweeps are recorded, never required.
 * Closed candles only. Pure Kotlin.
 */
object ForexScalpStrategy {
    const val STRATEGY_ID = "FOREX:SCALP_EMA_MOMENTUM"
    const val BOT_ID = "scalp_momentum"
    const val BOT_NAME = "Momentum Scalper"
    const val TAG = "forex_scalp"
    const val MIN_M5_BARS = 55
    const val MIN_M1_BARS = 40
    private const val PULLBACK_BARS = 3
    private const val PULLBACK_TOL_ATR = 0.5
    private const val STOP_ATR = 1.5
    private const val RR = 1.8
    /** A target inside the round-trip cost loses money even when it is hit, so the target never goes below this. */
    val MIN_TARGET_PCT: Double = TakeProfitLadder.ROUND_TRIP_PCT * 1.25

    fun evaluate(m5: Series, m1: Series): DeptDecision {
        fun no(note: String) = DeptDecision(null, note)
        if (m5.size < MIN_M5_BARS || m1.size < MIN_M1_BARS)
            return no("insufficient closed candles: M5 ${m5.size}/$MIN_M5_BARS, M1 ${m1.size}/$MIN_M1_BARS")
        val i5 = m5.size - 1
        val fast = Indicators.ema(m5.c, 20)[i5]
        val slow = Indicators.ema(m5.c, 50)[i5]
        val dir = when {
            fast > slow && m5.c[i5] > slow -> 1
            fast < slow && m5.c[i5] < slow -> -1
            else -> return no("M5 trend is neutral")
        }
        val e9 = Indicators.ema(m1.c, 9)
        val e21 = Indicators.ema(m1.c, 21)
        val i = m1.size - 1
        val atr = Indicators.atr(m1.h, m1.l, m1.c, 14)[i]
        val price = m1.c[i]
        if (!(atr > 0.0) || !(price > 0.0)) return no("M1 indicators are warming up")
        val side = if (dir > 0) "bullish" else "bearish"
        val pulledBack = (i - PULLBACK_BARS + 1..i).any {
            if (dir > 0) m1.l[it] <= e9[it] + PULLBACK_TOL_ATR * atr else m1.h[it] >= e9[it] - PULLBACK_TOL_ATR * atr
        }
        if ((e9[i] - e21[i]) * dir <= 0.0) return no("M5 is $side; waiting for M1 EMA9/EMA21 to agree")
        if (!pulledBack) return no("M5 is $side; waiting for an M1 pullback")
        if ((price - e9[i]) * dir <= 0.0 || (price - m1.o[i]) * dir <= 0.0) return no("M5 is $side; waiting for an M1 close with the trend")

        // Optional confirmations: they move the score and are measured, but never block the entry.
        val rsi = Indicators.rsi(m1.c, 14)[i]
        val fvg = (i - 7..i).any { if (dir > 0) m1.l[it] > m1.h[it - 2] else m1.h[it] < m1.l[it - 2] }
        val sweep = (i - PULLBACK_BARS + 1..i).any { k ->
            val before = k - 12 until k
            if (dir > 0) before.minOf { m1.l[it] }.let { m1.l[k] < it && m1.c[k] > it }
            else before.maxOf { m1.h[it] }.let { m1.h[k] > it && m1.c[k] < it }
        }
        val rsiAgrees = !rsi.isNaN() && (rsi - 50.0) * dir > 0.0
        val optional = listOfNotNull("rsi_agrees".takeIf { rsiAgrees }, "fvg".takeIf { fvg }, "liquidity_sweep".takeIf { sweep })
        val slPct = maxOf(STOP_ATR * atr / price * 100.0, MIN_TARGET_PCT / RR)
        val tpPct = maxOf(slPct * RR, MIN_TARGET_PCT)
        val direction = if (dir > 0) "LONG" else "SHORT"
        val note = "scalp $direction qualified"
        return DeptDecision(
            DeptSignal(
                TradingDept.SCALPING, dir, 60 + optional.size * 10, tpPct, slPct, m1.t[i],
                listOf(TAG, "m5_trend", "m1_pullback", "m1_momentum_close") + optional,
                listOf("M5 EMA20/EMA50 trend is $side", "M1 pulled back to EMA9 and closed with the trend",
                    "Optional confirmations: " + (optional.joinToString().ifEmpty { "none" }),
                    String.format(Locale.US, "Target %.3f%% covers the %.3f%% round-trip cost", tpPct, TakeProfitLadder.ROUND_TRIP_PCT)),
                botId = BOT_ID, botName = BOT_NAME,
                // One entry per side per five-minute candle, so a single pullback is not ordered repeatedly.
                setupId = "GBPUSDUSDT:SCALP:$direction:${m1.t[i] / 300_000L}"
            ), note
        )
    }
}
