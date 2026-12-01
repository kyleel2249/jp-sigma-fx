package com.scalper.bot

import com.scalper.bot.strategy.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

class StrategyEngineTest {
    private fun flat(n: Int, price: Double = 100.0): Series = Series(
        LongArray(n) { it.toLong() },
        DoubleArray(n) { price }, DoubleArray(n) { price }, DoubleArray(n) { price }, DoubleArray(n) { price }, DoubleArray(n) { 1.0 }
    )

    private val alwaysLong = StrategySpec(
        id = "T", family = "test",
        longEntry = listOf(Condition(Close, Op.GT, Const(50.0))), shortEntry = emptyList(),
        tpPct = 1.0, slPct = 0.5, maxBars = 10
    )

    @Test fun smaAndEmaAndRsiBasics() {
        val sma = Indicators.sma(doubleArrayOf(1.0, 2.0, 3.0, 4.0, 5.0), 3)
        assertTrue(sma[1].isNaN()); assertEquals(2.0, sma[2], 1e-12); assertEquals(4.0, sma[4], 1e-12)
        val ema = Indicators.ema(doubleArrayOf(1.0, 2.0, 3.0, 4.0, 5.0), 3)
        assertEquals(2.0, ema[2], 1e-12)
        assertEquals(3.0, ema[3], 1e-12) // 4*0.5 + 2*0.5
        val up = DoubleArray(40) { 100.0 + it }
        assertEquals(100.0, Indicators.rsi(up, 14)[39], 1e-9)
        val atr = Indicators.atr(DoubleArray(30) { 101.0 }, DoubleArray(30) { 99.0 }, DoubleArray(30) { 100.0 }, 14)
        assertEquals(2.0, atr[29], 1e-9)
    }

    @Test fun signalsDoNotUseFutureBars() {
        val n = 200
        val rnd = java.util.Random(7)
        val c = DoubleArray(n); var p = 100.0
        for (i in 0 until n) { p *= 1 + rnd.nextGaussian() * 0.003; c[i] = p }
        fun mk(cc: DoubleArray) = Series(LongArray(n) { it.toLong() }, cc, cc, cc, cc, DoubleArray(n) { 1.0 })
        val spec = StrategySpec("X", "t", listOf(Condition(Ema(9), Op.CROSS_ABOVE, Ema(21))), listOf(Condition(Ema(9), Op.CROSS_BELOW, Ema(21))), 1.0, 0.5, 20)
        val a = CompiledStrategy(spec, mk(c))
        val c2 = c.copyOf(); for (i in 150 until n) c2[i] = c2[i] * 1.5 // alter the future
        val b = CompiledStrategy(spec, mk(c2))
        for (i in 0 until 150) assertEquals(a.signalAt(i), b.signalAt(i))
    }

    @Test fun takeProfitHitProducesExpectedNetReturn() {
        val s = flat(80)
        s.h[62] = 101.5
        val r = Backtester.run(s, alwaysLong)
        val cfg = BacktestConfig()
        val entry = 100.0 * (1 + cfg.slippagePct / 100)
        val tp = entry * 1.01
        val expected = (tp * (1 - cfg.slippagePct / 100) / entry - 1) * 100 - 2 * cfg.feePctPerSide
        assertEquals(expected, r.tradePcts[0], 1e-9)
        assertTrue(r.tradePcts[0] > 0)
    }

    @Test fun stopWinsWhenBarTouchesBoth() {
        val s = flat(80)
        s.h[62] = 101.5; s.l[62] = 99.0
        val r = Backtester.run(s, alwaysLong)
        assertTrue(r.tradePcts[0] < 0)
    }

    @Test fun costsMakeFlatMarketLoseMoney() {
        val r = Backtester.run(flat(200), alwaysLong)
        assertTrue(r.trades > 0)
        assertTrue(r.tradePcts.all { it < 0 })
    }

    @Test fun backtestResultMetrics() {
        val r = BacktestResult.of(listOf(1.0, -0.5, 1.0))
        assertEquals(4.0, r.profitFactor, 1e-12)
        assertEquals(0.5, r.maxDrawdownPct, 1e-12)
        assertEquals(1.5, r.netPct, 1e-12)
    }

    @Test fun validatorRejectsUnsafeSpecs() {
        assertFalse(StrategyValidator.validate(alwaysLong.copy(slPct = 0.0)).isEmpty())
        assertFalse(StrategyValidator.validate(alwaysLong.copy(slPct = 5.0, tpPct = 10.0)).isEmpty())
        assertFalse(StrategyValidator.validate(alwaysLong.copy(tpPct = 0.2, slPct = 0.5)).isEmpty())
        assertFalse(StrategyValidator.validate(alwaysLong.copy(longEntry = listOf(Condition(Ema(1), Op.GT, Const(1.0))))).isEmpty())
        assertFalse(StrategyValidator.validate(alwaysLong.copy(longEntry = emptyList(), shortEntry = emptyList())).isEmpty())
        assertTrue(StrategyValidator.validate(alwaysLong).isEmpty())
    }

    @Test fun noOpOnTooShortSeries() {
        val r = Backtester.run(flat(10), alwaysLong)
        assertEquals(0, r.trades)
    }
}
