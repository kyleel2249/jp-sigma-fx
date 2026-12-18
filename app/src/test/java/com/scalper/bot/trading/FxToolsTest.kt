package com.scalper.bot.trading

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class FxToolsTest {
    private fun at(utc: String) = Instant.parse(utc).toEpochMilli()

    @Test fun marketWeekFollowsNewYorkTime() {
        // December: New York is UTC-5, so 17:00 there is 22:00 UTC.
        assertTrue(FxMarketHours.isOpen(at("2026-12-11T21:59:00Z")))
        assertFalse(FxMarketHours.isOpen(at("2026-12-11T22:00:00Z")))
        assertFalse(FxMarketHours.isOpen(at("2026-12-12T12:00:00Z")))
        assertFalse(FxMarketHours.isOpen(at("2026-12-13T21:00:00Z")))
        assertTrue(FxMarketHours.isOpen(at("2026-12-13T22:00:00Z")))
        // July: UTC-4.
        assertFalse(FxMarketHours.isOpen(at("2026-07-10T21:00:00Z")))
    }

    @Test fun christmasAndNewYearAreClosedLikeAWeekend() {
        // 2026-12-24 is a Thursday: open until 17:00 New York (22:00 UTC), then closed through the Christmas weekend.
        assertTrue(FxMarketHours.isOpen(at("2026-12-24T21:30:00Z")))
        assertTrue(FxMarketHours.isHoliday(at("2026-12-24T22:30:00Z")))
        assertFalse(FxMarketHours.isOpen(at("2026-12-25T12:00:00Z")))
        assertFalse(FxMarketHours.isOpen(at("2026-12-31T23:00:00Z")))
        assertFalse(FxMarketHours.isHoliday(at("2026-12-23T12:00:00Z")))
        assertTrue(FxMarketHours.refusal(at("2027-01-01T12:00:00Z"))!!.contains("Christmas or New Year"))
        // 2027-01-04 is a Monday after the New Year closure and weekend.
        assertTrue(FxMarketHours.isOpen(at("2027-01-04T12:00:00Z")))
    }

    @Test fun entriesWaitOverTheRolloverAndWeekend() {
        assertNotNull(FxMarketHours.refusal(at("2026-12-09T22:05:00Z")))
        assertNull(FxMarketHours.refusal(at("2026-12-09T14:00:00Z")))
        assertNotNull(ForexAutoTradePolicy.refusal("GBPUSDUSDT", "FOREX:MTF_BREAK_RETEST", "LONDON", at("2026-12-12T10:00:00Z")))
        assertNull(ForexAutoTradePolicy.refusal("GBPUSDUSDT", "FOREX:MTF_BREAK_RETEST", "LONDON", at("2026-12-09T10:00:00Z")))
        // Any other instrument is refused at the entry boundary, even in an open window.
        assertNotNull(ForexAutoTradePolicy.refusal("EURUSDUSDT", "FOREX:MTF_BREAK_RETEST", "LONDON", at("2026-12-09T10:00:00Z")))
    }

    @Test fun sizerRisksExactlyTheChosenAmountAtTheStop() {
        val s = FxPositionSizer.size("EURUSDUSDT", 1.10, 1000.0, 1.0, 20.0, 10)!!
        assertEquals(10.0, s.riskUsd, 1e-9)
        assertEquals(5500.0, s.notionalUsd, 1e-6)
        assertEquals(550.0, s.marginUsd, 1e-6)
        assertEquals(10.0, s.notionalUsd * (20.0 * s.pipSize) / 1.10, 1e-9)
        assertEquals(0.05, s.lots!!, 1e-9)
        assertEquals(0.01, FxPositionSizer.pipSize("USDJPYUSDT"), 0.0)
        assertNull(FxPositionSizer.size("EURGBP", 0.85, 1000.0, 1.0, 20.0, 10)!!.lots)
        assertNull(FxPositionSizer.size("BTCUSDT", 100.0, 1000.0, 1.0, 20.0, 10))
        assertNull(FxPositionSizer.size("EURUSDUSDT", 1.1, 1000.0, 0.0, 20.0, 10))
    }
}
