package com.scalper.bot.trading

import com.scalper.bot.data.Kline
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ForexBacktesterTest {
    @Test fun reportsEachPairAndMarksSmallSamplesInsufficient() {
        val h1 = (0 until 240).map { i ->
            val c = 1.25 + i * 0.00001
            Kline(i * 3_600_000L, c - 0.00001, c + 0.00002, c - 0.00002, c, 100.0)
        }
        val m5 = (0 until 180).map { i ->
            val c = 1.25 + i * 0.000001
            Kline(i * 300_000L, c - 0.000001, c + 0.000002, c - 0.000002, c, 10.0)
        }
        val report = ForexBacktester.run("GBPUSD", h1, m5)
        assertEquals("GBPUSD", report.symbol)
        assertEquals(240, report.h1Bars)
        assertEquals(180, report.m5Bars)
        assertTrue(report.status == "INSUFFICIENT_SAMPLE" || report.status == "NOT_PROMISING")
    }

    @Test fun executionCostsAreExplicit() {
        assertEquals(0.18, ForexBacktester.ROUND_TRIP_COST_PCT, 1e-9)
    }
}
