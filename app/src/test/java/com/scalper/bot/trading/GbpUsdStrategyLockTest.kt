package com.scalper.bot.trading

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GbpUsdStrategyLockTest {
    private val mtf = ForexStrategyAssignments.STRATEGY_ID
    private val gbp = listOf("GBPUSD", "gbpusd", "GBPUSDT", "GBPUSDUSDT", "GBPUSD.s", "gbpusd.pro", " GBPUSDUSDT ")

    @Test fun strategyIsTheExistingMultiTimeframeBreakRetest() {
        assertEquals("FOREX:MTF_BREAK_RETEST", GbpUsdStrategyLock.STRATEGY_ID)
        assertEquals("GBPUSD Multi-Timeframe Strategy", GbpUsdStrategyLock.STRATEGY_NAME)
    }

    @Test fun everySpellingOfTheMarketIsLocked() {
        gbp.forEach { assertTrue(it, GbpUsdStrategyLock.isGbpUsd(it)) }
        listOf("EURUSD", "EURGBP", "GBPJPY", "USDJPYUSDT", "BTCUSDT", "", null).forEach { assertFalse(it.toString(), GbpUsdStrategyLock.isGbpUsd(it)) }
    }

    @Test fun onlyTheMultiTimeframeStrategyMayOrderGbpUsd() {
        gbp.forEach { symbol ->
            assertNull(symbol, GbpUsdStrategyLock.refusal(symbol, mtf))
            listOf("FOREX:SCALP_EMA_MOMENTUM", "FXBR:GBPUSD", "DEPT:DAY:day_vector", "DEPT:SCALPING:x", "bollinger_rsi_reversion", "").forEach { other ->
                assertNotNull("$symbol $other", GbpUsdStrategyLock.refusal(symbol, other))
                assertFalse(GbpUsdStrategyLock.allows(symbol, other))
            }
        }
    }

    @Test fun otherPairsAndManualOrdersAreNeverLimited() {
        assertNull(GbpUsdStrategyLock.refusal("EURUSDUSDT", "FOREX:SCALP_EMA_MOMENTUM"))
        assertNull(GbpUsdStrategyLock.refusal("USDJPY.s", "FXBR:USDJPY"))
        assertNull(GbpUsdStrategyLock.refusal("GBPUSDUSDT", null))
        assertNull(GbpUsdStrategyLock.automatedRefusal("GBPUSDUSDT", null, automated = false))
        assertNull(GbpUsdStrategyLock.automatedRefusal("EURUSDUSDT", "FOREX:SCALP_EMA_MOMENTUM", automated = true))
    }

    @Test fun anAutomatedOrderWithoutTheStrategyIsRefused() {
        assertNotNull(GbpUsdStrategyLock.automatedRefusal("GBPUSDUSDT", null, automated = true))
        assertNotNull(GbpUsdStrategyLock.automatedRefusal("GBPUSD.s", "DEPT:DAY:day_vector", automated = true))
        assertNull(GbpUsdStrategyLock.automatedRefusal("GBPUSDUSDT", mtf, automated = true))
    }

    @Test fun otherStrategiesStayAwayFromGbpUsdScanners() {
        gbp.forEach { assertTrue(GbpUsdStrategyLock.disabledFor(it)) }
        assertFalse(GbpUsdStrategyLock.disabledFor("EURUSDUSDT"))
    }

    @Test fun legacyGbpUsdtIsNamedAsTheRealPerpetual() {
        assertEquals("GBPUSDUSDT", GbpUsdStrategyLock.canonicalSymbol("GBPUSDT"))
        assertEquals("GBPUSDUSDT", GbpUsdStrategyLock.canonicalSymbol("gbpusdt"))
        assertEquals("GBPUSDUSDT", GbpUsdStrategyLock.canonicalSymbol("GBPUSDUSDT"))
        assertEquals("GBPUSD.s", GbpUsdStrategyLock.canonicalSymbol("GBPUSD.s"))
        assertEquals("EURUSDT", GbpUsdStrategyLock.canonicalSymbol("EURUSDT"))
    }

    @Test fun theMultiTimeframeEvaluatorSupportsOnlyTheCanonicalPerpetual() {
        assertEquals(setOf("GBPUSDUSDT"), ForexMultiTimeframeBreakRetest.SUPPORTED_PAIRS)
        assertTrue(ForexMultiTimeframeBreakRetest.SUPPORTED_PAIRS.contains("GBPUSDUSDT"))
        listOf("GBPUSD", "GBPUSDT", "GBPUSD.s").forEach { assertFalse(it, ForexMultiTimeframeBreakRetest.SUPPORTED_PAIRS.contains(it)) }
        assertTrue(com.scalper.bot.data.ForexMarketUniverse.isForexStrategyPair("GBPUSDUSDT"))
        assertFalse(com.scalper.bot.data.ForexMarketUniverse.isForexStrategyPair("EURUSDUSDT"))
    }
}
