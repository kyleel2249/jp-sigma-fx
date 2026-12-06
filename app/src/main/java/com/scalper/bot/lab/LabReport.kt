package com.scalper.bot.lab

import com.scalper.bot.trading.ForwardComparison
import java.time.Instant
import java.util.Locale

/** One forward test: the strategy, when it started, what testing promised and the trades it has made since. */
data class ForwardEntry(
    val target: LabTarget,
    val startMs: Long,
    val expectation: com.scalper.bot.trading.Expectation?,
    val trades: List<LabTrade>
)

data class ForwardView(val entry: ForwardEntry, val comparison: ForwardComparison)

/** Text for the screen and for the session PDF. Pure Kotlin. */
object LabReport {
    private fun f(v: Double, dp: Int = 2) = String.format(Locale.US, "%.${dp}f", v)
    fun time(ms: Long): String = Instant.ofEpochMilli(ms).toString().replace('T', ' ').take(16) + " UTC"

    fun headline(r: LabResult): String = r.metrics.describe()

    fun detail(r: LabResult): List<String> {
        val m = r.metrics
        val lines = ArrayList<String>()
        lines += "History: ${r.bars} candles, ${time(r.firstMs)} to ${time(r.lastMs)}. Costs: 0.06% fee per side, 0.03% slippage and half-spread per fill."
        lines += "All trades: ${m.describe()}"
        lines += "Avg win ${String.format(Locale.US, "%+.3f", m.avgWinPct)}%, avg loss ${String.format(Locale.US, "%+.3f", m.avgLossPct)}%, payoff ${m.payoff?.let { f(it) } ?: "-"}, " +
            "Sharpe per trade ${f(m.sharpe)}, Sortino ${f(m.sortino)}, recovery ${m.recoveryFactor?.let { f(it) } ?: "-"}, worst loss streak ${m.maxLossStreak}"
        lines += "Out-of-sample (last 40% of the history, not used to choose it): ${r.outOfSample.describe()}"
        r.folds.forEach { lines += "Walk-forward stretch ${it.index}: ${it.metrics.describe()}" }
        r.monteCarlo?.let {
            lines += "Monte Carlo (${it.runs} resamples): ${(it.probProfit * 100).toInt()}% profitable, median net ${String.format(Locale.US, "%+.2f", it.medianNetPct)}%, " +
                "worst 5% net ${String.format(Locale.US, "%+.2f", it.p5NetPct)}%, 95th percentile drawdown ${f(it.p95DrawdownPct)}%, ruin risk ${(it.ruinProb * 100).toInt()}%"
        }
        lines += "Cost stress: net ${String.format(Locale.US, "%+.2f", r.stress15Net)}% at 1.5x costs, ${String.format(Locale.US, "%+.2f", r.stress2Net)}% at 2x costs"
        r.byRegime.toSortedMap().forEach { (k, v) -> lines += "Market ${k.lowercase(Locale.US).replace('_', ' ')}: ${v.describe()}" }
        r.bySession.toSortedMap().forEach { (k, v) -> lines += "Session $k: ${v.describe()}" }
        r.assessment.passed.forEach { lines += "Passed: $it" }
        r.assessment.unmet.forEach { lines += "Unmet: $it" }
        return lines
    }

    fun marketLine(v: MarketView): String =
        "${v.symbol}: market ${v.regime.lowercase(Locale.US).replace('_', ' ')}, volatility (ATR) ${f(v.atrPct)}%, 24h move ${String.format(Locale.US, "%+.2f", v.moveDayPct)}%" +
            if (v.bestNow.isEmpty()) "; no strategy has proven itself in this kind of market yet" else "; earning in this market: ${v.bestNow.joinToString(", ")}"

    fun forwardLine(v: ForwardView): String =
        "${v.entry.target.label} ${v.entry.target.symbol} ${v.entry.target.interval}, started ${time(v.entry.startMs)}: ${v.comparison.state.name.lowercase(Locale.US).replace('_', ' ')} - ${v.comparison.message}"

    /** The whole lab as text lines, for the end-of-session PDF. */
    fun full(results: List<LabResult>, markets: List<MarketView>, forward: List<ForwardView>): List<String> {
        val lines = ArrayList<String>()
        if (results.isEmpty()) {
            lines += "No backtest has been run since the app started. Open Backtesting and Forward Testing and run one."
        } else {
            lines += "Backtest finished ${time(results.maxOf { it.atMs })}: ${results.size} strategy tests."
            LabVerdict.values().forEach { v ->
                lines += "${v.label}: ${results.count { it.assessment.verdict == v }}"
            }
            lines += ""
            lines += "MARKET EVALUATION"
            markets.forEach { lines += marketLine(it) }
            lines += ""
            lines += "ESTABLISHED PROFITABLE STRATEGIES AND PROMISING CANDIDATES"
            results.filter { it.assessment.verdict == LabVerdict.PROFITABLE || it.assessment.verdict == LabVerdict.PROMISING }.forEach { r ->
                lines += ""
                lines += "${r.assessment.verdict.label}: ${r.target.label} ${r.target.symbol} ${r.target.interval}"
                detail(r).forEach { lines += "  $it" }
            }
            lines += ""
            lines += "OTHER STRATEGIES"
            results.filter { it.assessment.verdict == LabVerdict.INSUFFICIENT || it.assessment.verdict == LabVerdict.REJECTED }.forEach { r ->
                lines += "${r.assessment.verdict.label}: ${r.target.label} ${r.target.symbol} ${r.target.interval}: ${headline(r)}${r.assessment.unmet.firstOrNull()?.let { " (first unmet: $it)" } ?: ""}"
            }
        }
        lines += ""
        lines += "FORWARD TESTS (${forward.size})"
        if (forward.isEmpty()) lines += "No forward test is running." else forward.forEach { lines += forwardLine(it) }
        return lines
    }
}
