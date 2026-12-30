package com.scalper.bot.trading

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class StrategyAssignmentsTest {
    @Test fun everyRosterAgentOwnsExactlyOneStrategy() {
        assertEquals(AgentControls.roster().map { it.first }, StrategyAssignments.all.map { it.agentId })
        assertEquals(StrategyAssignments.all.size, StrategyAssignments.all.map { it.strategyId }.distinct().size)
    }

    @Test fun anAgentMayUseOnlyItsOwnInstrumentAndStrategy() {
        for (own in StrategyAssignments.all) {
            assertNull(StrategyAssignments.refusal(own.agentId, own.symbol, own.strategyId))
            for (other in StrategyAssignments.all.filter { it.agentId != own.agentId }) {
                assertNotNull(StrategyAssignments.refusal(own.agentId, other.symbol, other.strategyId))
            }
            assertNotNull(StrategyAssignments.refusal(own.agentId, own.symbol, null))
        }
        assertNotNull(StrategyAssignments.refusal("unknown_bot", TradingUniverse.ONLY_SYMBOL, ForexScalpStrategy.STRATEGY_ID))
    }
}
