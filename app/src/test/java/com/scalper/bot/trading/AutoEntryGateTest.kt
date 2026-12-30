package com.scalper.bot.trading

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AutoEntryGateTest {
    @Test fun continuousScanningDoesNotDependOnWallClockSession() {
        for (time in listOf(0L, 1L, 1_797_000_000_000L, Long.MAX_VALUE)) {
            assertTrue(ForexAutoTradePolicy.windowOpen(time))
            assertEquals(time, ForexAutoTradePolicy.nextWindow(time))
        }
    }

    @Test fun assignedStrategiesAreAdmittedAcrossSessionLabels() {
        for (session in listOf("ASIA", "LONDON", "NEW_YORK", "WEEKEND", null, "UNKNOWN")) {
            assertNull(ForexAutoTradePolicy.refusal("GBPUSDUSDT", "FOREX:MTF_BREAK_RETEST", session))
            assertNull(ForexAutoTradePolicy.refusal("XAUUSDT", GoldStrategy.DAY_STRATEGY_ID, session))
            assertNull(ForexAutoTradePolicy.refusal("XAUUSDT", GoldStrategy.SCALP_STRATEGY_ID, session))
        }
    }

    @Test fun unsupportedSymbolsAndUnassignedStrategiesRemainBlocked() {
        assertTrue(ForexAutoTradePolicy.refusal("EURUSDUSDT", "FOREX:MTF_BREAK_RETEST", "LONDON") != null)
        assertTrue(ForexAutoTradePolicy.refusal("BTCUSDT", null, "LONDON") != null)
        assertTrue(ForexAutoTradePolicy.refusal("GBPUSDUSDT", null, "LONDON") != null)
        assertTrue(ForexAutoTradePolicy.refusal("XAUUSDT", "FOREX:MTF_BREAK_RETEST", "LONDON") != null)
    }

    @Test fun currencyExposureRemainsAnalyticalAndDoesNotBlockAdmission() {
        val open = listOf("EURUSDUSDT" to "LONG", "GBPUSDUSDT" to "LONG")
        assertEquals(-2, CurrencyExposure.net(open)["USD"])
        assertNull(CurrencyExposure.refusal(open, "AUDUSD", "LONG", 2))
        assertNull(CurrencyExposure.refusal(open, "AUDUSD", "SHORT", 2))
        assertNull(CurrencyExposure.refusal(open, "AUDUSD", "LONG", 0))
    }
}
