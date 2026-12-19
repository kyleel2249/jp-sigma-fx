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

    @Test fun perpetualHasNoWeekendClosure() {
        assertFalse(LiveAutoPolicy.weekendClosed(at("2026-12-04T23:59:59Z")))
        assertFalse(LiveAutoPolicy.weekendClosed(at("2026-12-05T00:00:00Z")))
        assertFalse(LiveAutoPolicy.weekendClosed(at("2026-12-06T23:59:59Z")))
        assertFalse(LiveAutoPolicy.weekendClosed(at("2026-12-07T00:00:00Z")))
    }

    @Test fun readyDuringASessionReportsNothing() {
        assertEquals(emptyList<String>(), LiveAutoPolicy.blockers(at("2026-12-07T10:00:00Z"), true, true, true))
    }

    @Test fun staleProviderContextIsNotAnExecutionBlocker() {\n        val out = LiveAutoPolicy.blockers(at("2026-12-07T10:00:00Z"), true, true, false)\n        assertEquals(emptyList<String>(), out)\n    }\n\n    @Test fun onlyOperationalRequirementsAreReported() {
        val out = LiveAutoPolicy.blockers(at("2026-12-05T10:00:00Z"), false, false, false)
        assertEquals(3, out.size)
        assertTrue(out.none { it.contains("Twelve Data") || it.contains("weekend") })
    }
}
