package com.scalper.bot.trading

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ForexAutoTradePolicyTest {
    @Test fun allowsDedicatedGbpAndGoldDayScalpStrategies() {
        assertNull(ForexAutoTradePolicy.refusal("GBPUSDUSDT", "FOREX:MTF_BREAK_RETEST", "LONDON"))
        assertNull(ForexAutoTradePolicy.refusal("XAUUSDT", GoldStrategy.DAY_STRATEGY_ID, "LONDON"))
        assertNull(ForexAutoTradePolicy.refusal("XAUUSDT", GoldStrategy.SCALP_STRATEGY_ID, "NEW_YORK"))
        assertNull(ForexAutoTradePolicy.refusal("XAUUSDT", GoldStrategy.DAY_STRATEGY_ID, "ASIA"))
        assertEquals(true, ForexAutoTradePolicy.refusal("XAUUSDT", "FOREX:MTF_BREAK_RETEST", "LONDON") != null)
        assertNull(ForexAutoTradePolicy.refusal("GBPUSDT", "FOREX:MTF_BREAK_RETEST", "NEW_YORK"))
        assertEquals(true, ForexAutoTradePolicy.refusal("GBPUSDUSDT", "DEPT:FOREX:DAY", "LONDON") != null)
        for (symbol in listOf("EURUSD", "USDJPYUSDT", "EURUSDT", "GBPUSD.s", "BTCUSDT", "XAUTUSDT")) {
            assertEquals("$symbol must be blocked", true, ForexAutoTradePolicy.refusal(symbol, "FOREX:MTF_BREAK_RETEST", "LONDON") != null)
        }
        for (strategy in listOf("FXBR:GBPUSD")) {
            assertEquals("$strategy must be blocked", true, ForexAutoTradePolicy.refusal("GBPUSDUSDT", strategy, "LONDON") != null)
        }
    }

    @Test fun sessionDoesNotVetoAnAssignedQualifiedStrategy() {
        for (session in listOf("ASIA", "LONDON", "NEW_YORK", "WEEKEND", null, "UNKNOWN")) {
            assertNull(ForexAutoTradePolicy.refusal("GBPUSDUSDT", "FOREX:MTF_BREAK_RETEST", session))
            assertNull(ForexAutoTradePolicy.refusal("XAUUSDT", GoldStrategy.DAY_STRATEGY_ID, session))
        }
    }

    @Test fun strategyOwnsSessionEligibilityAndScanningIsContinuous() {
        assertEquals(true, ForexAutoTradePolicy.windowOpen(0L))
        assertEquals(1234L, ForexAutoTradePolicy.nextWindow(1234L))
        assertNull(ForexAutoTradePolicy.refusal("XAUUSDT", GoldStrategy.DAY_STRATEGY_ID, "ASIA"))
        assertNull(ForexAutoTradePolicy.refusal("GBPUSDUSDT", "FOREX:MTF_BREAK_RETEST", "WEEKEND"))
    }

    @Test fun entryGateBlocksOtherSymbolsEvenWithoutStrategyId() {
        assertEquals(true, ForexAutoTradePolicy.refusal("BTCUSDT", null, "LONDON") != null)
        assertEquals(true, ForexAutoTradePolicy.refusal("EURUSD", null, "LONDON") != null)
        assertEquals(true, ForexAutoTradePolicy.refusal("GBPUSDUSDT", null, "LONDON") != null)
    }
}
