package com.scalper.bot.trading

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CandleBucketsTest {
    @Test fun eachCandleOpensAtThePreviousClose() {
        val c = CandleBuckets.from(listOf(0.0, 2.0, 1.0))
        assertEquals(3, c.size)
        assertEquals(CandleBuckets.Ohlc(2.0, 2.0, 1.0, 1.0), c[2])
    }

    @Test fun groupedValuesKeepTheirHighAndLow() {
        val c = CandleBuckets.from(listOf(0.0, 5.0, -3.0, 1.0, 2.0, 4.0), 2)
        assertEquals(CandleBuckets.Ohlc(0.0, 5.0, -3.0, -3.0), c[0])
        assertEquals(CandleBuckets.Ohlc(-3.0, 4.0, -3.0, 4.0), c[1])
    }

    @Test fun emptyAndNonFiniteInput() {
        assertTrue(CandleBuckets.from(emptyList()).isEmpty())
        assertEquals(1, CandleBuckets.from(listOf(Double.NaN, 1.0)).size)
    }
}
