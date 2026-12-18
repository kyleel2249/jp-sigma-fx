package com.scalper.bot.trading

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ForexAutoTradePolicyTest {
    @Test fun allowsForexPairsInEverySession() {
        assertNull(ForexAutoTradePolicy.refusal("EURUSD", "DEPT:FOREX:DAY", "LONDON"))
        assertNull(ForexAutoTradePolicy.refusal("USDJPY.s", "FOREX:SCALP_EMA_MOMENTUM", "NEW_YORK"))
        assertNull(ForexAutoTradePolicy.refusal("GBPUSD.s", "FOREX:MTF_BREAK_RETEST", "NEW_YORK"))
        assertNull(ForexAutoTradePolicy.refusal("USDJPYUSDT", "FOREX:MTF_BREAK_RETEST", "LONDON"))
        assertNull(ForexAutoTradePolicy.refusal("GBPUSDT", "FOREX:MTF_BREAK_RETEST", "LONDON"))
        assertNull(ForexAutoTradePolicy.refusal("EURUSDT", "DEPT:FOREX:DAY", "LONDON"))
        assertNull(ForexAutoTradePolicy.refusal("BRLUSDT", "DEPT:FOREX:DAY", "LONDON"))
        assertNull(ForexAutoTradePolicy.refusal("EURUSD", "DEPT:FOREX:DAY", "ASIA"))
    }

    @Test fun blocksCryptoMetalsIndicesAndOtherNonForexAssets() {
        for (symbol in listOf("BTCUSDT", "ETHUSDT", "XAUTUSDT", "SOLUSDT", "SPXUSDT")) {
            assertEquals(true, ForexAutoTradePolicy.refusal(symbol, "DEPT:SCALPING:breakout", "LONDON") != null)
        }
    }

    @Test fun blocksUnknownAndMissingSessions() {
        assertEquals(true, ForexAutoTradePolicy.refusal("EURUSD", "DEPT:FOREX:DAY", "UNKNOWN") != null)
        assertEquals(true, ForexAutoTradePolicy.refusal("EURUSD", "DEPT:FOREX:DAY", null) != null)
    }

    @Test fun manualOrdersAreNotChangedByTheAutomatedPolicy() {
        assertNull(ForexAutoTradePolicy.refusal("BTCUSDT", null, "ASIA"))
    }

    @Test fun gbpUsdAcceptsOnlyTheMultiTimeframeStrategy() {
        for (symbol in listOf("GBPUSD", "GBPUSDT", "GBPUSDUSDT", "GBPUSD.s")) {
            assertNull(symbol, ForexAutoTradePolicy.refusal(symbol, "FOREX:MTF_BREAK_RETEST", "LONDON"))
            for (other in listOf("FOREX:SCALP_EMA_MOMENTUM", "DEPT:FOREX:DAY", "FXBR:GBPUSD", "DEPT:SCALPING:breakout")) {
                assertEquals("$symbol $other", true, ForexAutoTradePolicy.refusal(symbol, other, "LONDON") != null)
            }
            // Manual orders (no strategy id) stay outside the lock.
            assertNull(symbol, ForexAutoTradePolicy.refusal(symbol, null, "LONDON"))
        }
    }
}
