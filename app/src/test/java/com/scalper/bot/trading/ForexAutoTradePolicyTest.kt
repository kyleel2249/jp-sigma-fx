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

    @Test fun everySessionMayEnter() {
        assertNull(ForexAutoTradePolicy.refusal("GBPUSDUSDT", "FOREX:MTF_BREAK_RETEST", "ASIA"))
        assertNull(ForexAutoTradePolicy.refusal("GBPUSDUSDT", "FOREX:MTF_BREAK_RETEST", "LONDON"))
        assertNull(ForexAutoTradePolicy.refusal("GBPUSDUSDT", "FOREX:MTF_BREAK_RETEST", "NEW_YORK"))
        assertNull(ForexAutoTradePolicy.refusal("GBPUSDUSDT", "FOREX:MTF_BREAK_RETEST", null))
        assertNull(ForexAutoTradePolicy.refusal("GBPUSDUSDT", "FOREX:MTF_BREAK_RETEST", "UNKNOWN"))
    }

    @Test fun strategyOwnsSessionEligibilityAndScanningIsContinuous() {\n        assertEquals(true, ForexAutoTradePolicy.windowOpen(0L))\n        assertEquals(1234L, ForexAutoTradePolicy.nextWindow(1234L))\n        assertNull(ForexAutoTradePolicy.refusal("XAUUSDT", GoldStrategy.DAY_STRATEGY_ID, "ASIA"))\n        assertNull(ForexAutoTradePolicy.refusal("GBPUSDUSDT", "FOREX:MTF_BREAK_RETEST", "WEEKEND"))\n    }\n\n    @Test fun entryGateBlocksOtherSymbolsEvenWithoutStrategyId() {
        assertEquals(true, ForexAutoTradePolicy.refusal("BTCUSDT", null, "LONDON") != null)
        assertEquals(true, ForexAutoTradePolicy.refusal("EURUSD", null, "LONDON") != null)
        assertEquals(true, ForexAutoTradePolicy.refusal("GBPUSDUSDT", null, "LONDON") != null)
    }
}
