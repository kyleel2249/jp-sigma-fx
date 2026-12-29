package com.scalper.bot.trading

import com.scalper.bot.data.Kline
import com.scalper.bot.lab.TestKind
import com.scalper.bot.lab.TestRuns
import com.scalper.bot.lab.TestStats
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Backtest and Forward test buttons, replayed over one real H4 -> H1 -> M5 long setup. */
class TestRunsTest {
    private val hour = 3_600_000L
    private val five = 300_000L
    /** Tuesday 2026-12-08 08:00 UTC: the breakout hour, with the London session open. */
    private val start = 1_796_716_800_000L

    private fun bar(t: Long, o: Double, h: Double, l: Double, c: Double) = Kline(t, o, h, l, c, 1.0)

    private val h1: List<Kline> = buildList {
        val t0 = start - 240 * hour
        for (k in 0 until 60) {
            val c = 1.3010 - (59 - k) * 0.0010
            for (q in 0 until 4) {
                val t = t0 + (k * 4 + q) * hour
                if (k == 59) add(bar(t, 1.2988, 1.2995, 1.2982, 1.2990))
                else {
                    val o = c - 0.0008 + q * 0.0002
                    add(bar(t, o, o + 0.0002, o - 0.0011, o + 0.0002))
                }
            }
        }
        add(bar(start, 1.2990, 1.3022, 1.2988, 1.3020))
        for (i in 1..12) add(bar(start + i * hour, 1.3010, 1.3014, 1.3006, 1.3010))
    }

    /** The setup, then [after] appended candle by candle. */
    private fun m5(after: List<DoubleArray>): List<Kline> {
        val out = ArrayList<Kline>()
        val first = start + hour - 90 * five
        fun add(o: Double, h: Double, l: Double, c: Double) { out += bar(first + out.size * five, o, h, l, c) }
        // Enough quiet history before the setup for the replay's warm-up.
        for (i in -300 until 0) out += bar(first + i * five, 1.2985, 1.2992, 1.2980, 1.2988)
        val lead = ArrayList(out)
        out.clear()
        for (i in 0 until 90) add(1.2985, 1.2992, 1.2980, 1.2988)
        for (i in 0 until 12) add(1.3006, 1.3009, 1.3005, 1.3007)
        add(1.3008, 1.3009, 1.3005, 1.3006)
        add(1.3006, 1.3007, 1.3003, 1.3004)
        add(1.3004, 1.3005, 1.3001, 1.3002)
        add(1.3002, 1.3005, 1.3001, 1.3004)
        add(1.3004, 1.3008, 1.3003, 1.3007)
        add(1.3003, 1.3010, 1.2996, 1.3009)
        after.forEach { add(it[0], it[1], it[2], it[3]) }
        return lead + out
    }

    private val flat = doubleArrayOf(1.3009, 1.3010, 1.3007, 1.3009)
    private val rally = doubleArrayOf(1.3009, 1.3100, 1.3007, 1.3090)
    private val crash = doubleArrayOf(1.3009, 1.3010, 1.2900, 1.2910)

    private fun run(after: List<DoubleArray>, stop: Boolean = true) =
        ForexBacktester.run(
            "GBPUSDUSDT", h1, m5(after), sessionsOnly = true, entryAllowed = { it >= start }, stopEnabled = stop
        )

    @Test fun aWinningTradeIsCountedOnceAfterCosts() {
        val report = run(listOf(flat, rally, flat, flat))
        assertEquals(report.status, 1, report.trades.size)
        val t = report.trades.single()
        assertEquals("WIN", t.result)
        assertEquals(t.grossPct - ForexBacktester.ROUND_TRIP_COST_PCT, t.netPct, 1e-9)
        assertNull(report.open)
    }

    @Test fun anUnfinishedTradeIsShownButNotCounted() {
        val report = run(listOf(flat, flat))
        assertTrue(report.trades.isEmpty())
        assertNotNull(report.open)
    }

    @Test fun aLossClosesAtTheStopButStaysOpenWithoutOne() {
        val withStop = run(listOf(flat, crash, flat))
        assertEquals("LOSS", withStop.trades.single().result)
        val noStop = run(listOf(flat, crash, flat), stop = false)
        assertTrue(noStop.trades.isEmpty())
        val open = noStop.open!!
        assertNull(open.stop)
        assertTrue(open.adversePct > withStop.trades.single().adversePct)
    }

    @Test fun aForwardTestTakesNoEntryFromBeforeItStarted() {
        val bars = m5(listOf(flat, rally, flat, flat))
        val before = TestRuns.replay(TestKind.BACKTEST, h1, bars, start, bars.last().t)!!
        assertEquals(1, before.trades.size)
        // Started once the setup's three-candle confirmation allowance has passed, as Live would no longer take it.
        val startedAt = before.trades.single().entryAt + 3 * five
        val after = TestRuns.replay(TestKind.FORWARD, h1, bars, startedAt, bars.last().t)!!
        assertEquals(startedAt, after.fromMs)
        assertTrue(after.trades.isEmpty())
        assertNull(after.open)
    }

    @Test fun tooLittleHistoryGivesNoResult() {
        assertNull(TestRuns.replay(TestKind.BACKTEST, h1.take(100), m5(emptyList()), 0L, start))
    }

    @Test fun totalsAndMergingOfSavedTrades() {
        fun t(at: Long, net: Double) = ForexBacktestTrade("GBPUSDUSDT", "LONG", at, at + 1, 1.0, 1.0, net, net, "", 0.5)
        val stats = TestStats.of(listOf(t(1, 1.0), t(2, -0.5), t(3, -0.25)))
        assertEquals(3, stats.trades)
        assertEquals(1, stats.wins)
        assertEquals(0.25, stats.netPct, 1e-9)
        assertEquals(0.75, stats.maxDrawdownPct, 1e-9)
        assertEquals(1.0 / 0.75, stats.profitFactor!!, 1e-9)
        assertNull(TestStats.of(listOf(t(1, 1.0))).profitFactor)
        val merged = TestRuns.merge(listOf(t(1, 1.0), t(10, 2.0)), listOf(t(11, 3.0)), replayedFromMs = 5)
        assertEquals(listOf(1L, 11L), merged.map { it.entryAt })
    }

    @Test fun downloadsCoverTheWholePeriod() {
        val now = 100 * TestRuns.DAY_MS
        val from = now - 30 * TestRuns.DAY_MS
        assertTrue(TestRuns.m5Target(from, now) >= 30 * 288 + ForexBacktester.M5_WINDOW)
        assertTrue(TestRuns.h1Target(from, now) >= 30 * 24 + ForexBacktester.H1_WINDOW)
    }
}
