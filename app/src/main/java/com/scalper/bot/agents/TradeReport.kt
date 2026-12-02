package com.scalper.bot.agents

import java.util.Locale

/** A report written after EVERY closed trade: what happened, what the agents expected, and what was learned. */
data class TradeReport(
    val id: String,
    val atMs: Long,
    val symbol: String,
    val broker: String,
    val side: String,
    val strategyId: String?,
    val entryPrice: Double,
    val exitPrice: Double,
    val pnlPct: Double,
    val pnlUsd: Double,
    val exitReason: String,
    val dataMode: String,          // REAL | SIMULATED | NO_STRATEGY
    val panel: List<String>,       // what each independent analyst said at entry
    val expectedPf: Double?,       // sealed/design profit factor the strategy was approved with
    val notes: List<String>,
    val executionMode: String = "DEMO" // DEMO and LIVE are separate account ledgers
)

object TradeReporter {
    private fun f(d: Double, dp: Int = 2) = String.format(Locale.US, "%.${dp}f", d)

    fun build(
        id: String,
        nowMs: Long,
        symbol: String,
        broker: String,
        side: String,
        entryPrice: Double,
        exitPrice: Double,
        pnlPct: Double,
        pnlUsd: Double,
        exitReason: String,
        cycle: CycleReport?,
        strategyId: String?,
        book: StrategyBook,
        executionMode: String = "DEMO"
    ): TradeReport {
        val notes = mutableListOf<String>()
        val won = pnlUsd > 0.0
        notes += if (won) "Win: ${f(pnlPct, 3)}% ($exitReason)." else "Loss: ${f(pnlPct, 3)}% ($exitReason); loss was capped by the strategy's stop-loss."
        val expected = cycle?.chosen?.let { minOf(it.inSample.profitFactor, it.outOfSample.profitFactor) }
        if (cycle == null || strategyId == null) {
            notes += "No agent strategy was attached to this trade (no real candles), so there is no backtest to compare against."
        } else {
            expected?.let { notes += "Approved with backtest PF ${f(it)}; one trade cannot confirm or refute that." }
            val entry = book.get(strategyId)
            if (entry != null) {
                val r = com.scalper.bot.strategy.BacktestResult.of(entry.outcomes)
                notes += "Realised so far: ${r.trades} trades, PF ${f(r.profitFactor)}, net ${f(r.netPct)}%, status ${entry.status}."
            }
            if (!won) notes += "Critic: this loss is queued; the next cycle re-examines this strategy's exact losing trades and may rewrite one rule."
        }
        val used = strategyId?.let { book.get(it) }
        notes += when {
            used != null -> "Strategy used: ${RuleText.describe(used.spec)}"
            strategyId != null -> "Strategy used: $strategyId"
            else -> "Strategy used: manual order (no strategy)."
        }
        val panel = cycle?.panel?.notes?.map { "${it.agent}: ${it.stance}${if (it.veto) " (VETO)" else ""} - ${it.reasons.joinToString("; ").ifEmpty { "no objections" }}" } ?: emptyList()
        val mode = when {
            cycle == null -> "NO_STRATEGY"
            else -> cycle.dataLabel
        }
        return TradeReport(id, nowMs, symbol, broker, side, strategyId, entryPrice, exitPrice, pnlPct, pnlUsd, exitReason, mode, panel, expected, notes, executionMode.uppercase())
    }
}
