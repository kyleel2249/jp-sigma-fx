package com.scalper.bot.trading

import com.scalper.bot.strategy.Series
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test

class GoldStrategyTest {
    private fun trend(n: Int, start: Double, step: Double, barMs: Long): Series {
        val t = LongArray(n) { it * barMs }
        val o = DoubleArray(n)
        val h = DoubleArray(n)
        val l = DoubleArray(n)
        val c = DoubleArray(n)
        val v = DoubleArray(n) { 1000.0 }
        for (i in 0 until n) {
            c[i] = start + i * step
            o[i] = c[i] - step * 0.2
            h[i] = maxOf(o[i], c[i]) + 0.2
            l[i] = minOf(o[i], c[i]) - 0.2
        }
        return Series(t, o, h, l, c, v)
    }

    private fun daySeries(direction: Int): Triple<Series, Series, Series> {
        val h4 = trend(60, 180.0, direction * 1.0, 14_400_000L)
        val baseH1 = trend(45, 100.0, direction * 0.1, 3_600_000L)
        val h1c = baseH1.c.copyOf()
        h1c[h1c.lastIndex] += direction * 1.0
        val h1 = Series(baseH1.t, baseH1.o, baseH1.h, baseH1.l, h1c, baseH1.v)
        val last = h1.size - 1
        val level = if (direction > 0) (last - 21 until last).maxOf { h1.h[it] }
            else (last - 21 until last).minOf { h1.l[it] }
        val m5 = trend(35, level, 0.0, 300_000L)
        val o = m5.o.copyOf()
        val h = m5.h.copyOf()
        val l = m5.l.copyOf()
        val c = m5.c.copyOf()
        val i = c.lastIndex
        if (direction > 0) {
            o[i] = level - 0.05; l[i] = level - 0.2; c[i] = level + 0.2; h[i] = level + 0.3
        } else {
            o[i] = level + 0.05; h[i] = level + 0.2; c[i] = level - 0.2; l[i] = level - 0.3
        }
        return Triple(h4, h1, Series(m5.t, o, h, l, c, m5.v))
    }

    @Test fun goldDayEngineConfirmsLongAndShortClosedCandleBreakouts() {
        for (direction in listOf(1, -1)) {
            val (h4, h1, m5) = daySeries(direction)
            val signal = GoldStrategy.evaluateDay(h4, h1, m5).signal
            assertNotNull("direction=$direction", signal)
            assertEquals(if (direction > 0) "LONG" else "SHORT", signal!!.side)
            assertEquals(GoldStrategy.DAY_AGENT_ID, signal.botId)
            assertEquals(true, signal.setupId.startsWith("XAUUSDT:DAY"))
        }
    }

    @Test fun goldScalperConfirmsLongAndShortM1MomentumAfterM5Trend() {
        for (direction in listOf(1, -1)) {
            val m5 = trend(60, 200.0, direction * 0.1, 300_000L)
            val base = trend(50, 200.0, direction * 0.2, 60_000L)
            val high = base.h.copyOf()
            val low = base.l.copyOf()
            for (i in base.size - 3 until base.size) {
                if (direction > 0) low[i] = base.c[i] - 1.5 else high[i] = base.c[i] + 1.5
            }
            val m1 = Series(base.t, base.o, high, low, base.c, base.v)
            val signal = GoldStrategy.evaluateScalp(m5, m1).signal
            assertNotNull("direction=$direction", signal)
            assertEquals(if (direction > 0) "LONG" else "SHORT", signal!!.side)
            assertEquals(GoldStrategy.SCALP_AGENT_ID, signal.botId)
            assertEquals(true, signal.setupId.startsWith("XAUUSDT:SCALP"))
        }
    }
    @Test fun bullishScalperAndBearishDaySignalsKeepTheirOwnAgentOwnership() {
        val (h4, h1, m5) = daySeries(-1)
        val bearishDay = GoldStrategy.evaluateDay(h4, h1, m5).signal!!
        assertEquals("SHORT", bearishDay.side)
        assertEquals(true, GoldStrategy.signalMatchesAssignment(GoldStrategy.DAY_STRATEGY_ID, bearishDay))
        assertEquals(false, GoldStrategy.signalMatchesAssignment(GoldStrategy.SCALP_STRATEGY_ID, bearishDay))

        val scalpM5 = trend(60, 200.0, 0.1, 300_000L)
        val base = trend(50, 200.0, 0.2, 60_000L)
        val lows = base.l.copyOf()
        for (i in base.size - 3 until base.size) lows[i] = base.c[i] - 1.5
        val bullishScalp = GoldStrategy.evaluateScalp(
            scalpM5, Series(base.t, base.o, base.h, lows, base.c, base.v)
        ).signal!!
        assertEquals("LONG", bullishScalp.side)
        assertEquals(true, GoldStrategy.signalMatchesAssignment(GoldStrategy.SCALP_STRATEGY_ID, bullishScalp))
        assertEquals(false, GoldStrategy.signalMatchesAssignment(GoldStrategy.DAY_STRATEGY_ID, bullishScalp))
    }

}
