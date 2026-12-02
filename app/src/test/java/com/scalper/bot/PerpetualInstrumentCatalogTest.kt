package com.scalper.bot

import com.scalper.bot.data.DirectMarketData
import org.junit.Assert.assertEquals
import org.junit.Test

class PerpetualInstrumentCatalogTest {
    @Test fun bitgetCatalogKeepsOnlyActiveUsdtContracts() {
        val body = """{"code":"00000","data":[
            {"symbol":"BTCUSDT","symbolStatus":"normal","quoteCoin":"USDT"},
            {"symbol":"ETHUSDT","symbolStatus":"normal","quoteCoin":"USDT"},
            {"symbol":"BTCUSD","symbolStatus":"normal","quoteCoin":"USD"},
            {"symbol":"OLDUSDT","symbolStatus":"offline","quoteCoin":"USDT"}
        ]}"""
        assertEquals(listOf("BTCUSDT", "ETHUSDT"), DirectMarketData.parseInstruments("bitget", body))
    }

    @Test fun bybitCatalogKeepsOnlyTradingUsdtSettledLinearContracts() {
        val body = """{"retCode":0,"result":{"list":[
            {"symbol":"BTCUSDT","status":"Trading","quoteCoin":"USDT","settleCoin":"USDT"},
            {"symbol":"ETHUSDT","status":"Trading","quoteCoin":"USDT","settleCoin":"USDT"},
            {"symbol":"BTCUSDC","status":"Trading","quoteCoin":"USDC","settleCoin":"USDC"},
            {"symbol":"OLDUSDT","status":"Settling","quoteCoin":"USDT","settleCoin":"USDT"}
        ]}}"""
        assertEquals(listOf("BTCUSDT", "ETHUSDT"), DirectMarketData.parseInstruments("bybit", body))
    }

    @Test fun invalidExchangeReturnsNoContracts() {
        assertEquals(emptyList<String>(), DirectMarketData.parseInstruments("mt5", """{}"""))
    }
}
