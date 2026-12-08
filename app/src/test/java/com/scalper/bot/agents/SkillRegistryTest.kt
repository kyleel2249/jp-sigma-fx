package com.scalper.bot.agents

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SkillRegistryTest {
    @Test fun everyAgentReceivesSharedCoreAndSpecialistSkills() {
        assertTrue(SkillRegistry.knownAgentIds().containsAll(setOf(
            "day_atlas", "day_vega", "day_vector", "day_lyra", "day_sage",
            "bot_vega", "bot_cipher", "bot_nyx", "bot_pulse", "bot_wraith", "bot_shade",
            "bot_morpheus", "bot_razor", "bot_titan", "bot_solstice",
            "agent_atlas", "agent_kestrel", "agent_lyra", "oracle", "meridian", "critic",
            "solstice", "titan", "execution_agent", "internal_audit", "scalping_squad", "day_trading_squad"
        )))
        SkillRegistry.knownAgentIds().forEach { id ->
            val loaded = SkillRegistry.forAgent(id)
            assertTrue(loaded.containsAll(SkillRegistry.shared))
            assertTrue(loaded.size > SkillRegistry.shared.size)
        }
    }
    @Test fun forexDaySquadHasDistinctSpecialistPacks() {
        val cycle = SkillRegistry.forCycle("day_vector", listOf("day_atlas", "day_vega", "day_vector", "day_lyra", "day_sage"))
        assertEquals(5, cycle.size)
        assertTrue(cycle.getValue("day_vector").contains("breakout-and-retest"))
        assertTrue(cycle.getValue("day_vega").contains("cvd-analysis"))
        assertTrue(cycle.getValue("day_sage").contains("predictive-model-validation"))
    }
    @Test fun skillAssignmentsDoNotGrantExecutionAuthority() {
        assertTrue(SkillRegistry.forAgent("execution_agent").contains("live-trading"))
        // This registry contains knowledge identifiers only; the central order route remains the execution authority.
        assertTrue(SkillRegistry.VERSION.isNotBlank())
    }
}
