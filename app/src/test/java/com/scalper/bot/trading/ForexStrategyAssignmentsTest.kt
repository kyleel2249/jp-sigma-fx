package com.scalper.bot.trading

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ForexStrategyAssignmentsTest {
    @Test fun assignsExistingDayBots() {
        assertEquals(setOf("day_atlas", "day_vega", "day_vector", "day_lyra", "day_sage"), ForexStrategyAssignments.assignedBotIds())
        assertEquals("execution_agent", ForexStrategyAssignments.EXECUTION_OWNER)
    }

    @Test fun whitelistIsForexScoped() {
        assertTrue(ForexStrategyAssignments.supports("GBPUSD"))
        assertTrue(ForexStrategyAssignments.supports("GBPUSDT"))\n        assertTrue(ForexStrategyAssignments.supports("EURUSDT"))\n        assertTrue(ForexStrategyAssignments.supports("AUDUSDT"))\n        assertTrue(ForexStrategyAssignments.supports("JPYUSDT"))\n        assertFalse(ForexStrategyAssignments.supports("BTCUSDT"))
        assertTrue(ForexStrategyAssignments.supports("EURUSD"))
        assertFalse(ForexStrategyAssignments.supports("XAUTUSDT"))
        assertFalse(ForexStrategyAssignments.supports("BTCUSDT"))
    }
}
