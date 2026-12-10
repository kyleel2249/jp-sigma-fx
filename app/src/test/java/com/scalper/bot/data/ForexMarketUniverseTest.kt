package com.scalper.bot.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ForexMarketUniverseTest {
    @Test fun spotUniverseIncludesRequestedCrosses() {
        assertTrue(ForexMarketUniverse.SPOT_PAIRS.containsAll(listOf("AUDCAD", "EURGBP", "EURJPY")))
        assertTrue(ForexMarketUniverse.isForexStrategyPair("AUDCAD"))
        assertTrue(ForexMarketUniverse.isForexStrategyPair("EURGBP"))
        assertTrue(ForexMarketUniverse.isForexStrategyPair("EURJPY"))
        assertEquals("AUD/CAD", ForexMarketUniverse.displayPair("AUDCAD"))
        assertEquals("EUR/GBP", ForexMarketUniverse.displayPair("EURGBP"))
        assertEquals("EUR/JPY", ForexMarketUniverse.displayPair("EURJPY"))
    }

    @Test fun recognisesBitgetUsdtForexPerpetualsInBothNamingStyles() {
        for (s in listOf("GBPUSDUSDT", "EURUSDUSDT", "USDJPYUSDT", "AUDUSDUSDT", "EURGBPUSDT", "GBPUSDT", "EURUSDT", "gbpusdusdt")) {
            assertTrue(s, ForexMarketUniverse.isBitgetForexPerpetual(s))
        }
    }

    @Test fun cryptoGoldAndMalformedSymbolsAreNotForex() {
        for (s in listOf("BTCUSDT", "SOLUSDT", "XAUTUSDT", "SOPHUSDT", "USDCUSDT", "ETHBTCUSDT", "GBPGBPUSDT", "USDT", "")) {
            assertFalse(s, ForexMarketUniverse.isBitgetForexPerpetual(s))
        }
    }

    @Test fun displayNamesAndMajors() {
        assertEquals("GBP/USD", ForexMarketUniverse.displayPair("GBPUSDUSDT"))
        assertEquals("GBP/USD", ForexMarketUniverse.displayPair("GBPUSDT"))
        assertEquals("USD/JPY", ForexMarketUniverse.displayPair("USDJPYUSDT"))
        assertEquals("SOLUSDT", ForexMarketUniverse.displayPair("SOLUSDT"))
        for (s in listOf("EURUSD", "GBPUSD.s", "USDJPYUSDT", "GBPUSDT", "AUDUSD.pro")) assertTrue(s, ForexMarketUniverse.isMajor(s))
        for (s in listOf("EURGBP", "GBPJPYUSDT", "SOLUSDT")) assertFalse(s, ForexMarketUniverse.isMajor(s))
    }

    @Test fun contractCandidatesTryBothNamesForTheSameMarket() {
        assertEquals(listOf("GBPUSDT", "GBPUSDUSDT"), ForexMarketUniverse.contractCandidates("GBPUSDT"))
        assertEquals(listOf("GBPUSDUSDT", "GBPUSDT"), ForexMarketUniverse.contractCandidates("gbpusdusdt"))
        assertEquals(listOf("USDJPYUSDT"), ForexMarketUniverse.contractCandidates("USDJPYUSDT"))
        assertEquals(listOf("SOLUSDT"), ForexMarketUniverse.contractCandidates("SOLUSDT"))
    }

    @Test fun perpetualsAreStrategyPairsSoTheForexCouncilCanReadThem() {
        assertTrue(ForexMarketUniverse.isForexStrategyPair("GBPUSDUSDT"))
        assertFalse(ForexMarketUniverse.isForexStrategyPair("XAUTUSDT"))
    }
}
