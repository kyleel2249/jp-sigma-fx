package com.scalper.bot.trading

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UsdBrlRetestTest {
    private val day = 86_400_000L
    /** 2026-12-07 is a Monday. */
    private val monday = java.time.LocalDate.of(2026, 12, 7).atStartOfDay(java.time.ZoneOffset.UTC).toInstant().toEpochMilli()

    private fun trade(i: Int, gross: Double) =
        ForexBacktestTrade("USDBRL", "LONG", monday + i * day, monday + i * day + 3_600_000L, 5.0, 5.0, gross, gross - 0.40, if (gross > 0) "WIN" else "LOSS")

    private fun report(trades: List<ForexBacktestTrade>, status: String = "OK", m5: Int = 6000) =
        ForexBacktestReport("USDBRL", 1500, m5, trades, 0, 0, 0.0, 0.0, 0.0, 0.0, 0.0, monday, monday + 60 * day, status, roundTripCostPct = 0.40)

    @Test fun recognisesBothMarketsOfTheSamePair() {
        assertTrue(UsdBrlRetest.isUsdBrl("USDBRL"))
        assertTrue(UsdBrlRetest.isUsdBrl("usdbrl.s"))
        assertTrue(UsdBrlRetest.isUsdBrl("USDBRLUSDT"))
        assertFalse(UsdBrlRetest.isUsdBrl("USDJPY"))
    }

    @Test fun entryWindowIsWeekdaysBetweenOpenAndClose() {
        val at = { h: Int, m: Int, d: Int -> monday + d * day + (h * 60L + m) * 60_000L }
        assertFalse(UsdBrlRetest.windowOpen(at(13, 30, 0)))
        assertTrue(UsdBrlRetest.windowOpen(at(13, 31, 0)))
        assertTrue(UsdBrlRetest.windowOpen(at(20, 58, 4)))
        assertFalse(UsdBrlRetest.windowOpen(at(20, 59, 4)))
        assertFalse(UsdBrlRetest.windowOpen(at(15, 0, 5))) // Saturday
        assertFalse(UsdBrlRetest.windowOpen(at(15, 0, 6))) // Sunday
    }

    @Test fun costLadderUsesGrossResultsAndBreakEvenIsTheGrossAverage() {
        val trades = listOf(trade(0, 1.0), trade(1, -0.5), trade(2, 0.9), trade(3, -0.5))
        val e = UsdBrlRetest.assess(report(trades), "test")
        assertEquals(0.225, e.breakEvenCostPct, 1e-9)
        val at18 = e.costLadder.first { it.costPct == 0.18 }
        assertEquals(0.225 - 0.18, at18.expectancyPct, 1e-9)
        val at40 = e.costLadder.first { it.costPct == 0.40 }
        assertTrue(at40.expectancyPct < 0.0)
    }

    @Test fun emptyHistoryIsDataUnavailableNotAPass() {
        val e = UsdBrlRetest.assess(report(emptyList(), status = "DATA_UNAVAILABLE", m5 = 0), "none")
        assertEquals("DATA_UNAVAILABLE", e.verdict)
        assertTrue(UsdBrlRetest.lines(e).any { it.contains("DATA_UNAVAILABLE") })
    }

    @Test fun smallSamplesAreInsufficientEvenWhenProfitable() {
        val e = UsdBrlRetest.assess(report((0 until 10).map { trade(it, 2.0) }), "test")
        assertEquals("INSUFFICIENT_SAMPLE", e.verdict)
    }

    @Test fun aLargeProfitableConsistentSampleStillOnlyNeedsAForwardTest() {
        val trades = (0 until 60).map { trade(it, if (it % 3 == 0) -0.6 else 1.4) }
        val e = UsdBrlRetest.assess(report(trades), "test")
        assertEquals("PASSES_RETEST_REQUIRES_FORWARD_TEST", e.verdict)
        assertEquals(UsdBrlRetest.FOLDS, e.positiveFolds)
        assertTrue(UsdBrlRetest.lines(e).last().contains("forward sample is still required"))
    }

    @Test fun goodGrossResultsThatCostsEraseFailTheRetest() {
        val trades = (0 until 60).map { trade(it, if (it % 2 == 0) -0.3 else 0.62) }
        val e = UsdBrlRetest.assess(report(trades), "test")
        assertEquals("FAILS_RETEST", e.verdict)
        assertTrue(e.reasons.any { it.contains("modeled round-trip costs") })
    }

    @Test fun oneLuckyStretchIsCaughtByTheTimeSlices() {
        val trades = (0 until 60).map { trade(it, if (it < 15) 3.0 else -0.7) }
        val e = UsdBrlRetest.assess(report(trades), "test")
        assertEquals("FAILS_RETEST", e.verdict)
        assertTrue(e.positiveFolds < 2)
    }

    @Test fun foldsCoverEveryTradeExactlyOnce() {
        val trades = (0 until 37).map { trade(it, 1.0) }
        assertEquals(37, UsdBrlRetest.folds(trades, 0.4).sumOf { it.trades })
    }

    @Test fun entryGateBlocksReplayEntriesOutsideTheWindow() {
        val bars = (0 until 180).map { i -> com.scalper.bot.data.Kline(monday + i * 300_000L, 5.0, 5.0002, 4.9998, 5.0, 100.0) }
        val report = ForexBacktester.runRegimeAware("USDBRL", bars, entryAllowed = { false })
        assertTrue(report.trades.isEmpty())
    }
}
