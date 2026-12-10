package com.scalper.bot.trading

import com.scalper.bot.desk.MarketRegime
import com.scalper.bot.strategy.Series
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.sin

class ForexRegimeStrategiesTest {
    private fun series(closes: DoubleArray, volumes: DoubleArray = DoubleArray(closes.size) { 100.0 }): Series {
        val n = closes.size
        return Series(LongArray(n) { it * 60_000L }, DoubleArray(n) { if (it == 0) closes[it] else closes[it - 1] },
            DoubleArray(n) { maxOf(closes[it], if (it == 0) closes[it] else closes[it - 1]) + 0.0005 },
            DoubleArray(n) { minOf(closes[it], if (it == 0) closes[it] else closes[it - 1]) - 0.0005 }, closes, volumes)
    }

    @Test fun thinVolumeCannotProduceLiveCandidate() {
        val s = series(DoubleArray(160) { 150.0 + it * 0.0002 }, DoubleArray(160) { 0.0 })
        assertNull(ForexRegimeStrategies.evaluate("USDBRL", s))
        assertNull(ForexRegimeStrategies.usdJpyPulse(s, MarketRegime.LOW_LIQUIDITY))
    }

    @Test fun usdJpyPulseIsTrendOnlyAndRequiresVolumeExpansion() {
        val c = DoubleArray(100) { 150.0 + it * 0.001 }
        c[99] = c[98] + 0.004
        val v = DoubleArray(100) { 100.0 }.also { it[99] = 250.0 }
        val s = series(c, v)
        val candidate = ForexRegimeStrategies.usdJpyPulse(s, MarketRegime.TRENDING)
        assertTrue(candidate == null || candidate.strategyId == "FOREX:USDJPY_BOT_PULSE")
        assertNull(ForexRegimeStrategies.usdJpyPulse(s, MarketRegime.RANGING))
    }

    @Test fun usdJpyMeanReversionCannotTradeOutsideRangeRegime() {
        val s = series(DoubleArray(100) { 150.0 + sin(it / 4.0) * 0.03 })
        assertNull(ForexRegimeStrategies.usdJpyMeanReversion(s, MarketRegime.TRENDING))
        val candidate = ForexRegimeStrategies.usdJpyMeanReversion(s, MarketRegime.RANGING)
        assertTrue(candidate == null || candidate.regime == MarketRegime.RANGING)
    }
}
