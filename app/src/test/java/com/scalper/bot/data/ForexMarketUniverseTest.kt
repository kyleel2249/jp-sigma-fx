package com.scalper.bot.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ForexMarketUniverseTest {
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

    @Test fun perpetualsAreStrategyPairsSoTheForexCouncilCanReadThem() {
        assertTrue(ForexMarketUniverse.isForexStrategyPair("GBPUSDUSDT"))
        assertFalse(ForexMarketUniverse.isForexStrategyPair("XAUTUSDT"))
    }
}
