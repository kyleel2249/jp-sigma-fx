package com.scalper.bot.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ForexMarketUniverseAliasTest {
    @Test fun onlyGbpAliasesResolveToTheDedicatedContract() {
        assertEquals(listOf("GBPUSDUSDT", "GBPUSDT"), ForexMarketUniverse.contractCandidates("GBPUSDT"))
        assertEquals(listOf("GBPUSDUSDT", "GBPUSDT"), ForexMarketUniverse.contractCandidates("GBPUSDUSDT"))
        assertEquals("GBPUSD", ForexMarketUniverse.canonicalForexPair("GBPUSDT"))
        assertTrue(ForexMarketUniverse.isBitgetForexPerpetual("GBPUSDT"))
        assertFalse(ForexMarketUniverse.isForexStrategyPair("GBPUSDT"))
        assertFalse(ForexMarketUniverse.isBitgetForexPerpetual("EURUSDT"))
        assertTrue(ForexMarketUniverse.isForexCurrencyPair("GBPUSDUSDT"))
        assertFalse(ForexMarketUniverse.isForexCurrencyPair("EURUSDT"))
        assertEquals("GBPUSDUSDT", com.scalper.bot.trading.TradingUniverse.canonical("GBPUSDT"))
        assertEquals("EURUSDT", com.scalper.bot.trading.TradingUniverse.canonical("EURUSDT"))
        assertFalse(com.scalper.bot.trading.TradingUniverse.allows("EURUSDT"))
    }

    @Test fun correlatedMarketCurrencyLegsDoNotMakeThoseMarketsTradable() {
        assertEquals("EUR" to "USD", ForexMarketUniverse.legs("EURUSD"))
        assertTrue(ForexMarketUniverse.isForexCurrencyPair("GBPUSD"))
        assertFalse(ForexMarketUniverse.isForexStrategyPair("EURUSD"))
    }
}
