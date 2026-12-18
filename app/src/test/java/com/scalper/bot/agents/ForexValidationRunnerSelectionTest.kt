package com.scalper.bot.agents

import com.scalper.bot.trading.ForexPairSelection
import com.scalper.bot.trading.ForexPairStore
import org.junit.Assert.assertEquals
import org.junit.Test

class ForexValidationRunnerSelectionTest {
    @Test
    fun backtestsOnlyPairsSelectedInEitherDepartment() {
        ForexPairStore.update(ForexPairSelection(listOf("EURUSD.s"), listOf("AUDCAD.s")))
        assertEquals(listOf("AUDCAD", "EURUSD"), ForexValidationRunner.backtestPairs())
    }

    @Test
    fun emptySelectionMeansNoForexResearchPairs() {
        ForexPairStore.update(ForexPairSelection(emptyList(), emptyList()))
        assertEquals(emptyList<String>(), ForexValidationRunner.backtestPairs())
    }

    @Test
    fun duplicatePairSelectedByBothDepartmentsIsTestedOnce() {
        ForexPairStore.update(ForexPairSelection(listOf("EURUSD.s"), listOf("EURUSD.pro")))
        assertEquals(listOf("EURUSD"), ForexValidationRunner.backtestPairs())
    }
}
