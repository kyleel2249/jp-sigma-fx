package com.scalper.bot.desk.intel

import com.scalper.bot.strategy.Series
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/** Optional real taker volume per candle. Without it every order-flow figure is a candle-derived proxy and says so. */
class BarFlow(val buyVolume: DoubleArray, val sellVolume: DoubleArray)

/**
 * Order flow, one value per bar, causal. delta/aggression/CVD are proxies unless [proxy] is false.
 * divergence: +1 price at a new low while CVD holds above its low, -1 mirror at highs.
 * absorption: +1 heavy volume absorbed at the low (bullish), -1 at the high; absorptionScore ranks its strength.
 * imbalanceRun: signed count of consecutive bars with |aggression| >= 0.5.
 */
class OrderFlow(
    val proxy: Boolean,
    val delta: DoubleArray,
    val aggression: DoubleArray,
    val cvd: DoubleArray,
    val deltaZ: DoubleArray,
    val volZ: DoubleArray,
    val divergence: IntArray,
    val absorption: IntArray,
    val absorptionScore: DoubleArray,
    val imbalanceRun: IntArray
)

object OrderFlowEngine {
    const val WINDOW = 20

    fun compute(s: Series, atr: DoubleArray, flow: BarFlow? = null): OrderFlow {
        val n = s.size
        val real = flow != null && flow.buyVolume.size == n && flow.sellVolume.size == n
        val delta = DoubleArray(n) { i ->
            if (real) flow!!.buyVolume[i] - flow.sellVolume[i]
            else {
                val range = s.h[i] - s.l[i]
                if (range > 0.0) s.v[i] * ((s.c[i] - s.l[i]) - (s.h[i] - s.c[i])) / range else 0.0
            }
        }
        val aggr = DoubleArray(n) { if (s.v[it] > 0.0) (delta[it] / s.v[it]).coerceIn(-1.0, 1.0) else 0.0 }
        return finish(s, atr, real, delta, aggr)
    }

    private fun finish(s: Series, atr: DoubleArray, real: Boolean, delta: DoubleArray, aggr: DoubleArray): OrderFlow {
        val n = s.size
        val cvd = DoubleArray(n)
        var acc = 0.0
        for (i in 0 until n) { acc += delta[i]; cvd[i] = acc }
        val volZ = DoubleArray(n)
        val deltaZ = DoubleArray(n)
        val div = IntArray(n)
        val absorb = IntArray(n)
        val score = DoubleArray(n)
        val run = IntArray(n)
        for (i in 0 until n) {
            if (i >= 1) {
                run[i] = when {
                    aggr[i] >= 0.5 -> if (run[i - 1] > 0) run[i - 1] + 1 else 1
                    aggr[i] <= -0.5 -> if (run[i - 1] < 0) run[i - 1] - 1 else -1
                    else -> 0
                }
            } else run[i] = if (aggr[i] >= 0.5) 1 else if (aggr[i] <= -0.5) -1 else 0
            if (i < WINDOW) continue
            var mv = 0.0
            var md = 0.0
            var mad = 0.0
            var lowest = Double.POSITIVE_INFINITY
            var highest = Double.NEGATIVE_INFINITY
            var cMin = Double.POSITIVE_INFINITY
            var cMax = Double.NEGATIVE_INFINITY
            for (j in i - WINDOW until i) {
                mv += s.v[j]; md += delta[j]; mad += abs(delta[j])
                lowest = min(lowest, s.l[j]); highest = max(highest, s.h[j])
                cMin = min(cMin, cvd[j]); cMax = max(cMax, cvd[j])
            }
            mv /= WINDOW; md /= WINDOW; mad /= WINDOW
            var vv = 0.0
            var dv = 0.0
            for (j in i - WINDOW until i) { vv += (s.v[j] - mv) * (s.v[j] - mv); dv += (delta[j] - md) * (delta[j] - md) }
            val vs = sqrt(vv / WINDOW)
            val ds = sqrt(dv / WINDOW)
            volZ[i] = if (vs > 0.0) (s.v[i] - mv) / vs else 0.0
            deltaZ[i] = if (ds > 0.0) (delta[i] - md) / ds else 0.0
            val eps = 0.5 * mad
            if (s.l[i] <= lowest && cvd[i] > cMin + eps) div[i] = 1
            else if (s.h[i] >= highest && cvd[i] < cMax - eps) div[i] = -1

            val range = s.h[i] - s.l[i]
            val prevAtr = max(atr[i - 1], 1e-12)
            if (range > 0.0 && volZ[i] >= 1.0 && range <= 1.2 * prevAtr) {
                val loc = (s.c[i] - s.l[i]) / range
                val lowerWick = (min(s.o[i], s.c[i]) - s.l[i]) / range
                val upperWick = (s.h[i] - max(s.o[i], s.c[i])) / range
                if (real) {
                    if (aggr[i] <= -0.15 && loc >= 0.5) { absorb[i] = 1; score[i] = volZ[i] * (0.5 + abs(aggr[i])) }
                    else if (aggr[i] >= 0.15 && loc <= 0.5) { absorb[i] = -1; score[i] = volZ[i] * (0.5 + abs(aggr[i])) }
                } else {
                    if (lowerWick >= 0.4 && loc >= 0.5) { absorb[i] = 1; score[i] = volZ[i] * lowerWick }
                    else if (upperWick >= 0.4 && loc <= 0.5) { absorb[i] = -1; score[i] = volZ[i] * upperWick }
                }
            }
        }
        return OrderFlow(!real, delta, aggr, cvd, deltaZ, volZ, div, absorb, score, run)
    }
}
