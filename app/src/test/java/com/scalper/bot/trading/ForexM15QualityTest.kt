package com.scalper.bot.trading

import com.scalper.bot.strategy.Series
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ForexM15QualityTest {
    private val zone = 1.3000

    /** A steady move in [dir] that stays beyond the zone, with [tail] candles (open to close) appended. */
    private fun m15(dir: Int, vararg tail: Pair<Double, Double>): Series {
        val rows = (0 until 30).map { (zone + dir * it * 0.0002) to (zone + dir * (it + 1) * 0.0002) } +
            tail.map { (zone + dir * it.first) to (zone + dir * it.second) }
        return Series(
            LongArray(rows.size) { it * 900_000L },
            DoubleArray(rows.size) { rows[it].first },
            DoubleArray(rows.size) { maxOf(rows[it].first, rows[it].second) + 0.0001 },
            DoubleArray(rows.size) { minOf(rows[it].first, rows[it].second) - 0.0001 },
            DoubleArray(rows.size) { rows[it].second },
            DoubleArray(rows.size) { 1.0 }
        )
    }

    private fun state(dir: Int, vararg tail: Pair<Double, Double>) = ForexM15Quality.assess(m15(dir, *tail), dir, zone).state

    @Test fun bothDirectionsAreRead() {
        for (dir in listOf(1, -1)) {
            assertEquals(ForexM15Quality.State.ALIGNED, state(dir))
            assertEquals(ForexM15Quality.State.PULLBACK, state(dir, 0.0060 to 0.0052))
            assertEquals(ForexM15Quality.State.WEAKENING, state(dir, 0.0060 to 0.0059))
            assertEquals(ForexM15Quality.State.REVERSAL, state(dir, 0.0060 to -0.0020))
        }
    }

    @Test fun weakeningStillAllowsWithLowerConfidence() {
        val strong = ForexM15Quality.assess(m15(1), 1, zone)
        val weak = ForexM15Quality.assess(m15(1, 0.0060 to 0.0059), 1, zone)
        assertTrue(weak.allows)
        assertTrue(weak.score < strong.score)
    }

    @Test fun shortHistoryIsInsufficientNotAFailure() {
        val short = ForexM15Quality.assess(m15(1).slice(0, 10), 1, zone)
        assertEquals(ForexM15Quality.State.INSUFFICIENT, short.state)
        assertTrue(short.allows)
    }

    @Test fun onlyAReversalRefuses() {
        assertTrue(ForexM15Quality.assess(m15(1, 0.0060 to 0.0052), 1, zone).allows)
        assertFalse(ForexM15Quality.assess(m15(1, 0.0060 to -0.0020), 1, zone).allows)
    }

    @Test fun incompleteM15CandlesAreDropped() {
        val t = longArrayOf(0, 300_000, 600_000, 900_000, 1_200_000)
        val v = DoubleArray(5) { 1.0 + it }
        val out = ForexM15Quality.fromM5(Series(t, v, v, v, v, v))
        assertEquals(1, out.size)
        assertEquals(3.0, out.c[0], 0.0)
    }

    @Test fun oneOrderPerSetup() {
        val used = HashMap<String, Long>()
        val id = ForexMultiTimeframeBreakRetest.setupId("GBPUSDUSDT", 1, zone)
        SetupLedger.claim(used, id, 0L)
        assertTrue(SetupLedger.taken(used, id, 1_000L))
        SetupLedger.settle(used, id, false, "Order outcome unknown: timeout")
        assertTrue(SetupLedger.taken(used, id, 1_000L))
        SetupLedger.settle(used, id, false, "spread too wide")
        assertFalse(SetupLedger.taken(used, id, 1_000L))
        SetupLedger.claim(used, id, 0L)
        assertFalse(SetupLedger.taken(used, id, SetupLedger.HOLD_MS))
    }
}
