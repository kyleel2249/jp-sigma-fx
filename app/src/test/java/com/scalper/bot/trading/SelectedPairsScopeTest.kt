package com.scalper.bot.trading

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Only selected pairs may be analysed: a retest agent whose own pair is not selected reads and evaluates nothing. */
class SelectedPairsScopeTest {
    private fun select(perpetuals: List<String>, cfds: List<String>) {
        TradingUniverse.select(PairSelection(perpetuals, perpetuals))
        ForexPairStore.update(ForexPairSelection(cfds, cfds))
    }

    @Test
    fun nothingSelectedAnalysesNoRetestAgent() {
        select(emptyList(), emptyList())
        RetestAgent.values().forEach { assertFalse("${it.id} must not be analysed", SelectedPairs.allowsRetestAgent(it)) }
    }

    @Test
    fun perpetualSelectionAllowsOnlyItsOwnAgent() {
        select(listOf("EURUSDUSDT"), emptyList())
        assertTrue(SelectedPairs.allowsRetestAgent(RetestAgent.EURUSD))
        assertFalse(SelectedPairs.allowsRetestAgent(RetestAgent.GBPUSD))
        assertFalse(SelectedPairs.allowsRetestAgent(RetestAgent.USDJPY))
        assertFalse(SelectedPairs.allowsRetestAgent(RetestAgent.EURGBP))
        assertFalse(SelectedPairs.allowsRetestAgent(RetestAgent.EURJPY))
    }

    @Test
    fun crossIsNotAnalysedBecauseItsLegsAreSelected() {
        select(listOf("EURUSDUSDT", "USDJPYUSDT", "GBPUSDUSDT"), emptyList())
        assertFalse(SelectedPairs.allowsRetestAgent(RetestAgent.EURJPY))
        assertFalse(SelectedPairs.allowsRetestAgent(RetestAgent.EURGBP))
    }

    @Test
    fun cfdSelectionAllowsThatPairWhateverTheAccountSuffix() {
        select(emptyList(), listOf("EURGBP.pro"))
        assertTrue(SelectedPairs.allowsRetestAgent(RetestAgent.EURGBP))
        assertFalse(SelectedPairs.allowsRetestAgent(RetestAgent.EURUSD))
        assertTrue(SelectedPairs.allowsPair("EURGBP.s"))
        assertFalse(SelectedPairs.allowsPair("AUDCAD.s"))
    }

    @Test
    fun blankSymbolIsNeverAllowed() {
        select(listOf("EURUSDUSDT"), emptyList())
        assertFalse(SelectedPairs.allowsPair(null))
        assertFalse(SelectedPairs.allowsPair("  "))
    }
}
