package com.scalper.bot

import com.scalper.bot.data.TradingModeStore
import com.scalper.bot.trading.LiveAutoPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class LiveAutoPolicyTest {
    private fun at(iso: String) = Instant.parse(iso).toEpochMilli()

    @Test fun selectingLiveWhileAutoRunsStopsIt() {
        assertTrue(LiveAutoPolicy.stopsOnSwitch(true, TradingModeStore.LIVE))
        assertFalse(LiveAutoPolicy.stopsOnSwitch(true, TradingModeStore.DEMO))
        assertFalse(LiveAutoPolicy.stopsOnSwitch(false, TradingModeStore.LIVE))
    }

    @Test fun weekendWindowIsSaturdayAndSundayUtc() {
        assertFalse(LiveAutoPolicy.weekendClosed(at("2026-12-04T23:59:59Z")))
        assertTrue(LiveAutoPolicy.weekendClosed(at("2026-12-05T00:00:00Z")))
        assertTrue(LiveAutoPolicy.weekendClosed(at("2026-12-06T23:59:59Z")))
        assertFalse(LiveAutoPolicy.weekendClosed(at("2026-12-07T00:00:00Z")))
    }

    @Test fun readyDuringASessionReportsNothing() {
        assertEquals(emptyList<String>(), LiveAutoPolicy.blockers(at("2026-12-07T10:00:00Z"), true, true, true))
    }

    @Test fun everyMissingRequirementIsNamed() {
        val out = LiveAutoPolicy.blockers(at("2026-12-05T10:00:00Z"), false, false, false)
        assertEquals(4, out.size)
        assertEquals(LiveAutoPolicy.WEEKEND_REASON, out[0])
    }
}
