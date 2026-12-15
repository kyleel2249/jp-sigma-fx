package com.scalper.bot.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ForexMarketUniverseAliasTest {
    @Test fun gbpAndEurAliasesResolveToListedBitgetContracts() {
        assertEquals(listOf("GBPUSDUSDT", "GBPUSDT"), ForexMarketUniverse.contractCandidates("GBPUSDT"))
        assertEquals(listOf("EURUSDUSDT", "EURUSDT"), ForexMarketUniverse.contractCandidates("EURUSDT"))
        assertEquals("GBPUSD", ForexMarketUniverse.canonicalForexPair("GBPUSDT"))
        assertEquals("EURUSD", ForexMarketUniverse.canonicalForexPair("EURUSDT"))
    }

    @Test fun brlAliasUsesUsdBrlContractDirection() {
        assertEquals(listOf("USDBRLUSDT", "BRLUSDT"), ForexMarketUniverse.contractCandidates("BRLUSDT"))
        assertEquals("USDBRL", ForexMarketUniverse.canonicalForexPair("BRLUSDT"))
        assertEquals("USD" to "BRL", ForexMarketUniverse.legs("BRLUSDT"))
        assertEquals("USD/BRL", ForexMarketUniverse.displayPair("BRLUSDT"))
        assertTrue(ForexMarketUniverse.isForexCurrencyPair("BRLUSDT"))
        assertTrue(ForexMarketUniverse.isBitgetForexPerpetual("GBPUSDT"))
        assertTrue(ForexMarketUniverse.isBitgetForexPerpetual("EURUSDT"))
        assertTrue(ForexMarketUniverse.isBitgetForexPerpetual("BRLUSDT"))
        assertEquals("GBPUSDUSDT", com.scalper.bot.trading.TradingUniverse.canonical("GBPUSDT"))
        assertEquals("EURUSDUSDT", com.scalper.bot.trading.TradingUniverse.canonical("EURUSDT"))
        assertEquals("USDBRLUSDT", com.scalper.bot.trading.TradingUniverse.canonical("BRLUSDT"))
    }
}
