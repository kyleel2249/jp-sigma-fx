package com.scalper.bot.trading

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The dedicated system analyses only the GBP/USD market and opens only its perpetual contract. */
class SelectedPairsScopeTest {
    private fun select(perpetuals: List<String>, cfds: List<String>) {
        TradingUniverse.select(PairSelection(perpetuals, perpetuals))
        ForexPairStore.update(ForexPairSelection(cfds, cfds))
    }

    @Test
    fun selectionIsPinnedToGbpUsdPerpetualEvenWhenOldPreferencesAreEmpty() {
        select(emptyList(), emptyList())
        assertTrue(TradingUniverse.symbols == listOf("GBPUSDUSDT"))
        assertTrue(SelectedPairs.all() == listOf("GBPUSDUSDT"))
        assertTrue(SelectedPairs.allowsRetestAgent(RetestAgent.GBPUSD))
        RetestAgent.values().filter { it != RetestAgent.GBPUSD }.forEach {
            assertFalse("${it.id} must not be analysed", SelectedPairs.allowsRetestAgent(it))
        }
    }

    @Test
    fun oldMultiPairAndCfdPreferencesCannotWidenTheUniverse() {
        select(listOf("EURUSDUSDT", "USDJPYUSDT", "GBPUSDUSDT"), listOf("EURGBP.pro", "GBPUSD.s"))
        assertTrue(TradingUniverse.symbols == listOf("GBPUSDUSDT"))
        assertTrue(SelectedPairs.all() == listOf("GBPUSDUSDT"))
        assertFalse(SelectedPairs.allowsPair("EURGBP.pro"))
        assertFalse(SelectedPairs.allowsPair("GBPUSD.s"))
        assertTrue(SelectedPairs.allowsPair("GBPUSDUSDT"))
        assertTrue(SelectedPairs.allowsPair("GBPUSD"))
    }

    @Test
    fun tradeEligibilityRequiresTheExactPerpetualContract() {
        assertTrue(SelectedPairs.allows("GBPUSDUSDT"))
        assertTrue(SelectedPairs.allows("GBPUSDT"))
        for (symbol in listOf("GBPUSD", "GBPUSD.s", "EURUSDUSDT", "USDJPYUSDT", "BTCUSDT", "XAUTUSDT")) {
            assertFalse(symbol, SelectedPairs.allows(symbol))
        }
        assertFalse(SelectedPairs.allows(null))
        assertFalse(SelectedPairs.allows("  "))
    }
}
