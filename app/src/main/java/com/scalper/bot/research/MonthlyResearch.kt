package com.scalper.bot.research

import com.scalper.bot.lab.LabEngine
import java.time.YearMonth
import java.util.Locale
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.sqrt
import kotlin.random.Random

enum class MonthlyRuleKind { MOMENTUM, SMA_TREND, SMA_REVERSION }

data class MonthlyRule(val kind: MonthlyRuleKind, val lookback: Int) {
    val label: String get() = "${kind.name.lowercase(Locale.US).replace('_', ' ')} $lookback"
}

data class MonthlyStats(val months: Int, val annualPct: Double, val sharpe: Double, val maxDrawdownPct: Double)

data class MonthlyForecast(
    val month: YearMonth, val expected: Double, val low80: Double, val high80: Double,
    /** Out-of-sample error of the model divided by the error of "no change"; below 1 means it beat "no change". */
    val errorVsNoChange: Double
)

data class MonthlyContext(
    val last: MonthlyPoint, val vsTwelveMonthPct: Double,
    /** Share of all months, and of the last 120, that averaged below the latest month. */
    val percentileAll: Double, val percentileTenYears: Double,
    val annualVolPct: Double
)

data class MonthlyStudy(
    val context: MonthlyContext,
    /** Every rule over the whole history, best first. Chosen with hindsight: not evidence on its own. */
    val rules: List<Pair<MonthlyRule, MonthlyStats>>,
    /** The rule picked each month from the past only. */
    val walkForward: MonthlyStats,
    val recent: MonthlyStats,
    /** 90% block-bootstrap range of the walk-forward yearly return. */
    val range90: Pair<Double, Double>,
    val frozenRule: MonthlyRule,
    val forward: MonthlyStats,
    val forecast: MonthlyForecast
)

/**
 * Backtest, walk-forward, forward test and forecast on monthly averages.
 *
 * Averaging makes consecutive changes correlate even when daily prices are pure noise (Working, 1960), and an average
 * is not a price anyone can trade at. A position for the change from month i to i+1 therefore uses data only up to
 * month i-[SIGNAL_LAG]. Without that gap a one-month momentum rule looks profitable on random data.
 *
 * Results are context only. Nothing here places, approves or blocks a Demo or Live order.
 */
object MonthlyResearch {
    const val SIGNAL_LAG = 1
    /** Fee plus slippage and half-spread for one unit of position change, in percent. Interest carry is not modelled. */
    val COST_PCT_PER_UNIT = LabEngine.FEE_PCT_PER_SIDE + LabEngine.SLIPPAGE_PCT
    /** The last month known when these rules were fixed. */
    val FROZEN_AT: YearMonth = YearMonth.of(2026, 11)
    const val MIN_FORWARD_MONTHS = 12
    /** Returns skipped so that every rule is compared over the same months. */
    private const val WARMUP = 36
    /** Months of history required before walk-forward choosing starts. */
    private const val TRAIN = 120

    val RULES: List<MonthlyRule> =
        listOf(1, 3, 6, 12).map { MonthlyRule(MonthlyRuleKind.MOMENTUM, it) } +
            listOf(6, 10, 12).map { MonthlyRule(MonthlyRuleKind.SMA_TREND, it) } +
            listOf(12, 36).map { MonthlyRule(MonthlyRuleKind.SMA_REVERSION, it) }

    /** +1 long, -1 short or 0, using prices up to and including index [t] only. */
    fun signal(p: DoubleArray, rule: MonthlyRule, t: Int): Int {
        val k = rule.lookback
        if (t < k || t >= p.size) return 0
        val diff = when (rule.kind) {
            MonthlyRuleKind.MOMENTUM -> p[t] - p[t - k]
            MonthlyRuleKind.SMA_TREND, MonthlyRuleKind.SMA_REVERSION -> p[t] - (t - k + 1..t).sumOf { p[it] } / k
        }
        val s = if (diff > 0) 1 else if (diff < 0) -1 else 0
        return if (rule.kind == MonthlyRuleKind.SMA_REVERSION) -s else s
    }

    private fun logReturns(p: DoubleArray) = DoubleArray(max(0, p.size - 1)) { ln(p[it + 1] / p[it]) }

    /** Net monthly returns of [rule]; index i is the change from month i to i+1. Entry, exit and flips are charged. */
    fun netReturns(p: DoubleArray, rule: MonthlyRule, lag: Int = SIGNAL_LAG): DoubleArray {
        val r = logReturns(p)
        var held = 0
        return DoubleArray(r.size) { i ->
            val pos = signal(p, rule, i - lag)
            val net = pos * r[i] - COST_PCT_PER_UNIT / 100.0 * kotlin.math.abs(pos - held)
            held = pos
            net
        }
    }

    /** The rule with the best average net return over indices before [end]; [end] must exclude anything not yet known. */
    private fun bestRule(nets: Map<MonthlyRule, DoubleArray>, end: Int): MonthlyRule =
        RULES.maxByOrNull { rule -> val x = nets.getValue(rule); (WARMUP until end).sumOf { x[it] } }!!

    /** The position held for each change under walk-forward selection, with its net returns. */
    fun walkForward(p: DoubleArray): Pair<IntArray, DoubleArray> {
        val r = logReturns(p)
        val nets = RULES.associateWith { netReturns(p, it) }
        val positions = IntArray(r.size)
        val out = DoubleArray(r.size)
        var held = 0
        for (i in TRAIN until r.size) {
            // Deciding with month i-1 known, the latest complete change is r[i-2].
            val pos = signal(p, bestRule(nets, i - SIGNAL_LAG), i - SIGNAL_LAG)
            positions[i] = pos
            out[i] = pos * r[i] - COST_PCT_PER_UNIT / 100.0 * kotlin.math.abs(pos - held)
            held = pos
        }
        return positions to out
    }

    fun stats(x: DoubleArray): MonthlyStats {
        if (x.isEmpty()) return MonthlyStats(0, 0.0, 0.0, 0.0)
        val mean = x.average()
        val sd = if (x.size > 1) sqrt(x.sumOf { (it - mean) * (it - mean) } / (x.size - 1)) else 0.0
        var equity = 0.0
        var peak = 0.0
        var dd = 0.0
        x.forEach { equity += it; peak = max(peak, equity); dd = max(dd, peak - equity) }
        return MonthlyStats(x.size, mean * 1200.0, if (sd > 0.0) mean / sd * sqrt(12.0) else 0.0, (1.0 - exp(-dd)) * 100.0)
    }

    /** 90% range of the yearly return, resampling 12-month blocks. Seeded, so a study is reproducible. */
    fun bootstrapRange(x: DoubleArray, draws: Int = 2000, block: Int = 12): Pair<Double, Double> {
        if (x.size < block) return 0.0 to 0.0
        val rng = Random(1971)
        val means = DoubleArray(draws) {
            var sum = 0.0
            var n = 0
            while (n < x.size) {
                val start = rng.nextInt(x.size)
                var j = 0
                while (j < block && n < x.size) { sum += x[(start + j) % x.size]; j++; n++ }
            }
            sum / n * 1200.0
        }
        means.sort()
        return means[(draws * 0.05).toInt()] to means[(draws * 0.95).toInt()]
    }

    /** AR(1) on monthly changes, refitted on past data only, scored against "no change". */
    fun forecast(points: List<MonthlyPoint>): MonthlyForecast {
        val p = DoubleArray(points.size) { points[it].average }
        val r = logReturns(p)
        require(r.size > TRAIN) { "more than $TRAIN monthly changes are needed" }
        var n = 0; var sx = 0.0; var sy = 0.0; var sxx = 0.0; var sxy = 0.0
        fun add(i: Int) { n++; sx += r[i - 1]; sy += r[i]; sxx += r[i - 1] * r[i - 1]; sxy += r[i - 1] * r[i] }
        fun fit(): Pair<Double, Double> {
            val den = n * sxx - sx * sx
            val b = if (den != 0.0) (n * sxy - sx * sy) / den else 0.0
            return (sy - b * sx) / n to b
        }
        val errors = ArrayList<Double>()
        var model = 0.0
        var naive = 0.0
        for (i in 1 until r.size) {
            if (i >= TRAIN) {
                val (a, b) = fit()
                val e = r[i] - (a + b * r[i - 1])
                errors += e
                model += e * e
                naive += r[i] * r[i]
            }
            add(i)
        }
        val (a, b) = fit()
        val next = a + b * r.last()
        errors.sort()
        val last = points.last()
        return MonthlyForecast(
            last.month.plusMonths(1), last.average * exp(next),
            last.average * exp(next + errors[(errors.size * 0.10).toInt()]),
            last.average * exp(next + errors[(errors.size * 0.90).toInt()]),
            if (naive > 0.0) sqrt(model / naive) else 1.0
        )
    }

    fun context(points: List<MonthlyPoint>): MonthlyContext {
        require(points.size >= 13) { "at least 13 months are needed" }
        val last = points.last()
        val p = DoubleArray(points.size) { points[it].average }
        val year = p.takeLast(12).average()
        fun below(list: List<Double>) = list.count { it < last.average } * 100.0 / list.size
        val r = logReturns(p).takeLast(12)
        val mean = r.average()
        return MonthlyContext(
            last, (last.average / year - 1.0) * 100.0, below(p.toList()), below(p.takeLast(120)),
            sqrt(r.sumOf { (it - mean) * (it - mean) } / (r.size - 1) * 12.0) * 100.0
        )
    }

    fun study(points: List<MonthlyPoint>): MonthlyStudy {
        require(points.size > TRAIN + 24) { "not enough history for a study" }
        val p = DoubleArray(points.size) { points[it].average }
        val design = points.indexOfLast { it.month <= FROZEN_AT } + 1
        require(design > TRAIN + 24) { "history before $FROZEN_AT is incomplete" }
        val designPrices = p.copyOfRange(0, design)
        val designNets = RULES.associateWith { netReturns(designPrices, it) }
        val rules = RULES.map { it to stats(designNets.getValue(it).copyOfRange(WARMUP, design - 1)) }.sortedByDescending { it.second.annualPct }
        val wf = walkForward(designPrices).second.copyOfRange(TRAIN, design - 1)
        val frozen = bestRule(designNets, design - 1)
        // Forward: changes ending in a month after the freeze, with the frozen rule and no re-selection.
        val forward = netReturns(p, frozen).drop(design - 1).toDoubleArray()
        return MonthlyStudy(
            context(points), rules, stats(wf), stats(wf.takeLast(wf.size / 5).toDoubleArray()), bootstrapRange(wf),
            frozen, stats(forward), forecast(points)
        )
    }

    private fun f(v: Double, dp: Int = 2) = String.format(Locale.US, "%.${dp}f", v)

    fun lines(s: MonthlyStudy): List<String> {
        fun d(x: MonthlyStats) = "${f(x.annualPct)}% a year, Sharpe ${f(x.sharpe)}, worst drawdown ${f(x.maxDrawdownPct, 1)}% (${x.months} months)"
        val c = s.context
        val out = ArrayList<String>()
        out += "GBPUSD long-term research on monthly averages to ${c.last.month} (context only, never an order signal)."
        out += "Latest ${f(c.last.average, 4)}: ${f(c.vsTwelveMonthPct)}% from the 12-month average, higher than ${f(c.percentileAll, 0)}% of all months and ${f(c.percentileTenYears, 0)}% of the last 10 years; yearly volatility ${f(c.annualVolPct, 1)}% (averaging understates it)."
        out += "Walk-forward: ${d(s.walkForward)}; 90% range ${f(s.range90.first)}% to ${f(s.range90.second)}% a year."
        out += "Latest fifth of walk-forward: ${d(s.recent)}."
        out += "Best rule with hindsight: ${s.rules.first().first.label}, ${d(s.rules.first().second)}."
        out += if (s.forward.months < MIN_FORWARD_MONTHS) "Forward test (${s.frozenRule.label}, frozen at $FROZEN_AT): PENDING, ${s.forward.months} of $MIN_FORWARD_MONTHS months."
        else "Forward test (${s.frozenRule.label}, frozen at $FROZEN_AT): ${d(s.forward)}."
        val fc = s.forecast
        out += "Forecast of the ${fc.month} average: ${f(fc.expected, 4)} (80% range ${f(fc.low80, 4)} to ${f(fc.high80, 4)}); error ${f(fc.errorVsNoChange)}x that of \"no change\". It predicts an average, not a tradable price."
        return out
    }

    private val bundled: MonthlyStudy? by lazy { runCatching { study(MonthlyHistory.load()) }.getOrNull() }

    /** One line for the market view of a GBPUSD symbol, or null for other symbols or if the data cannot be read. */
    fun contextLine(symbol: String): String? {
        if (!symbol.uppercase(Locale.US).startsWith("GBPUSD")) return null
        val s = bundled ?: return null
        val c = s.context
        return "long-term (monthly averages to ${c.last.month}, context only): ${f(c.vsTwelveMonthPct)}% from the 12-month average, " +
            "above ${f(c.percentileTenYears, 0)}% of the last 10 years, walk-forward trend rules ${f(s.walkForward.annualPct)}% a year"
    }
}
