package com.scalper.bot.trading

/** Turns a single-value series (equity, RSI, ATR...) into candles so every chart reads the same way. Pure Kotlin. */
object CandleBuckets {
    data class Ohlc(val open: Double, val high: Double, val low: Double, val close: Double) {
        val rising: Boolean get() = close >= open
    }

    /**
     * Each candle opens where the previous one closed. With more values than [maxCandles], consecutive values share a
     * candle, so its wicks show the real high and low inside that group. Non-finite values are skipped.
     */
    fun from(values: List<Double>, maxCandles: Int = Int.MAX_VALUE): List<Ohlc> {
        val v = values.filter { it.isFinite() }
        if (v.isEmpty() || maxCandles <= 0) return emptyList()
        val count = minOf(v.size, maxCandles)
        var previous = v.first()
        return (0 until count).map { i ->
            val group = v.subList((i.toLong() * v.size / count).toInt(), ((i + 1L) * v.size / count).toInt())
            val open = previous
            previous = group.last()
            Ohlc(open, maxOf(open, group.max()), minOf(open, group.min()), group.last())
        }
    }
}
