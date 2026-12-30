package com.scalper.bot.data

import com.scalper.bot.trading.GoldStrategy
import com.scalper.bot.trading.TradingUniverse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ForexOnlyCatalogTest {
    private fun contract(symbol: String, exchange: String = "bitget") =
        Instrument(symbol, exchange, symbol.removeSuffix("USDT"), "USDT", 0.00001, 1.0, 1.0, 0.0, 5.0, 50.0, 1.0)

    @Test fun catalogueListsApprovedForexAndGoldPerpetualsOnly() {
        val all = listOf("BTCUSDT", "ETHUSDT", "SOLUSDT", "XAUUSDT", "XAUTUSDT", "USDUSDT", "EURUSDUSDT", "GBPUSDUSDT", "USDJPYUSDT")
            .map { contract(it) }
        assertEquals(listOf("GBPUSDUSDT", "XAUUSDT"), InstrumentParsers.forexOnly(all).map { it.symbol }.sorted())
    }

    @Test fun goldHasDedicatedDayAndScalpEnginesAndExcludesTokenisedGold() {
        assertTrue(TradingUniverse.allows(GoldStrategy.SYMBOL))
        assertFalse(TradingUniverse.allows("XAUTUSDT"))
        assertEquals("GOLD:MTF_BREAK_RETEST", GoldStrategy.DAY_STRATEGY_ID)
        assertEquals("GOLD:SCALP_EMA_MOMENTUM", GoldStrategy.SCALP_STRATEGY_ID)
    }

    @Test fun otherVenuesAreNeverListed() {
        assertTrue(InstrumentParsers.forexOnly(listOf(contract("EURUSDUSDT", "bybit"))).isEmpty())
    }
}
