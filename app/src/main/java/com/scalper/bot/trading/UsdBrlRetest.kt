package com.scalper.bot.trading

import java.util.Calendar
import java.util.TimeZone
import kotlin.math.abs

/**
 * Independent evidence for USDBRL, the one pair that carries emerging-market costs, gap risk and a short trading day.
 * Everything here is pure: it reads a finished [ForexBacktestReport] and never places an order or promotes a strategy.
 *
 * It adds four things the plain backtest report does not show:
 *  - a cost ladder (what the same trades earn at 0.18%, 0.40%, 0.60% and 0.80% round trip) and the break-even cost;
 *  - chronological folds, so one lucky stretch cannot carry the result;
 *  - a bootstrap interval, drawdown risk and probabilistic Sharpe from [BacktestEvidence];
 *  - an explicit verdict that can never be better than "needs a forward test".
 */
object UsdBrlRetest {
    const val CFD_PAIR = "USDBRL"
    /** The Bitget USDT perpetual for the same market; its public history is the fallback when the CFD feed is empty. */
    const val PERPETUAL = "USDBRLUSDT"
    const val MIN_TRADES = 30
    const val FOLDS = 4
    const val MIN_FOLD_TRADES = 3
    val COST_LADDER_PCT = listOf(0.18, 0.40, 0.60, 0.80)
    /** Actual modeled USDBRL round-trip transaction cost; not a multiplier or stress overlay. */
    const val ROUND_TRIP_COST_PCT = ForexBacktester.USDBRL_ROUND_TRIP_COST_PCT

    /**
     * Entry window in UTC minutes of the day, Monday to Friday. It follows the Bitget catalogue trade time for USDBRL.s
     * (15:31-22:58 server time at UTC+2, which is 13:31-20:58 UTC). A venue can change it, so it is a research default
     * and is shown in the report notes, not a claim about the live schedule.
     */
    const val WINDOW_OPEN_MIN = 13 * 60 + 31
    const val WINDOW_CLOSE_MIN = 20 * 60 + 58

    fun isUsdBrl(symbol: String): Boolean {
        val s = symbol.trim().uppercase().substringBefore('.')
        return s == CFD_PAIR || s == PERPETUAL
    }

    /** True when an entry at [epochMs] falls inside the research window on a weekday (UTC). */
    fun windowOpen(epochMs: Long): Boolean {
        val c = Calendar.getInstance(TimeZone.getTimeZone("UTC")).apply { timeInMillis = epochMs }
        val dow = c.get(Calendar.DAY_OF_WEEK)
        if (dow == Calendar.SATURDAY || dow == Calendar.SUNDAY) return false
        val minute = c.get(Calendar.HOUR_OF_DAY) * 60 + c.get(Calendar.MINUTE)
        return minute in WINDOW_OPEN_MIN..WINDOW_CLOSE_MIN
    }

    data class CostPoint(val costPct: Double, val expectancyPct: Double, val profitFactor: Double, val netPct: Double)
    data class Fold(val index: Int, val trades: Int, val netPct: Double)

    data class Evidence(
        val source: String,
        val trades: Int,
        val coverageDays: Double,
        val costLadder: List<CostPoint>,
        val breakEvenCostPct: Double,
        val folds: List<Fold>,
        val positiveFolds: Int,
        val interval: MeanInterval?,
        val risk: DrawdownRisk?,
        val probabilisticSharpe: Double?,
        val verdict: String,
        val reasons: List<String>
    )

    /** Net result of the same trades at another round-trip cost (gross is before costs). */
    fun costPoint(trades: List<ForexBacktestTrade>, costPct: Double): CostPoint {
        val net = trades.map { it.grossPct - costPct }
        val gains = net.filter { it > 0.0 }.sum()
        val losses = -net.filter { it < 0.0 }.sum()
        val pf = if (losses > 0.0) gains / losses else if (gains > 0.0) Double.POSITIVE_INFINITY else 0.0
        return CostPoint(costPct, if (net.isEmpty()) 0.0 else net.average(), pf, net.sum())
    }

    /** Equal time slices from the first to the last trade; slices with no trades count as not positive. */
    fun folds(trades: List<ForexBacktestTrade>, costPct: Double, count: Int = FOLDS): List<Fold> {
        if (trades.isEmpty()) return List(count) { Fold(it, 0, 0.0) }
        val first = trades.minOf { it.entryAt }
        val span = (trades.maxOf { it.entryAt } - first).coerceAtLeast(1L)
        val groups = trades.groupBy { ((it.entryAt - first) * count / (span + 1)).toInt().coerceIn(0, count - 1) }
        return List(count) { k -> groups[k].orEmpty().let { g -> Fold(k, g.size, g.sumOf { it.grossPct - costPct }) } }
    }

    fun assess(report: ForexBacktestReport, source: String): Evidence {
        val trades = report.trades
        val ladder = COST_LADDER_PCT.map { costPoint(trades, it) }
        val grossMean = if (trades.isEmpty()) 0.0 else trades.map { it.grossPct }.average()
        val slices = folds(trades, report.roundTripCostPct)
        val net = trades.map { it.grossPct - report.roundTripCostPct }
        val interval = BacktestEvidence.meanInterval(net)
        val risk = BacktestEvidence.drawdownRisk(net)
        val psr = BacktestEvidence.probabilisticSharpe(net)
        val days = if (report.lastBarAt > report.firstBarAt) (report.lastBarAt - report.firstBarAt) / 86_400_000.0 else 0.0
        val positive = slices.count { it.trades >= MIN_FOLD_TRADES && it.netPct > 0.0 }
        val actualCostPoint = ladder.first { abs(it.costPct - report.roundTripCostPct) < 1e-9 }
        val reasons = ArrayList<String>()
        val verdict = when {
            report.status == "DATA_UNAVAILABLE" || (trades.isEmpty() && report.m5Bars == 0) -> {
                reasons += "no usable candle history was returned; nothing was simulated"
                "DATA_UNAVAILABLE"
            }
            trades.size < MIN_TRADES -> {
                reasons += "${trades.size} trades, ${MIN_TRADES} needed before a verdict means anything"
                "INSUFFICIENT_SAMPLE"
            }
            else -> {
                if (actualCostPoint.expectancyPct <= 0.0) reasons += "average trade is not positive after modeled round-trip costs of ${report.roundTripCostPct}%"
                if (interval != null && interval.lowPct <= 0.0) reasons += "90% range for the average trade includes zero or less"
                if (positive < (FOLDS + 1) / 2) reasons += "only $positive of $FOLDS time slices were profitable with at least $MIN_FOLD_TRADES trades"
                if (risk != null && risk.profitableShare < 0.6) reasons += "only ${"%.0f".format(risk.profitableShare * 100)}% of reshuffled trade orders end profitable"
                if (reasons.isEmpty()) "PASSES_RETEST_REQUIRES_FORWARD_TEST" else "FAILS_RETEST"
            }
        }
        return Evidence(source, trades.size, days, ladder, grossMean, slices, positive, interval, risk, psr, verdict, reasons)
    }

    /** Plain lines for the report notes; they never claim more than "requires forward test". */
    fun lines(e: Evidence): List<String> {
        val out = ArrayList<String>()
        out += "USDBRL retest [${e.verdict}] source: ${e.source}; ${e.trades} trades over ${"%.1f".format(e.coverageDays)} days."
        out += "Cost ladder (avg net per trade): " + e.costLadder.joinToString(", ") { "${"%.2f".format(it.costPct)}% -> ${"%+.3f".format(it.expectancyPct)}%" } +
            "; break-even round-trip cost ${"%.3f".format(e.breakEvenCostPct)}%."
        out += "Time slices (${FOLDS}): " + e.folds.joinToString(", ") { "${it.trades}t ${"%+.2f".format(it.netPct)}%" } + "; profitable ${e.positiveFolds}."
        e.interval?.let { out += "90% range for the average trade at modeled round-trip cost: ${"%.3f".format(it.lowPct)}% to ${"%.3f".format(it.highPct)}%." }
        e.risk?.let { out += "Reshuffled-order drawdown: median ${"%.2f".format(it.medianDrawdownPct)}%, bad case ${"%.2f".format(it.badDrawdownPct)}%; ${"%.0f".format(it.profitableShare * 100)}% end profitable." }
        e.probabilisticSharpe?.let { out += "Probability the true Sharpe is above zero: ${"%.0f".format(it * 100)}%." }
        out += e.reasons.map { "Reason: $it" }
        out += "Entry window used: 13:31-20:58 UTC, Monday to Friday (research default from the venue catalogue trade time)."
        out += "A retest never promotes a strategy: a Demo forward sample is still required."
        return out
    }
}
