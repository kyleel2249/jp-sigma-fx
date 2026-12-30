package com.scalper.bot.trading

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.After
import org.junit.Test

/** Selection may choose either approved Bitget perpetual; unsupported contracts never enter analysis or execution. */
class SelectedPairsScopeTest {
    @After fun restoreDefaultUniverse() { TradingUniverse.select(TradingUniverse.defaultSelection) }
    private fun select(perpetuals: List<String>, cfds: List<String>) {
        TradingUniverse.select(PairSelection(perpetuals, perpetuals))
        ForexPairStore.update(ForexPairSelection(cfds, cfds))
    }

    @Test
    fun anEmptySelectionScansNothingWhileTheAvailableUniverseRetainsBothContracts() {
        select(emptyList(), emptyList())
        assertEquals(listOf("GBPUSDUSDT", "XAUUSDT"), TradingUniverse.symbols)
        assertTrue(SelectedPairs.all().isEmpty())
        RetestAgent.values().forEach {
            assertFalse("${it.id} must not be analysed by the retired retest-agent squad", SelectedPairs.allowsRetestAgent(it))
        }
        assertTrue(TradingUniverse.selection.scalping.isEmpty())
        assertTrue(TradingUniverse.selection.day.isEmpty())
    }

    @Test
    fun oldMultiPairAndCfdPreferencesAreNarrowedToApprovedSelections() {
        select(listOf("EURUSDUSDT", "USDJPYUSDT", "GBPUSDUSDT"), listOf("EURGBP.pro", "GBPUSD.s"))
        assertEquals(listOf("GBPUSDUSDT", "XAUUSDT"), TradingUniverse.symbols)
        assertEquals(listOf("GBPUSDUSDT"), SelectedPairs.all())
        assertFalse(SelectedPairs.allowsPair("EURGBP.pro"))
        assertFalse(SelectedPairs.allowsPair("GBPUSD.s"))
        assertTrue(SelectedPairs.allowsPair("GBPUSDUSDT"))
        assertFalse(SelectedPairs.allowsPair("XAUUSDT"))
        assertFalse(SelectedPairs.allowsPair("GBPUSD"))
    }

    @Test
    fun tradeEligibilityRequiresAnApprovedSelectedPerpetual() {
        TradingUniverse.select(TradingUniverse.defaultSelection)
        assertTrue(SelectedPairs.allows("GBPUSDUSDT"))
        assertTrue(SelectedPairs.allows("XAUUSDT"))
        assertTrue(SelectedPairs.allows("GBPUSDT")) // legacy alias normalizes to the canonical perpetual
        for (symbol in listOf("GBPUSD", "GBPUSD.s", "EURUSDUSDT", "USDJPYUSDT", "BTCUSDT", "XAUTUSDT")) {
            assertFalse(symbol, SelectedPairs.allows(symbol))
        }
        assertFalse(SelectedPairs.allows(null))
        assertFalse(SelectedPairs.allows("  "))
    }
}
