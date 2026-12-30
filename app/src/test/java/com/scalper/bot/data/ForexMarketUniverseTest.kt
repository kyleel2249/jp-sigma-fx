package com.scalper.bot.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ForexMarketUniverseTest {
    @Test fun gbpUsdAndGoldAreInTheStrategyUniverse() {
        assertEquals(setOf("GBPUSD"), ForexMarketUniverse.SPOT_PAIRS)
        assertEquals(setOf("GBPUSDUSDT", "XAUUSDT"), ForexMarketUniverse.STRATEGY_PAIRS)
        assertFalse(ForexMarketUniverse.isForexStrategyPair("GBPUSD"))
        assertTrue(ForexMarketUniverse.isForexStrategyPair("GBPUSDUSDT"))
        assertTrue(ForexMarketUniverse.isForexStrategyPair("XAUUSDT"))
        for (s in listOf("EURUSD", "AUDCAD", "EURGBP", "EURJPY", "USDJPYUSDT", "EURUSDUSDT", "BTCUSDT", "XAUTUSDT"))
            assertFalse(s, ForexMarketUniverse.isForexStrategyPair(s))
    }

    @Test fun onlyCanonicalGbpAndGoldPerpetualsAreTradable() {
        for (s in listOf("GBPUSDUSDT", "gbpusdusdt", "XAUUSDT")) assertTrue(s, ForexMarketUniverse.isBitgetForexPerpetual(s))
        assertFalse("GBPUSDT", ForexMarketUniverse.isBitgetForexPerpetual("GBPUSDT"))
        for (s in listOf("EURUSDUSDT", "USDJPYUSDT", "AUDUSDUSDT", "EURGBPUSDT", "EURUSDT", "BRLUSDT",
            "USDBRLUSDT", "BTCUSDT", "SOLUSDT", "XAUTUSDT", "SOPHUSDT", ""))
            assertFalse(s, ForexMarketUniverse.isBitgetForexPerpetual(s))
    }

    @Test fun displayAndMajorRecognitionDistinguishGoldFromMajorFx() {
        assertEquals("GBP/USD", ForexMarketUniverse.displayPair("GBPUSDUSDT"))
        assertEquals("GBP/USD", ForexMarketUniverse.displayPair("GBPUSDT"))
        assertEquals("Gold", ForexMarketUniverse.displayPair("XAUUSDT"))
        assertEquals("USDJPYUSDT", ForexMarketUniverse.displayPair("USDJPYUSDT"))
        assertEquals("SOLUSDT", ForexMarketUniverse.displayPair("SOLUSDT"))
        assertFalse(ForexMarketUniverse.isMajor("GBPUSD"))
        assertTrue(ForexMarketUniverse.isMajor("GBPUSDUSDT"))
        assertFalse(ForexMarketUniverse.isMajor("XAUUSDT"))
        for (s in listOf("EURUSD", "GBPUSD.s", "USDJPYUSDT", "GBPJPYUSDT", "AUDUSD.pro"))
            assertFalse(s, ForexMarketUniverse.isMajor(s))
    }

    @Test fun contractCandidatesResolveOnlyTheApprovedCanonicalMarkets() {
        assertEquals(listOf("GBPUSDUSDT"), ForexMarketUniverse.contractCandidates("GBPUSDT"))
        assertEquals(listOf("GBPUSDUSDT"), ForexMarketUniverse.contractCandidates("gbpusdusdt"))
        assertEquals(listOf("GBPUSD"), ForexMarketUniverse.contractCandidates("GBPUSD"))
        assertEquals(listOf("XAUUSDT"), ForexMarketUniverse.contractCandidates("XAUUSDT"))
        for (s in listOf("EURUSDT", "BRLUSDT", "USDJPYUSDT", "SOLUSDT", "XAUTUSDT"))
            assertTrue(s, ForexMarketUniverse.contractCandidates(s).isEmpty())
    }

    @Test fun marketDisplayAndExchangeDiscoveryIncludeBothApprovedPerpetuals() {
        assertEquals("GBP/USD", ForexMarketUniverse.displayPair("GBPUSDUSDT"))
        assertEquals(listOf("GBPUSDUSDT", "XAUUSDT"), ForexMarketUniverse.activeBitgetForexPerpetuals(
            listOf(
                Instrument("GBPUSDUSDT", "bitget", "GBP", "USDT", 0.00001, 1.0, 1.0, 100000.0, 5.0, 100.0, 1.0),
                Instrument("XAUUSDT", "bitget", "XAU", "USDT", 0.01, 1.0, 1.0, 100000.0, 5.0, 100.0, 1.0),
                Instrument("XAUTUSDT", "bitget", "XAUT", "USDT", 0.01, 1.0, 1.0, 100000.0, 5.0, 100.0, 1.0),
                Instrument("EURUSDUSDT", "bitget", "EUR", "USDT", 0.00001, 1.0, 1.0, 100000.0, 5.0, 100.0, 1.0)
            )
        ))
    }
}
