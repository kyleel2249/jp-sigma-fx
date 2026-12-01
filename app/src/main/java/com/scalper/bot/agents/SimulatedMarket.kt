package com.scalper.bot.agents

import com.scalper.bot.data.Kline
import java.util.Random

/**
 * Deterministic regime-switching candles for the simulated environment. Clearly labelled SIMULATED everywhere:
 * results on this data say nothing about real edge.
 */
object SimulatedMarket {
    fun candles(n: Int, seed: Long, startPrice: Double = 100.0, stepMs: Long = 300_000L, startMs: Long = 1_700_000_000_000L): List<Kline> {
        val rnd = Random(seed)
        val out = ArrayList<Kline>(n)
        var p = startPrice
        var left = 0
        var drift = 0.0
        var vol = 0.002
        for (i in 0 until n) {
            if (left <= 0) {
                left = 60 + rnd.nextInt(140)
                when (rnd.nextInt(3)) {
                    0 -> { drift = 0.0006; vol = 0.0020 }   // uptrend
                    1 -> { drift = -0.0006; vol = 0.0020 }  // downtrend
                    else -> { drift = 0.0; vol = 0.0015 }   // range
                }
            }
            left--
            val o = p
            p *= 1.0 + drift + rnd.nextGaussian() * vol
            val hi = maxOf(o, p) * (1.0 + Math.abs(rnd.nextGaussian()) * vol * 0.4)
            val lo = minOf(o, p) * (1.0 - Math.abs(rnd.nextGaussian()) * vol * 0.4)
            out += Kline(startMs + i * stepMs, o, hi, lo, p, 100.0 + rnd.nextDouble() * 50.0)
        }
        return out
    }
}
