package com.scalper.bot.trading

import com.scalper.bot.strategy.Series
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A whole H4 -> H1 -> M15 -> M5 setup, mirrored for longs and shorts. */
class ForexMtfEndToEndTest {
    private val hour = 3_600_000L
    private val base = 1.3000

    private class Bar(val t: Long, val o: Double, val h: Double, val l: Double, val c: Double)

    /** [d] = -1 mirrors every price around [base]. */
    private fun series(bars: List<Bar>, d: Int): Series {
        fun m(p: Double) = base + d * (p - base)
        return Series(
            LongArray(bars.size) { bars[it].t },
            DoubleArray(bars.size) { m(bars[it].o) },
            DoubleArray(bars.size) { m(if (d > 0) bars[it].h else bars[it].l) },
            DoubleArray(bars.size) { m(if (d > 0) bars[it].l else bars[it].h) },
            DoubleArray(bars.size) { m(bars[it].c) },
            DoubleArray(bars.size) { 1.0 }
        )
    }

    private fun evaluate(d: Int, lastM15Pullback: Boolean = false): DeptDecision {
        // 60 rising H4 candles; the structural high of the preceding 20 is just under 1.3000.
        val h4 = (0 until 60).map {
            val c = 1.3010 - (59 - it) * 0.0010
            Bar(it * 4 * hour, c - 0.0008, c, c - 0.0012, c)
        }
        val start = 240 * hour
        // H1: quiet below the level, then one decisive close above it.
        val h1 = (0 until 30).map { Bar(start - (30 - it) * hour, 1.2988, 1.2995, 1.2982, 1.2990) } +
            Bar(start, 1.2990, 1.3022, 1.2988, 1.3020)
        // M5: continuation above the level, a retest, then a rejection candle.
        val first = start + hour - 90 * 300_000L
        val m5 = ArrayList<Bar>()
        for (i in 0 until 90) m5 += Bar(first + i * 300_000L, 1.2985, 1.2992, 1.2980, 1.2988)
        fun add(o: Double, h: Double, l: Double, c: Double) { m5 += Bar(first + m5.size * 300_000L, o, h, l, c) }
        for (i in 0 until 12) add(1.3006, 1.3009, 1.3005, 1.3007)
        add(1.3008, 1.3009, 1.3005, 1.3006)
        add(1.3006, 1.3007, 1.3003, 1.3004)
        add(1.3004, 1.3005, 1.3001, 1.3002)
        if (lastM15Pullback) {
            // The rejection closes while the last complete M15 candle is still the falling one.
            add(1.3001, 1.3008, 1.2996, 1.3007)
        } else {
            add(1.3002, 1.3005, 1.3001, 1.3004)
            add(1.3004, 1.3008, 1.3003, 1.3007)
            add(1.3003, 1.3010, 1.2996, 1.3009)
        }
        return ForexMultiTimeframeBreakRetest.evaluate("GBPUSDUSDT", series(h4, d), series(h1, d), series(m5, d))
    }

    @Test fun qualifiedSetupSignalsBothWaysAtTwoR() {
        for (d in listOf(1, -1)) {
            val decision = evaluate(d)
            val signal = decision.signal
            assertNotNull(decision.note, signal)
            assertEquals(d, signal!!.direction)
            assertEquals(2.0, signal.tpPercent / signal.slPercent, 1e-9)
            assertEquals(ForexMultiTimeframeBreakRetest.setupId("GBPUSDUSDT", d, decision.setup!!.zone!!), signal.setupId)
            assertTrue(signal.tags.any { it.startsWith("m15_") })
        }
    }

    @Test fun unresolvedM15PullbackDefers() {
        for (d in listOf(1, -1)) {
            val decision = evaluate(d, lastM15Pullback = true)
            assertNull(decision.note, decision.signal)
            assertTrue(decision.note, decision.note.startsWith("M15 pullback"))
        }
    }
}
