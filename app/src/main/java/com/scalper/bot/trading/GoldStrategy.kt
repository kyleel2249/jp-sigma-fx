package com.scalper.bot.trading

import com.scalper.bot.strategy.Indicators
import com.scalper.bot.strategy.Series
import kotlin.math.max

/** Gold-specific closed-candle strategy engines for the XAUUSDT Bitget perpetual. */
object GoldStrategy {
    const val SYMBOL = "XAUUSDT"
    const val DAY_STRATEGY_ID = "GOLD:MTF_BREAK_RETEST"
    const val SCALP_STRATEGY_ID = "GOLD:SCALP_EMA_MOMENTUM"
    const val DAY_AGENT_ID = "gold_day"
    const val SCALP_AGENT_ID = "gold_scalper"

    /**
     * Department ownership is strategy-based, never direction-based:
     * the Gold scalper may open LONG or SHORT from its M5/M1 momentum setup;
     * the Gold day trader may open LONG or SHORT from its H4/H1/M5 structure setup.
     */
    fun signalMatchesAssignment(strategyId: String, signal: DeptSignal): Boolean = when (strategyId) {
        DAY_STRATEGY_ID -> signal.dept == TradingDept.DAY && signal.botId == DAY_AGENT_ID
        SCALP_STRATEGY_ID -> signal.dept == TradingDept.SCALPING && signal.botId == SCALP_AGENT_ID
        else -> false
    }

    fun evaluateDay(h4: Series, h1: Series, m5: Series): DeptDecision {
        fun no(note: String) = DeptDecision(null, note)
        if (h4.size < 55 || h1.size < 35 || m5.size < 30) return no("Gold MTF history warming up")
        val i4 = h4.size - 1
        val e20 = Indicators.ema(h4.c, 20)[i4]
        val e50 = Indicators.ema(h4.c, 50)[i4]
        val dir = when { e20 > e50 && h4.c[i4] > e20 -> 1; e20 < e50 && h4.c[i4] < e20 -> -1; else -> return no("Gold H4 trend is neutral") }
        val i1 = h1.size - 1
        if ((Indicators.ema(h1.c, 20)[i1] - Indicators.ema(h1.c, 50)[i1]) * dir <= 0.0) return no("Gold H1 trend does not confirm H4")
        val start = max(0, i1 - 21)
        val level = if (dir > 0) (start until i1).maxOf { h1.h[it] } else (start until i1).minOf { h1.l[it] }
        if (if (dir > 0) h1.c[i1] <= level else h1.c[i1] >= level) return no("Waiting for completed H1 close beyond Gold structure")
        val i = m5.size - 1
        val atr = Indicators.atr(m5.h, m5.l, m5.c, 14)[i]
        if (!(atr > 0.0) || !atr.isFinite()) return no("Gold M5 ATR unavailable")
        val from = max(1, i - 12)
        val touched = (from..i).any { m5.l[it] <= level + atr * 0.35 && m5.h[it] >= level - atr * 0.35 }
        val rejected = if (dir > 0) m5.c[i] > level && m5.c[i] > m5.o[i] else m5.c[i] < level && m5.c[i] < m5.o[i]
        if (!touched || !rejected) return no("Waiting for Gold M5 retest and rejection close")
        val price = m5.c[i]
        val extreme = if (dir > 0) (from..i).minOf { m5.l[it] } else (from..i).maxOf { m5.h[it] }
        val stop = (max(atr * 1.25, kotlin.math.abs(price - extreme)) / price * 100.0).coerceIn(0.05, 2.0)
        val side = if (dir > 0) "LONG" else "SHORT"
        return DeptDecision(DeptSignal(TradingDept.DAY, dir, 82, stop * 2.0, stop, m5.t[i],
            listOf("gold_day", "h4_trend", "h1_close_breakout", "m5_retest", "m5_rejection"),
            listOf("H4 EMA20/EMA50 bias", "H1 close-confirmed structural breakout", "M5 retest and directional rejection", "2R target"),
            botId = DAY_AGENT_ID, botName = "Gold Day Trader", setupId = "XAUUSDT:DAY:$side:${m5.t[i]}"),
            "Gold day MTF breakout/retest qualified")
    }

    fun evaluateScalp(m5: Series, m1: Series): DeptDecision {
        fun no(note: String) = DeptDecision(null, note)
        if (m5.size < 55 || m1.size < 40) return no("Gold scalp history warming up")
        val i5 = m5.size - 1
        val fast = Indicators.ema(m5.c, 20)[i5]
        val slow = Indicators.ema(m5.c, 50)[i5]
        val dir = when { fast > slow && m5.c[i5] > slow -> 1; fast < slow && m5.c[i5] < slow -> -1; else -> return no("Gold M5 trend is neutral") }
        val e9 = Indicators.ema(m1.c, 9)
        val e21 = Indicators.ema(m1.c, 21)
        val i = m1.size - 1
        val atr = Indicators.atr(m1.h, m1.l, m1.c, 14)[i]
        val price = m1.c[i]
        if (!(atr > 0.0) || !atr.isFinite() || !(price > 0.0)) return no("Gold M1 indicators warming up")
        val pullback = (i - 2..i).any { if (dir > 0) m1.l[it] <= e9[it] + atr * 0.45 else m1.h[it] >= e9[it] - atr * 0.45 }
        if (!pullback || (e9[i] - e21[i]) * dir <= 0.0 || (price - e9[i]) * dir <= 0.0 || (price - m1.o[i]) * dir <= 0.0)
            return no("Waiting for Gold M1 EMA9 pullback and momentum close")
        val stop = (atr * 1.5 / price * 100.0).coerceIn(0.05, 2.0)
        val side = if (dir > 0) "LONG" else "SHORT"
        return DeptDecision(DeptSignal(TradingDept.SCALPING, dir, 76, stop * 1.8, stop, m1.t[i],
            listOf("gold_scalp", "m5_ema_trend", "m1_ema_pullback", "m1_momentum_close"),
            listOf("M5 EMA20/EMA50 trend", "M1 EMA9 pullback and momentum close", "1.8R target"),
            botId = SCALP_AGENT_ID, botName = "Gold Scalper", setupId = "XAUUSDT:SCALP:$side:${m1.t[i] / 60000L}"),
            "Gold EMA momentum scalp qualified")
    }
}
