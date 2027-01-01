package com.scalper.bot.trading

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class OpenPositionPnlTest {
    @Test fun liveNetFollowsTheCurrentPrice() {
        val cost = 1000.0 * 1.25 * TakeProfitLadder.ROUND_TRIP_PCT / 100.0
        val long = OpenPositionPnl.live("LONG", 1000.0, 1.25, 1.26)!!
        assertEquals(10.0, long.grossUsd, 1e-9)
        assertEquals(10.0 - cost, long.netUsd, 1e-9)
        val short = OpenPositionPnl.live("SHORT", 1000.0, 1.25, 1.26)!!
        assertEquals(-10.0 - cost, short.netUsd, 1e-9)
    }

    @Test fun reportedFeesAndFundingOnlyEverLowerTheNet() {
        val base = OpenPositionPnl.live("LONG", 1000.0, 1.25, 1.26)!!.netUsd
        assertEquals(base, OpenPositionPnl.live("LONG", 1000.0, 1.25, 1.26, paidFeeUsd = 0.1, fundingUsd = 5.0)!!.netUsd, 1e-9)
        val fundingBuffer = 1250.0 * TakeProfitLadder.FUNDING_BUFFER_PCT / 100.0
        assertEquals(base - (2.0 - fundingBuffer), OpenPositionPnl.live("LONG", 1000.0, 1.25, 1.26, fundingUsd = -2.0)!!.netUsd, 1e-9)
    }

    @Test fun deductionsAddUpAndBreakEvenNetsZero() {
        val d = OpenPositionPnl.deductions(1000.0, 1.25)
        assertEquals(d.totalUsd, d.feesUsd + d.slippageUsd + d.fundingUsd, 1e-9)
        for (side in listOf("LONG", "SHORT")) {
            val at = OpenPositionPnl.breakEven(side, 1000.0, 1.25, d.totalUsd)!!
            assertEquals(0.0, OpenPositionPnl.live(side, 1000.0, 1.25, at)!!.netUsd, 1e-9)
        }
    }

    @Test fun noPriceOrSizeGivesNoFigure() {
        assertNull(OpenPositionPnl.live("LONG", 0.0, 1.25, 1.26))
        assertNull(OpenPositionPnl.live("LONG", 1000.0, 1.25, Double.NaN))
    }
}
