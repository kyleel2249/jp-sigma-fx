package com.scalper.bot.trading
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
class ForexStrategyAssignmentsTest {
    @Test fun assignsExistingDayBots() {
        assertEquals(setOf("day_atlas", "day_vega", "day_vector", "day_lyra", "day_sage"), ForexStrategyAssignments.assignedBotIds())
        assertEquals("execution_agent", ForexStrategyAssignments.EXECUTION_OWNER)
    }
    @Test fun whitelistIsForexScoped() {
        assertTrue(ForexStrategyAssignments.supports("GBPUSD"))
        assertTrue(ForexStrategyAssignments.supports("GBPUSDT"))
        assertTrue(ForexStrategyAssignments.supports("EURUSD"))
        assertFalse(ForexStrategyAssignments.supports("XAUTUSDT"))
        assertFalse(ForexStrategyAssignments.supports("BTCUSDT"))
    }
}
