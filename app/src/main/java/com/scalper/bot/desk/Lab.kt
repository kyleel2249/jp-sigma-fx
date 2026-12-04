package com.scalper.bot.desk

import com.scalper.bot.strategy.BacktestConfig
import com.scalper.bot.strategy.BacktestResult
import com.scalper.bot.strategy.Indicators
import com.scalper.bot.strategy.Series
import com.scalper.bot.strategy.TradeRecord
import com.scalper.bot.desk.intel.Resampler
import com.scalper.bot.trading.ProfitLockExit
import java.util.Locale
import kotlin.math.max
import kotlin.math.sqrt

/**
 * Everything a trade costs in the lab. Funding is charged per 8-hour boundary the position stays open. Latency is modelled as
 * extra adverse slippage: the average absolute bar move scaled by the square root of (latency / bar length), a random-walk
 * approximation. All of these are assumptions to stress strategies with, not measured exchange data.
 */
data class CostModel(
    val feePctPerSide: Double = 0.06,
    val slippagePct: Double = 0.02,
    val fundingPctPer8h: Double = 0.0,
    /** false: funding costs both sides (conservative). true: positive funding is paid by longs and received by shorts. */
    val signedFunding: Boolean = false,
    val latencyMs: Long = 0L,
    val warmupBars: Int = 60
) {
    companion object {
        fun of(cfg: BacktestConfig) = CostModel(cfg.feePctPerSide, cfg.slippagePct, warmupBars = cfg.warmupBars)
        const val FUNDING_MS = 8 * 3_600_000L
    }
}

/**
 * Same conventions as the app's Backtester: next-bar-open entry, costs both sides, and the live exit model
 * ([ProfitLockExit]): no entry stop-loss, a profit-lock trailing stop, take-profit, time limit or simulated liquidation.
 */
object DeskBacktester {
    fun run(
        s: Series,
        signal: (Int) -> Int,
        p: StyleParams,
        cfg: BacktestConfig = BacktestConfig(),
        from: Int = 0,
        to: Int = s.size,
        costs: CostModel = CostModel.of(cfg)
    ): BacktestResult {
        val end = minOf(to, s.size)
        var i = max(from, costs.warmupBars)
        val pcts = ArrayList<Double>()
        val records = ArrayList<TradeRecord>()
        val slip = costs.slippagePct / 100.0
        val atr = Indicators.atr(s.h, s.l, s.c, 14)
        var latency = 0.0
        if (costs.latencyMs > 0L && end > 2) {
            var moves = 0.0
            for (k in 1 until end) moves += Math.abs(s.c[k] / s.c[k - 1] - 1.0)
            val bar = Resampler.barMs(s).toDouble()
            latency = sqrt(minOf(costs.latencyMs / bar, 1.0)) * (moves / (end - 1))
        }
        while (i < end - 1) {
            val sig = signal(i)
            if (sig == 0) {
                i++
                continue
            }
            val entryIdx = i + 1
            val entry = s.o[entryIdx] * (1 + sig * (slip + latency))
            val trade = ProfitLockExit.Trade(sig, entry, entry * p.slPct / 100.0, entry * (1 + sig * p.tpPct / 100.0), cfg.leverage)
            var exit = Double.NaN
            var reason = "END"
            var j = entryIdx
            var bars = 0
            while (j < end) {
                bars++
                val hit = trade.check(s.o[j], s.h[j], s.l[j])
                if (hit != null) { exit = hit.price; reason = hit.reason; break }
                if (bars >= p.maxBars) { exit = s.c[j]; reason = ProfitLockExit.REASON_TIME; break }
                trade.advance(s.c[j], atr[j])
                j++
            }
            if (exit.isNaN()) {
                exit = s.c[end - 1]
                j = end - 1
            }
            val exitAdj = exit * (1 - sig * slip)
            var pct = sig * (exitAdj / entry - 1.0) * 100.0 - 2 * costs.feePctPerSide
            if (costs.fundingPctPer8h != 0.0) {
                val crossings = Math.floorDiv(s.t[j], CostModel.FUNDING_MS) - Math.floorDiv(s.t[entryIdx], CostModel.FUNDING_MS)
                pct -= crossings * costs.fundingPctPer8h * (if (costs.signedFunding) sig else 1)
            }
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
    val minRetention: Double = 0.5,
    /** Costs applied to every design, validation and sealed run. */
    val costs: CostModel = CostModel()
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
            val design = DeskBacktester.run(s, signal, params, from = 0, to = designEnd, costs = cfg.costs)
            if (design.trades >= cfg.minDesignTrades && design.profitFactor > 1.0 && design.netPct > 0.0) {
                val validation = DeskBacktester.run(s, signal, params, from = designEnd, to = validationEnd, costs = cfg.costs)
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
        val sealed = DeskBacktester.run(s, signal, best.params, from = validationEnd, to = n, costs = cfg.costs)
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
