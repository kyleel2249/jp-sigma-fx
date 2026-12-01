package com.scalper.bot.strategy

import kotlin.math.max

data class BacktestConfig(
    val feePctPerSide: Double = 0.06,   // taker-like fee
    val slippagePct: Double = 0.02,
    val warmupBars: Int = 60
)

/** One simulated trade, kept so the Critic can point at the exact losers. */
data class TradeRecord(
    val entryIdx: Int,
    val exitIdx: Int,
    val side: Int,            // +1 long, -1 short
    val pct: Double,          // net % after costs
    val exitReason: String    // TP | SL | TIME | END
)

data class BacktestResult(
    val trades: Int,
    val winRate: Double,
    val netPct: Double,          // sum of per-trade % returns after costs (unleveraged)
    val profitFactor: Double,
    val maxDrawdownPct: Double,  // on cumulative per-trade % curve
    val tradePcts: List<Double>,
    val records: List<TradeRecord> = emptyList()
) {
    companion object {
        fun of(p: List<Double>, records: List<TradeRecord> = emptyList()): BacktestResult {
            val wins = p.filter { it > 0 }
            val grossW = wins.sum()
            val grossL = -p.filter { it < 0 }.sum()
            var cum = 0.0
            var peak = 0.0
            var dd = 0.0
            for (x in p) {
                cum += x
                peak = max(peak, cum)
                dd = max(dd, peak - cum)
            }
            val pf = when {
                grossL > 0 -> grossW / grossL
                grossW > 0 -> 99.0
                else -> 0.0
            }
            return BacktestResult(p.size, if (p.isEmpty()) 0.0 else wins.size.toDouble() / p.size, p.sum(), pf, dd, p, records)
        }
    }
}

object Backtester {
    /**
     * Next-bar-open entries (no look-ahead), one position at a time, costs on both sides.
     * If a bar touches both stop and target, the STOP is assumed to hit first (conservative).
     */
    fun run(s: Series, spec: StrategySpec, cfg: BacktestConfig = BacktestConfig(), from: Int = 0, to: Int = s.size): BacktestResult {
        val cs = CompiledStrategy(spec, s)
        val end = minOf(to, s.size)
        var i = max(from, cfg.warmupBars)
        val pcts = ArrayList<Double>()
        val records = ArrayList<TradeRecord>()
        val slip = cfg.slippagePct / 100.0
        while (i < end - 1) {
            val sig = cs.signalAt(i)
            if (sig == 0) { i++; continue }
            val entryIdx = i + 1
            val entry = s.o[entryIdx] * (1 + sig * slip)
            val sl = entry * (1 - sig * spec.slPct / 100.0)
            val tp = entry * (1 + sig * spec.tpPct / 100.0)
            var exit = Double.NaN
            var reason = "END"
            var j = entryIdx
            var bars = 0
            while (j < end) {
                bars++
                val hitSl = if (sig > 0) s.l[j] <= sl else s.h[j] >= sl
                val hitTp = if (sig > 0) s.h[j] >= tp else s.l[j] <= tp
                if (hitSl) { exit = sl; reason = "SL"; break }
                if (hitTp) { exit = tp; reason = "TP"; break }
                if (bars >= spec.maxBars) { exit = s.c[j]; reason = "TIME"; break }
                j++
            }
            if (exit.isNaN()) { exit = s.c[end - 1]; j = end - 1 }
            val exitAdj = exit * (1 - sig * slip)
            val pct = sig * (exitAdj / entry - 1.0) * 100.0 - 2 * cfg.feePctPerSide
            pcts += pct
            records += TradeRecord(entryIdx, j, sig, pct, reason)
            i = j + 1
        }
        return BacktestResult.of(pcts, records)
    }
}
