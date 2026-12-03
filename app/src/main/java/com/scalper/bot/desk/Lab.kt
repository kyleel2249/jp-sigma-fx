package com.scalper.bot.desk

import com.scalper.bot.strategy.BacktestConfig
import com.scalper.bot.strategy.BacktestResult
import com.scalper.bot.strategy.Series
import com.scalper.bot.strategy.TradeRecord
import java.util.Locale
import kotlin.math.max

/** Same conventions as the app's Backtester: next-bar-open entry, costs both sides, stop assumed first when a bar touches both. */
object DeskBacktester {
    fun run(
        s: Series,
        signal: (Int) -> Int,
        p: StyleParams,
        cfg: BacktestConfig = BacktestConfig(),
        from: Int = 0,
        to: Int = s.size
    ): BacktestResult {
        val end = minOf(to, s.size)
        var i = max(from, cfg.warmupBars)
        val pcts = ArrayList<Double>()
        val records = ArrayList<TradeRecord>()
        val slip = cfg.slippagePct / 100.0
        while (i < end - 1) {
            val sig = signal(i)
            if (sig == 0) {
                i++
                continue
            }
            val entryIdx = i + 1
            val entry = s.o[entryIdx] * (1 + sig * slip)
            val sl = entry * (1 - sig * p.slPct / 100.0)
            val tp = entry * (1 + sig * p.tpPct / 100.0)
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
                if (bars >= p.maxBars) { exit = s.c[j]; reason = "TIME"; break }
                j++
            }
            if (exit.isNaN()) {
                exit = s.c[end - 1]
                j = end - 1
            }
            val exitAdj = exit * (1 - sig * slip)
            val pct = sig * (exitAdj / entry - 1.0) * 100.0 - 2 * cfg.feePctPerSide
            pcts += pct
            records += TradeRecord(entryIdx, j, sig, pct, reason)
            i = j + 1
        }
        return BacktestResult.of(pcts, records)
    }
}

data class LabConfig(
    val candidates: Int = 48,
    /** Fraction of history used to design (search) parameters. */
    val designEnd: Double = 0.6,
    /** End of the validation slice used to choose between finalists; the rest is the sealed test, looked at once. */
    val validationEnd: Double = 0.8,
    val minBars: Int = 400,
    val minDesignTrades: Int = 20,
    val finalists: Int = 3,
    val minSealedTrades: Int = 8,
    val minSealedPf: Double = 1.15,
    /** The sealed profit factor must keep at least this share of the design profit factor, or the edge is treated as overfit. */
    val minRetention: Double = 0.5
)

data class ResearchResult(
    val agentId: String,
    val style: AgentStyle,
    val tried: Int,
    val qualified: Int,
    val chosen: StyleParams?,
    val design: BacktestResult?,
    val validation: BacktestResult?,
    val sealed: BacktestResult?,
    val promoted: Boolean,
    val verdict: String
)

/**
 * Independent research for one agent: it searches only its own parameter space with its own seeded random stream.
 * Selection never sees the sealed slice; only the single chosen finalist is tested on it, so a promotion is an honest
 * out-of-sample result (still a backtest: promotion leads to probation, not to live trading).
 */
object AgentLab {
    fun research(agentId: String, style: AgentStyle, s: Series, seed: Long, cfg: LabConfig = LabConfig()): ResearchResult {
        val n = s.size
        if (n < cfg.minBars) {
            return ResearchResult(agentId, style, 0, 0, null, null, null, null, false, "Not enough history: needs ${cfg.minBars} candles, have $n")
        }
        val designEnd = (n * cfg.designEnd).toInt()
        val validationEnd = (n * cfg.validationEnd).toInt()
        val random = java.util.Random(seed xor agentId.hashCode().toLong())
        val qualified = ArrayList<Candidate>()
        repeat(cfg.candidates) {
            val params = style.range.sample(random)
            val signal = StyleSignals.build(style, s, params)
            val design = DeskBacktester.run(s, signal, params, from = 0, to = designEnd)
            if (design.trades >= cfg.minDesignTrades && design.profitFactor > 1.0 && design.netPct > 0.0) {
                val validation = DeskBacktester.run(s, signal, params, from = designEnd, to = validationEnd)
                qualified += Candidate(params, design, validation)
            }
        }
        if (qualified.isEmpty()) {
            return ResearchResult(agentId, style, cfg.candidates, 0, null, null, null, null, false, "None of ${cfg.candidates} variants had a positive design edge with enough trades")
        }
        val best = qualified.sortedByDescending { it.design.profitFactor }.take(cfg.finalists)
            .filter { it.validation.trades >= cfg.minSealedTrades / 2 && it.validation.profitFactor > 1.0 }
            .maxByOrNull { minOf(it.design.profitFactor, it.validation.profitFactor) }
            ?: return ResearchResult(agentId, style, cfg.candidates, qualified.size, null, null, null, null, false, "${qualified.size} variants showed a design edge but none held up on validation data")

        val signal = StyleSignals.build(style, s, best.params)
        val sealed = DeskBacktester.run(s, signal, best.params, from = validationEnd, to = n)
        val retention = if (best.design.profitFactor > 0.0) sealed.profitFactor / best.design.profitFactor else 0.0
        val promoted = sealed.trades >= cfg.minSealedTrades && sealed.profitFactor >= cfg.minSealedPf &&
            retention >= cfg.minRetention && sealed.netPct > 0.0
        val verdict = if (promoted) {
            "Promoted to probation: sealed test PF ${f(sealed.profitFactor)} over ${sealed.trades} trades (design PF ${f(best.design.profitFactor)})"
        } else {
            "Rejected on the sealed test: PF ${f(sealed.profitFactor)} over ${sealed.trades} trades (design PF ${f(best.design.profitFactor)}, needs PF >= ${f(cfg.minSealedPf)}, ${cfg.minSealedTrades}+ trades and ${f(cfg.minRetention * 100.0)}% retention)"
        }
        return ResearchResult(agentId, style, cfg.candidates, qualified.size, if (promoted) best.params else null, best.design, best.validation, sealed, promoted, verdict)
    }

    private class Candidate(val params: StyleParams, val design: BacktestResult, val validation: BacktestResult)

    private fun f(d: Double) = String.format(Locale.US, "%.2f", d)
}
