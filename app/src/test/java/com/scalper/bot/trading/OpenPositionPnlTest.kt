package com.scalper.bot.trading

import com.scalper.bot.engine.ActiveScalpPosition
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class OpenPositionPnlTest {
    private fun position(side: String) = ManagedPosition(
        ActiveScalpPosition("1", "GBPUSDUSDT", "Bitget", side, "bot", 10.0, 1.25, 1.25, 1.20, 1.30, 0.0),
        0.45, 0.20, null, 20
    )

    @Test fun demoNetEqualsWhatClosingAtThatPriceWouldBook() {
        val m = position("LONG")
        val open = OpenPositionPnl.demo(m, 1.2625)!!   // +1% on 200 USDT notional
        val closed = DemoTradeAccounting.close(2.0, 0.0, 10.0, 20, 10.0, false)
        assertEquals(2.0, open.grossUsd, 1e-9)
        assertEquals(closed.totalNetUsd, open.netUsd, 1e-9)
        assertEquals(open.grossUsd - open.costsUsd, open.netUsd, 1e-9)
    }

    @Test fun demoShortGainsWhenThePriceFalls() {
        assertNotNull(OpenPositionPnl.demo(position("SHORT"), 1.2375))
        assertEquals(2.0, OpenPositionPnl.demo(position("SHORT"), 1.2375)!!.grossUsd, 1e-9)
    }

    @Test fun manualCloseBooksTheSameNetThatTheCardShows() {
        val m = position("SHORT")
        val booked = DemoTradeAccounting.close(OpenPositionPnl.demoRemainingGross(m, 1.2375), 0.0, 10.0, 20, 10.0, false)
        assertEquals(OpenPositionPnl.demo(m, 1.2375)!!.netUsd, booked.totalNetUsd, 1e-9)
    }

    @Test fun liveNetFollowsTheCurrentPrice() {
        val cost = 1000.0 * 1.25 * TakeProfitLadder.ROUND_TRIP_PCT / 100.0
        val long = OpenPositionPnl.live("LONG", 1000.0, 1.25, 1.26)!!
        assertEquals(10.0, long.grossUsd, 1e-9)
        assertEquals(10.0 - cost, long.netUsd, 1e-9)
        val short = OpenPositionPnl.live("SHORT", 1000.0, 1.25, 1.26)!!
        assertEquals(-10.0 - cost, short.netUsd, 1e-9)
    }

    @Test fun noPriceOrSizeGivesNoFigure() {
        assertNull(OpenPositionPnl.live("LONG", 0.0, 1.25, 1.26))
        assertNull(OpenPositionPnl.live("LONG", 1000.0, 1.25, Double.NaN))
    }
}
