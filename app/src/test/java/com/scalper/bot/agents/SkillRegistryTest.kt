package com.scalper.bot.agents

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SkillRegistryTest {
    @Test fun onlyCurrentTradingBotsAndSupportServicesRemainRegistered() {
        assertEquals(
            setOf("gbp_day", "scalp_momentum", "gold_day", "gold_scalper", "critic", "execution_agent", "internal_audit"),
            SkillRegistry.knownAgentIds()
        )
        SkillRegistry.knownAgentIds().forEach { id ->
            val loaded = SkillRegistry.forAgent(id)
            assertTrue(loaded.containsAll(SkillRegistry.shared))
            assertTrue(loaded.size > SkillRegistry.shared.size)
        }
    }

    @Test fun gbpDayHasOneCompleteSpecialistAssignment() {
        val cycle = SkillRegistry.forCycle("gbp_day", listOf("gbp_day"))
        assertEquals(setOf("gbp_day"), cycle.keys)
        assertTrue(cycle.getValue("gbp_day").contains("breakout-and-retest"))
        assertTrue(cycle.getValue("gbp_day").contains("multi-timeframe-analysis"))
    }

    @Test fun onlyAssignedTradingBotsAndExecutionServiceMayPlaceOrders() {
        for (agent in listOf("gbp_day", "scalp_momentum", "gold_day", "gold_scalper", "execution_agent")) {
            assertFalse(agent, SkillRegistry.canPlaceOrders(agent, live = false))
            assertTrue(agent, SkillRegistry.canPlaceOrders(agent, live = true))
        }
        for (reviewer in listOf("critic", "internal_audit", "day_vector", "bot_cipher", "oracle", "unknown")) {
            assertFalse(reviewer, SkillRegistry.canPlaceOrders(reviewer, live = false))
            assertFalse(reviewer, SkillRegistry.canPlaceOrders(reviewer, live = true))
        }
    }

    @Test fun noAgentReceivesForwardOrderPermission() {
        SkillRegistry.knownAgentIds().forEach { agent ->
            assertFalse(agent, SkillRegistry.forAgent(agent).contains("forward-trading"))
            assertFalse(agent, SkillRegistry.canPlaceOrders(agent, live = false))
        }
    }

    @Test fun registryIsVersioned() {
        assertTrue(SkillRegistry.VERSION.isNotBlank())
    }
}
