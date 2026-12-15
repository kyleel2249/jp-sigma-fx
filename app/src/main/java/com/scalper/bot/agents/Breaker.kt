package com.scalper.bot.agents

import com.scalper.bot.strategy.BacktestConfig
import com.scalper.bot.strategy.BacktestResult
import com.scalper.bot.strategy.Backtester
import com.scalper.bot.strategy.Series
import com.scalper.bot.strategy.StrategySpec
import com.scalper.bot.trading.Finding
import com.scalper.bot.trading.FindingKind
import kotlin.math.max
import kotlin.math.sqrt

data class BreakerVerdict(
    val passed: Boolean,
    val sealedBars: Int,
    val sealed2x: BacktestResult,
    val worstVolatility: BacktestResult?,
    val worstDrawdown: BacktestResult?,
    val reasons: List<String>,
    /** The same reasons with the numbers behind them, split into thin data and measured failure. */
    val findings: List<Finding> = emptyList()
)

/**
 * Tries to break a strategy on the SEALED slice (20-30% of the data nobody designed on) with double fees and
 * double slippage, including the most volatile and the steepest-falling windows inside that slice.
 */
object Breaker {
    fun stress(cfg: BacktestConfig) = cfg.copy(feePctPerSide = cfg.feePctPerSide * 2, slippagePct = cfg.slippagePct * 2)

    /** Returns [from,to) of the most volatile window and of the window with the deepest price drawdown, within [sealedFrom, size). */
    fun worstWindows(s: Series, sealedFrom: Int): Pair<IntRange?, IntRange?> {
        val len = s.size - sealedFrom
        if (len < 30) return null to null
        val w = max(30, len / 2)
        val step = max(5, w / 5)
        var bestVol = -1.0; var volWin: IntRange? = null
        var bestDd = -1.0; var ddWin: IntRange? = null
        var a = sealedFrom
        while (a + w <= s.size) {
            val b = a + w
            var sum = 0.0; var sumSq = 0.0; var cnt = 0
            var peak = s.c[a]; var dd = 0.0
            for (k in a + 1 until b) {
                val r = s.c[k] / s.c[k - 1] - 1.0
                sum += r; sumSq += r * r; cnt++
                peak = max(peak, s.c[k])
                dd = max(dd, (peak - s.c[k]) / peak * 100.0)
            }
            val mean = sum / cnt
            val vol = sqrt(max(0.0, sumSq / cnt - mean * mean))
            if (vol > bestVol) { bestVol = vol; volWin = a until b }
            if (dd > bestDd) { bestDd = dd; ddWin = a until b }
            a += step
        }
        return volWin to ddWin
    }

    fun test(full: Series, sealedFrom: Int, spec: StrategySpec, cfg: BacktestConfig, g: Gates): BreakerVerdict {
        val stressed = stress(cfg)
        val sealed = Backtester.run(full, spec, stressed, sealedFrom, full.size)
        val findings = ArrayList<Finding>()
        fun bad(filter: String, observed: Double, required: Double, detail: String, sample: Int = sealed.trades) {
            findings += Finding(filter, FindingKind.PERFORMANCE_FAILURE, observed, required, sample, detail)
        }
        val enough = sealed.trades >= g.minSealedTrades
        if (!enough) findings += Finding("sealed trade count", FindingKind.EVIDENCE_SHORTFALL, sealed.trades.toDouble(),
            g.minSealedTrades.toDouble(), sealed.trades, "inconclusive: ${sealed.trades} sealed trades (need ${g.minSealedTrades})")
        if (enough) {
            if (sealed.netPct <= 0.0) bad("sealed net at 2x costs", sealed.netPct, 0.0, "loses money on sealed data at 2x costs (net ${"%.2f".format(sealed.netPct)}%)")
            if (sealed.profitFactor < g.minPfSealed) bad("sealed profit factor", sealed.profitFactor, g.minPfSealed, "sealed PF ${"%.2f".format(sealed.profitFactor)} at 2x costs")
            if (sealed.maxDrawdownPct > g.maxDrawdownPct) bad("sealed drawdown", sealed.maxDrawdownPct, g.maxDrawdownPct, "sealed drawdown ${"%.2f".format(sealed.maxDrawdownPct)}% at 2x costs")
        }
        val (vw, dw) = worstWindows(full, sealedFrom)
        val vr = vw?.let { Backtester.run(full, spec, stressed, it.first, it.last + 1) }
        val dr = dw?.let { Backtester.run(full, spec, stressed, it.first, it.last + 1) }
        listOf("most volatile" to vr, "steepest drawdown" to dr).forEach { (label, r) ->
            if (r != null && r.trades > 0) {
                // A losing window inside a sample too small to judge is noise; a drawdown beyond the limit is harm either way.
                if (enough && r.netPct < -g.worstWindowMaxLossPct) bad("$label window loss", -r.netPct, g.worstWindowMaxLossPct,
                    "$label window loses ${"%.2f".format(-r.netPct)}% at 2x costs", r.trades)
                if (r.maxDrawdownPct > g.maxDrawdownPct) bad("$label window drawdown", r.maxDrawdownPct, g.maxDrawdownPct,
                    "$label window drawdown ${"%.2f".format(r.maxDrawdownPct)}% at 2x costs", r.trades)
            }
        }
        val reasons = findings.map { it.detail }
        return BreakerVerdict(reasons.isEmpty(), full.size - sealedFrom, sealed, vr, dr, reasons, findings)
    }
}
