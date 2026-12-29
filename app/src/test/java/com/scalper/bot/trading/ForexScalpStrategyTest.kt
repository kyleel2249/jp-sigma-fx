package com.scalper.bot.trading

import com.scalper.bot.strategy.Series
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ForexScalpStrategyTest {
    /** A steady trend in [dir] whose last candle pulls back to the fast EMA and closes with the trend. */
    private fun series(dir: Int, count: Int, intervalMs: Long): Series {
        val c = DoubleArray(count) { 1.30 + dir * it * 0.0001 }
        val o = DoubleArray(count) { c[it] - dir * 0.00008 }
        val h = DoubleArray(count) { maxOf(o[it], c[it]) + 0.00002 }
        val l = DoubleArray(count) { minOf(o[it], c[it]) - 0.00002 }
        if (dir > 0) l[count - 1] = c[count - 1] - 0.0006 else h[count - 1] = c[count - 1] + 0.0006
        return Series(LongArray(count) { it * intervalMs }, o, h, l, c, DoubleArray(count) { 1.0 })
    }

    @Test fun tradesBothDirectionsWithATargetAboveCosts() {
        for (dir in listOf(1, -1)) {
            val decision = ForexScalpStrategy.evaluate(series(dir, 80, 300_000L), series(dir, 80, 60_000L))
            val signal = decision.signal
            assertNotNull(decision.note, signal)
            assertEquals(dir, signal!!.direction)
            assertEquals(TradingDept.SCALPING, signal.dept)
            assertTrue(signal.tpPercent > TakeProfitLadder.ROUND_TRIP_PCT)
            // No fair-value gap or liquidity sweep exists in this series, and the entry still qualifies.
            assertTrue("fvg" !in signal.tags && "liquidity_sweep" !in signal.tags)
        }
    }

    @Test fun shortHistoryGivesNoSignal() {
        assertNull(ForexScalpStrategy.evaluate(series(1, 10, 300_000L), series(1, 10, 60_000L)).signal)
    }

    @Test fun confirmationImpactComparesWithAndWithout() {
        val rows = ConfirmationImpact.rows(listOf(listOf("fvg") to 0.4, emptyList<String>() to -0.2))
        assertEquals(1, rows.size)
        assertEquals(0.4, rows[0].withAvgPct, 1e-9)
        assertEquals(-0.2, rows[0].withoutAvgPct, 1e-9)
        assertTrue(!rows[0].enough)
    }
}
