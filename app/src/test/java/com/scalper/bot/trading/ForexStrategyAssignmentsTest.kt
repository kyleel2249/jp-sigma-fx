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
        assertTrue(ForexStrategyAssignments.supports("GBPUSDT"))
        assertTrue(ForexStrategyAssignments.supports("GBPUSD"))
        assertTrue(ForexStrategyAssignments.supports("GBPUSDT"))
        assertTrue(ForexStrategyAssignments.supports("GBPUSDUSDT"))
        assertTrue(ForexStrategyAssignments.supports("GBPUSD.s"))
        assertFalse(ForexStrategyAssignments.supports("EURUSDT"))
        assertFalse(ForexStrategyAssignments.supports("AUDUSDT"))
        assertFalse(ForexStrategyAssignments.supports("JPYUSDT"))
        assertFalse(ForexStrategyAssignments.supports("EURUSD"))
        assertFalse(ForexStrategyAssignments.supports("XAUTUSDT"))
        assertFalse(ForexStrategyAssignments.supports("BTCUSDT"))
    }
}
