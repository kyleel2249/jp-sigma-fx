package com.scalper.bot.trading

import org.junit.Assert.*
import org.junit.Test

class IntelligentTrailingStopTest {
    private fun candles(): List<MarketCandle> = (0 until 20).map { i ->
        val base = 100.0 + i * 0.2
        MarketCandle(i.toLong(), base, base + 0.5, base - 0.5, base + 0.2, 100.0)
    }

    @Test fun longMovesToBreakEvenThenTrailsAndNeverLoosens() {
        val first = IntelligentTrailingStop.update(
            TrailingStopInput("LONG", 100.0, 100.6, 99.0, 0.3, candles())
        )!!
        assertTrue(first.breakEvenLocked)
        assertTrue(first.stopPrice > 100.0)
        val second = IntelligentTrailingStop.update(
            TrailingStopInput("LONG", 100.0, 102.2, first.stopPrice, 0.3, candles()), first
        )!!
        assertTrue(second.activated)
        assertTrue(second.stopPrice >= first.stopPrice)
        val retrace = IntelligentTrailingStop.update(
            TrailingStopInput("LONG", 100.0, 101.5, second.stopPrice, 0.3, candles()), second
        )!!
        assertTrue(retrace.stopPrice >= second.stopPrice)
        assertEquals(second.bestPrice, retrace.bestPrice, 0.0)
        assertEquals(first.initialRiskDistance, retrace.initialRiskDistance, 0.0)
    }

    @Test fun shortStopTightensDownwardAndNeverMovesBackUp() {
        val first = IntelligentTrailingStop.update(
            TrailingStopInput("SHORT", 100.0, 99.0, 101.0, 0.3, candles())
        )!!
        assertTrue(first.stopPrice < 100.0)
        val second = IntelligentTrailingStop.update(
            TrailingStopInput("SHORT", 100.0, 97.5, first.stopPrice, 0.3, candles()), first
        )!!
        assertTrue(second.stopPrice <= first.stopPrice)
        val retrace = IntelligentTrailingStop.update(
            TrailingStopInput("SHORT", 100.0, 98.8, second.stopPrice, 0.3, candles()), second
        )!!
        assertTrue(retrace.stopPrice <= second.stopPrice)
    }

    @Test fun entryStopPolicyOnlyArmsProfitLockingStops() {
        assertTrue(EntryStopPolicy.ATTACH_STOP_LOSS_AT_ENTRY)
        assertFalse("inside the fee band is not profit", EntryStopPolicy.isProfitLock("LONG", 100.0, 100.05))
        assertFalse(EntryStopPolicy.isProfitLock("LONG", 100.0, 99.0))
        assertFalse(EntryStopPolicy.isProfitLock("LONG", 100.0, 100.0))
        assertTrue(EntryStopPolicy.isProfitLock("LONG", 100.0, 100.2))
        assertFalse(EntryStopPolicy.isProfitLock("SHORT", 100.0, 101.0))
        assertTrue(EntryStopPolicy.isProfitLock("SHORT", 100.0, 99.8))
        assertFalse(EntryStopPolicy.isProfitLock("LONG", 100.0, null))
        assertEquals(99.0, EntryStopPolicy.referenceStop("LONG", 100.0, 1.0)!!, 1e-9)
        assertEquals(101.0, EntryStopPolicy.referenceStop("SHORT", 100.0, 1.0)!!, 1e-9)
        assertNull(EntryStopPolicy.referenceStop("LONG", 100.0, 0.0))
    }

    @Test fun losingTradeNeverArmsAStopButAProfitableOneDoes() {
        val ref = EntryStopPolicy.referenceStop("LONG", 100.0, 1.0)!!
        val losing = IntelligentTrailingStop.update(TrailingStopInput("LONG", 100.0, 99.5, ref, 0.3, candles()))!!
        assertFalse(EntryStopPolicy.isProfitLock("LONG", 100.0, losing.stopPrice))
        val winning = IntelligentTrailingStop.update(TrailingStopInput("LONG", 100.0, 100.8, ref, 0.3, candles()), losing)!!
        assertTrue(EntryStopPolicy.isProfitLock("LONG", 100.0, winning.stopPrice))
    }

    @Test fun invalidRiskAndSideFailClosed() {
        assertNull(IntelligentTrailingStop.update(TrailingStopInput("LONG", 100.0, 101.0, 100.0, 0.2, candles())))
        assertNull(IntelligentTrailingStop.update(TrailingStopInput("FLAT", 100.0, 101.0, 99.0, 0.2, candles())))
    }
}
