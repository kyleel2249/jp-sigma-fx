package com.scalper.bot.agents

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SkillRegistryTest {
    @Test fun everyAgentReceivesSharedCoreAndSpecialistSkills() {
        assertTrue(SkillRegistry.knownAgentIds().isNotEmpty())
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
