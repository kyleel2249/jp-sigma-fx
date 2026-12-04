package com.scalper.bot.strategy

import com.scalper.bot.trading.EntryStopPolicy
import kotlin.math.max

data class BacktestConfig(
    val feePctPerSide: Double = 0.06,   // taker-like fee
    val slippagePct: Double = 0.02,
    val warmupBars: Int = 60,
    /** Account leverage used only to simulate exchange liquidation, the hard floor now that entries carry no stop-loss. */
    val leverage: Int = 20
)

/** One simulated trade, kept so the Critic can point at the exact losers. */
data class TradeRecord(
    val entryIdx: Int,
    val exitIdx: Int,
    val side: Int,            // +1 long, -1 short
    val pct: Double,          // net % after costs
    val exitReason: String    // TP | TRAIL (profit-lock trailing stop) | LIQ | TIME | END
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
     *
     * Exit model mirrors live/Demo execution ([com.scalper.bot.trading.EntryStopPolicy]): NO stop-loss at entry.
     * spec.slPct is only the R reference. A profit-lock stop arms at break-even + fee buffer once the close has reached
     * 0.5R, trails by max(1.5 ATR, 0.15%) from 1R, and only tightens. Adverse exits are otherwise only TIME or a
     * simulated liquidation at 100/leverage %. Within a bar, the armed stop and liquidation are checked before the
     * target (conservative); the trailing stop is updated from the bar's close, so it never uses the same bar's future.
     */
    fun run(s: Series, spec: StrategySpec, cfg: BacktestConfig = BacktestConfig(), from: Int = 0, to: Int = s.size): BacktestResult {
        val cs = CompiledStrategy(spec, s)
        val end = minOf(to, s.size)
        var i = max(from, cfg.warmupBars)
        val pcts = ArrayList<Double>()
        val records = ArrayList<TradeRecord>()
        val slip = cfg.slippagePct / 100.0
        val atr = Indicators.atr(s.h, s.l, s.c, 14)
        val liqMove = 1.0 / cfg.leverage.coerceIn(1, 125)
        while (i < end - 1) {
            val sig = cs.signalAt(i)
            if (sig == 0) { i++; continue }
            val entryIdx = i + 1
            val entry = s.o[entryIdx] * (1 + sig * slip)
            val risk = entry * spec.slPct / 100.0
            val tp = entry * (1 + sig * spec.tpPct / 100.0)
            val liq = entry * (1 - sig * liqMove)
            val breakEven = entry * (1 + sig * EntryStopPolicy.FEE_BUFFER_PCT / 100.0)
            var stop = Double.NaN          // no stop until it can lock profit
            var best = entry
            var exit = Double.NaN
            var reason = "END"
            var j = entryIdx
            var bars = 0
            while (j < end) {
                bars++
                val armed = !stop.isNaN()
                val hitStop = armed && (if (sig > 0) s.l[j] <= stop else s.h[j] >= stop)
                val hitLiq = if (sig > 0) s.l[j] <= liq else s.h[j] >= liq
                val hitTp = if (sig > 0) s.h[j] >= tp else s.l[j] <= tp
                if (hitStop) { exit = if (sig > 0) minOf(stop, s.o[j]) else maxOf(stop, s.o[j]); reason = "TRAIL"; break }
                if (hitLiq) { exit = liq; reason = "LIQ"; break }
                if (hitTp) { exit = tp; reason = "TP"; break }
                if (bars >= spec.maxBars) { exit = s.c[j]; reason = "TIME"; break }
                // Update the profit-lock trailing stop from this bar's close (used from the next bar on).
                val close = s.c[j]
                best = if (sig > 0) maxOf(best, close) else minOf(best, close)
                val r = if (risk > 0.0) sig * (best - entry) / risk else 0.0
                var candidate = Double.NaN
                if (r >= EntryStopPolicy.BREAK_EVEN_AT_R) candidate = breakEven
                if (r >= EntryStopPolicy.TRAIL_AT_R) {
                    val a = atr[j].takeIf { it.isFinite() && it > 0.0 } ?: 0.0
                    val dist = maxOf(a * EntryStopPolicy.ATR_MULTIPLE, close * EntryStopPolicy.MIN_TRAIL_DISTANCE_PCT / 100.0)
                    val trail = close - sig * dist
                    candidate = if (candidate.isNaN()) trail else if (sig > 0) maxOf(candidate, trail) else minOf(candidate, trail)
                }
                if (!candidate.isNaN()) {
                    candidate = if (sig > 0) minOf(candidate, close * 0.9995) else maxOf(candidate, close * 1.0005)
                    if (EntryStopPolicy.isProfitLock(if (sig > 0) "LONG" else "SHORT", entry, candidate)) {
                        stop = if (stop.isNaN()) candidate else if (sig > 0) maxOf(stop, candidate) else minOf(stop, candidate)
                    }
                }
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
