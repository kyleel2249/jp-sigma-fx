package com.scalper.bot.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ForexMarketUniverseTest {
    @Test fun onlyGbpUsdIsInTheStrategyUniverse() {
        assertEquals(setOf("GBPUSD"), ForexMarketUniverse.SPOT_PAIRS)
        assertEquals(setOf("GBPUSD", "GBPUSDT", "GBPUSDUSDT"), ForexMarketUniverse.STRATEGY_PAIRS)
        assertTrue(ForexMarketUniverse.isForexStrategyPair("GBPUSD"))
        assertTrue(ForexMarketUniverse.isForexStrategyPair("GBPUSDUSDT"))
        for (s in listOf("EURUSD", "AUDCAD", "EURGBP", "EURJPY", "USDJPYUSDT", "EURUSDUSDT", "BTCUSDT"))
            assertFalse(s, ForexMarketUniverse.isForexStrategyPair(s))
    }

    @Test fun onlyTheCanonicalGbpUsdPerpetualAndItsLegacyAliasAreForexPerpetuals() {
        for (s in listOf("GBPUSDUSDT", "GBPUSDT", "gbpusdusdt"))
            assertTrue(s, ForexMarketUniverse.isBitgetForexPerpetual(s))
        for (s in listOf("EURUSDUSDT", "USDJPYUSDT", "AUDUSDUSDT", "EURGBPUSDT", "EURUSDT", "BRLUSDT",
            "USDBRLUSDT", "BTCUSDT", "SOLUSDT", "XAUTUSDT", "SOPHUSDT", ""))
            assertFalse(s, ForexMarketUniverse.isBitgetForexPerpetual(s))
    }

    @Test fun displayAndMajorRecognitionAreLimitedToGbpUsd() {
        assertEquals("GBP/USD", ForexMarketUniverse.displayPair("GBPUSDUSDT"))
        assertEquals("GBP/USD", ForexMarketUniverse.displayPair("GBPUSDT"))
        assertEquals("USDJPYUSDT", ForexMarketUniverse.displayPair("USDJPYUSDT"))
        assertEquals("SOLUSDT", ForexMarketUniverse.displayPair("SOLUSDT"))
        assertTrue(ForexMarketUniverse.isMajor("GBPUSD"))
        assertTrue(ForexMarketUniverse.isMajor("GBPUSDUSDT"))
        for (s in listOf("EURUSD", "GBPUSD.s", "USDJPYUSDT", "GBPJPYUSDT", "AUDUSD.pro"))
            assertFalse(s, ForexMarketUniverse.isMajor(s))
    }

    @Test fun contractCandidatesNeverResolveAnotherTradingInstrument() {
        assertEquals(listOf("GBPUSDUSDT", "GBPUSDT"), ForexMarketUniverse.contractCandidates("GBPUSDT"))
        assertEquals(listOf("GBPUSDUSDT", "GBPUSDT"), ForexMarketUniverse.contractCandidates("gbpusdusdt"))
        assertEquals(listOf("GBPUSD"), ForexMarketUniverse.contractCandidates("GBPUSD"))
        for (s in listOf("EURUSDT", "BRLUSDT", "USDJPYUSDT", "SOLUSDT"))
            assertTrue(s, ForexMarketUniverse.contractCandidates(s).isEmpty())
    }

    @Test fun marketDisplayKeepsGbpUsdPerpetualCanonical() {
        assertEquals("GBP/USD", ForexMarketUniverse.displayPair("GBPUSDUSDT"))
        assertEquals("GBPUSDUSDT", ForexMarketUniverse.activeBitgetForexPerpetuals(
            listOf(
                Instrument("GBPUSDUSDT", "bitget", "GBP", "USDT", 0.00001, 1.0, 1.0, 100000.0, 5.0, 100.0, 1.0),
                Instrument("EURUSDUSDT", "bitget", "EUR", "USDT", 0.00001, 1.0, 1.0, 100000.0, 5.0, 100.0, 1.0)
            )
        ).single())
    }
}
