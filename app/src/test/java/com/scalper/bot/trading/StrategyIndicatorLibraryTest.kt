package com.scalper.bot.trading

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class StrategyIndicatorLibraryTest {
    private fun candles(count: Int = 100, rising: Boolean = true): List<MarketCandle> =
        (0 until count).map { i ->
            val base = if (rising) 100.0 + i * 0.25 else 125.0 - i * 0.25
            MarketCandle(i.toLong(), base, base + 0.4, base - 0.2, base + 0.2, 100.0 + (i % 7) * 4.0)
        }

    @Test fun exposesBroadIndicatorAndStrategyCatalog() {
        assertTrue(StrategyIndicatorLibrary.availableIndicators.size >= 12)
        assertTrue(StrategyIndicatorLibrary.availableFamilies.containsAll(StrategyFamily.values().toList()))
    }

    @Test fun evaluatesIndicatorsAndReturnsExplainableStrategyVotes() {
        val result = StrategyIndicatorLibrary.evaluate(candles(), MarketRegime.TRENDING_UP)
        assertTrue(result.indicators.valid)
        assertTrue(result.indicators.values.containsKey(IndicatorId.RSI_14))
        assertTrue(result.indicators.values.containsKey(IndicatorId.MACD_12_26_9))
        assertTrue(result.indicators.values.containsKey(IndicatorId.ATR_14))
        assertTrue(result.signals.isNotEmpty())
        assertTrue(result.signals.all { it.score in 0..100 && it.explanation.isNotBlank() })
    }

    @Test fun insufficientCandlesFailClosed() {
        val result = StrategyIndicatorLibrary.evaluate(candles(20), MarketRegime.RANGING)
        assertFalse(result.indicators.valid)
        assertEquals(SetupDirection.NEUTRAL, result.direction)
        assertEquals(0, result.confidence)
    }

    @Test fun directionalVotesAreNotInventedFromFlatMarket() {
        val flat = (0 until 100).map {
            MarketCandle(it.toLong(), 100.0, 100.1, 99.9, 100.0, 100.0)
        }
        val result = StrategyIndicatorLibrary.evaluate(flat, MarketRegime.RANGING)
        assertEquals(SetupDirection.NEUTRAL, result.direction)
    }
}
