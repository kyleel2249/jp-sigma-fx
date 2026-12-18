package com.scalper.bot.trading

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ForexAutoTradePolicyTest {
    @Test fun allowsForexPairsInEverySession() {
        assertNull(ForexAutoTradePolicy.refusal("EURUSD", "DEPT:FOREX:DAY", "LONDON"))
        assertEquals(true, ForexAutoTradePolicy.refusal("GBPUSD.s", "FOREX:SCALP_EMA_MOMENTUM", "NEW_YORK") != null)
        assertNull(ForexAutoTradePolicy.refusal("GBPUSD.s", ForexStrategyAssignments.STRATEGY_ID, "NEW_YORK"))
        assertNull(ForexAutoTradePolicy.refusal("USDJPYUSDT", "FOREX:MTF_BREAK_RETEST", "LONDON"))
        assertEquals(true, ForexAutoTradePolicy.refusal("GBPUSDT", "DEPT:FOREX:DAY", "LONDON") != null)
        assertNull(ForexAutoTradePolicy.refusal("GBPUSDT", ForexStrategyAssignments.STRATEGY_ID, "LONDON"))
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
}
