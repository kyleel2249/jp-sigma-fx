package com.scalper.bot.trading

import com.scalper.bot.desk.MarketRegime
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import kotlin.math.sqrt
import kotlin.math.max

/** The three consecutive stretches of history every strategy is judged on, oldest first. */
enum class Segment(val label: String) { HISTORICAL("Historical"), VALIDATION("Validation"), UNSEEN("Unseen") }

/** What the strategy is expected to do on data it was not chosen on (validation plus unseen trades). */
data class Expectation(val trades: Int, val averagePct: Double, val winRatePct: Double, val stdevPct: Double)

/**
 * Outcome of testing one department pair on history. [allowedRegimes] are the market conditions in which it earned money
 * after costs; Live entries outside them are refused.
 */
enum class StrategyEvidenceClass {
    INSUFFICIENT_EVIDENCE, TECHNICAL_INCONCLUSIVE, GENUINE_FAILURE, PROMISING
}

data class ValidationReport(
    val dept: TradingDept,
    val symbol: String,
    val atMs: Long,
    val passed: Boolean,
    val reasons: List<String>,
    val allowedRegimes: Set<MarketRegime>,
    val expectation: Expectation?,
    val lines: List<String>,
    /** The failed checks with their numbers, split into thin history and measured failure. */
    val findings: List<Finding> = emptyList()
) {
    /** Older saved reports carry no findings: they keep their pass/fail and are otherwise unclassified as failures. */
    val evidence: EvidenceClass
        get() = if (passed) EvidenceClass.PASSED else if (findings.isEmpty()) EvidenceClass.FAILED else Evidence.classify(findings)

    /** Thin samples and broken measurements are never reported as genuine strategy failures. */
    val evidenceClass: StrategyEvidenceClass get() {
        if (reasons.isEmpty()) return StrategyEvidenceClass.PROMISING
        // A measured performance failure on a sufficient sample is genuine, whatever else is thin.
        if (findings.isNotEmpty() && Evidence.classify(findings) == EvidenceClass.FAILED) return StrategyEvidenceClass.GENUINE_FAILURE
        if (findings.isNotEmpty() && Evidence.classify(findings) == EvidenceClass.INSUFFICIENT_EVIDENCE &&
            findings.none { it.filter == "candle history" || it.filter == "market regimes" }) return StrategyEvidenceClass.INSUFFICIENT_EVIDENCE
        val thin = reasons.any {
            it.contains("historical trades,") || it.contains("period has") ||
                it.contains("trades on data it was not chosen on") || it.contains("trades yet")
        }
        if (thin) return StrategyEvidenceClass.INSUFFICIENT_EVIDENCE
        if (reasons.any { it.contains("no candle history") || it.contains("regimes could not be classified") }) {
            return StrategyEvidenceClass.TECHNICAL_INCONCLUSIVE
        }
        return StrategyEvidenceClass.GENUINE_FAILURE
    }
}

/** Conventional compounded peak-to-trough drawdown on the out-of-sample trade sequence. */
internal fun maxDrawdownPct(netPcts: List<Double>): Double? {
    if (netPcts.isEmpty() || netPcts.any { !it.isFinite() }) return null
    var equity = 1.0
    var peak = 1.0
    var worst = 0.0
    for (net in netPcts) {
        equity *= (1.0 + net / 100.0).coerceAtLeast(0.0)
        peak = max(peak, equity)
        if (peak > 0.0) worst = max(worst, (peak - equity) / peak * 100.0)
    }
    return worst
}

object StrategyValidation {
    const val MIN_TOTAL_TRADES = 15
    const val MIN_SEGMENT_TRADES = 3
    /** Must match the server Live approval minimum for independent out-of-sample observations. */
    const val MIN_FIT_FREE_TRADES = 30
    const val MIN_PROFIT_FACTOR = 1.10
    const val MIN_UNSEEN_PROFIT_FACTOR = 1.10
    /** Share of the historical average the unseen average must keep, so a result that fades on new data is refused. */
    const val MIN_UNSEEN_KEEP = 0.4
    const val MIN_REGIME_TRADES = 3
    const val MIN_ALLOWED_REGIMES = 2
    const val REGIME_MIN_PROFIT_FACTOR = 1.1
    const val MAX_OUT_OF_SAMPLE_DRAWDOWN_PCT = 20.0
    const val SPLIT_FIRST = 0.6
    const val SPLIT_SECOND = 0.8

    private fun fmt(v: Double) = String.format(Locale.US, "%.2f", v)

    private fun segmentOf(atMs: Long, first: Long, last: Long): Segment {
        val at = (atMs - first).toDouble() / (last - first).coerceAtLeast(1L)
        return when { at < SPLIT_FIRST -> Segment.HISTORICAL; at < SPLIT_SECOND -> Segment.VALIDATION; else -> Segment.UNSEEN }
    }

    /** Needs a report from [DeptBacktester], whose trades already carry fees, spread and slippage. */
    fun assess(report: BacktestReport, nowMs: Long): ValidationReport {
        val trades = report.trades
        val reasons = ArrayList<String>()
        val lines = ArrayList<String>()
        val overall = TradeStats.of(trades.map { it.netPct })
        val segments = Segment.values().associateWith { seg ->
            TradeStats.of(trades.filter { segmentOf(it.atMs, report.firstMs, report.lastMs) == seg }.map { it.netPct })
        }
        segments.forEach { (seg, s) -> lines += "${seg.label}: ${s.describe()}" }

        val findings = ArrayList<Finding>()
        // Results are only judged as good or bad once the whole history holds enough trades; thinner data is a shortfall.
        val judgeable = overall.trades >= MIN_TOTAL_TRADES
        fun short(filter: String, observed: Int, required: Int, detail: String) {
            findings += Finding(filter, FindingKind.EVIDENCE_SHORTFALL, observed.toDouble(), required.toDouble(), observed, detail)
            reasons += detail
        }
        fun bad(filter: String, observed: Double?, required: Double?, sample: Int, detail: String, judged: Boolean = judgeable) {
            if (judged) {
                findings += Finding(filter, FindingKind.PERFORMANCE_FAILURE, observed, required, sample, detail)
                reasons += detail
            } else lines += "Too few trades to hold this against the strategy: $detail"
        }

        if (report.lastMs <= report.firstMs) {
            findings += Finding("candle history", FindingKind.EVIDENCE_SHORTFALL, 0.0, null, 0, "no candle history to test on")
            reasons += "no candle history to test on"
        }
        if (overall.trades < MIN_TOTAL_TRADES) short("historical trade count", overall.trades, MIN_TOTAL_TRADES,
            "only ${overall.trades} historical trades, ${MIN_TOTAL_TRADES} needed")
        segments.forEach { (seg, s) ->
            if (s.trades < MIN_SEGMENT_TRADES) short("${seg.label.lowercase(Locale.US)} period trade count", s.trades, MIN_SEGMENT_TRADES,
                "${seg.label.lowercase(Locale.US)} period has ${s.trades} trades, $MIN_SEGMENT_TRADES needed")
        }
        val pf = overall.profitFactor
        if (overall.trades > 0 && (overall.netPct <= 0.0 || (pf != null && pf < MIN_PROFIT_FACTOR)))
            bad("profit after costs", pf, MIN_PROFIT_FACTOR, overall.trades, "not profitable after costs (${overall.describe()})")
        val fitFree = trades.filter { segmentOf(it.atMs, report.firstMs, report.lastMs) != Segment.HISTORICAL }.map { it.netPct }
        val fitFreeStats = TradeStats.of(fitFree)
        val fitFreeJudged = judgeable && fitFree.size >= MIN_FIT_FREE_TRADES
        if (fitFree.size < MIN_FIT_FREE_TRADES) short("unchosen-data trade count", fitFree.size, MIN_FIT_FREE_TRADES,
            "only ${fitFree.size} trades on data it was not chosen on, $MIN_FIT_FREE_TRADES needed")
        val validation = segments.getValue(Segment.VALIDATION)
        val unseen = segments.getValue(Segment.UNSEEN)
        if (validation.trades >= MIN_SEGMENT_TRADES && validation.netPct <= 0.0)
            bad("validation period", validation.netPct, 0.0, validation.trades, "validation period lost money", fitFreeJudged)
        if (unseen.trades >= MIN_SEGMENT_TRADES) {
            val unseenPf = unseen.profitFactor
            if (unseen.netPct <= 0.0 || (unseenPf != null && unseenPf < MIN_UNSEEN_PROFIT_FACTOR))
                bad("unseen period", unseenPf, MIN_UNSEEN_PROFIT_FACTOR, unseen.trades, "unseen period is not profitable (${unseen.describe()})", fitFreeJudged)
            val historical = segments.getValue(Segment.HISTORICAL)
            if (historical.averagePct > 0.0 && unseen.averagePct < historical.averagePct * MIN_UNSEEN_KEEP)
                bad("fade on new data", unseen.averagePct, historical.averagePct * MIN_UNSEEN_KEEP, unseen.trades,
                    "unseen average ${fmt(unseen.averagePct)}% fades from ${fmt(historical.averagePct)}%", fitFreeJudged)
        }

        // Cost stress on data the strategy was not chosen on: it must still earn when costs double.
        CostStress.failure("out-of-sample trades", fitFree)?.let { bad("cost stress", null, null, fitFree.size, it, fitFreeJudged) }
        val oosMaxDrawdown = maxDrawdownPct(fitFree)
        if (oosMaxDrawdown != null && oosMaxDrawdown > MAX_OUT_OF_SAMPLE_DRAWDOWN_PCT) {
            bad("out-of-sample max drawdown", oosMaxDrawdown, MAX_OUT_OF_SAMPLE_DRAWDOWN_PCT, fitFree.size,
                "out-of-sample max drawdown ${fmt(oosMaxDrawdown)}% exceeds ${fmt(MAX_OUT_OF_SAMPLE_DRAWDOWN_PCT)}%", fitFreeJudged)
        }
        if (oosMaxDrawdown != null) lines += "Out-of-sample max drawdown: ${fmt(oosMaxDrawdown)}%"
        if (unseen.trades >= MIN_SEGMENT_TRADES) {
            CostStress.failure("unseen period", trades.filter { segmentOf(it.atMs, report.firstMs, report.lastMs) == Segment.UNSEEN }.map { it.netPct })
                ?.let { bad("unseen cost stress", null, null, unseen.trades, it, fitFreeJudged) }
        }
        lines += "Cost stress at ${ApprovalStandard.COST_STRESS.toInt()}x costs: " + (CostStress.failure("out-of-sample trades", fitFree) ?: "still profitable")

        // Market regimes: a pair is only allowed to trade in the conditions where it demonstrably earns.
        val regimes = if (report.regimes.size == trades.size) trades.indices.groupBy { report.regimes[it] }.mapValues { (_, idx) -> TradeStats.of(idx.map { trades[it].netPct }) } else emptyMap()
        val allowed = HashSet<MarketRegime>()
        regimes.toSortedMap().forEach { (regime, s) ->
            lines += "${regime.name.lowercase(Locale.US).replace('_', ' ')}: ${s.describe()}"
            val regimePf = s.profitFactor
            if (s.trades >= MIN_REGIME_TRADES && s.netPct > 0.0 && (regimePf == null || regimePf >= REGIME_MIN_PROFIT_FACTOR)) allowed += regime
        }
        if (regimes.isEmpty()) {
            findings += Finding("market regimes", FindingKind.EVIDENCE_SHORTFALL, 0.0, null, trades.size, "market regimes could not be classified")
            reasons += "market regimes could not be classified"
        } else if (allowed.size < MIN_ALLOWED_REGIMES) {
            val detail = "only ${allowed.size} profitable market regimes, $MIN_ALLOWED_REGIMES needed"
            if (regimes.values.count { it.trades >= MIN_REGIME_TRADES } >= MIN_ALLOWED_REGIMES) bad("repeatable regime", allowed.size.toDouble(), MIN_ALLOWED_REGIMES.toDouble(), overall.trades, detail)
            else short("market regimes with enough trades", regimes.values.count { it.trades >= MIN_REGIME_TRADES }, MIN_ALLOWED_REGIMES, "$detail; too few trades per regime to judge")
        }

        val expectation = if (fitFree.isEmpty()) null else {
            val mean = fitFreeStats.averagePct
            val variance = if (fitFree.size > 1) fitFree.sumOf { (it - mean) * (it - mean) } / (fitFree.size - 1) else 0.0
            Expectation(fitFree.size, mean, fitFreeStats.winRatePct, sqrt(variance))
        }
        expectation?.let { lines += "Expected per trade: ${fmt(it.averagePct)}% at ${it.winRatePct.toInt()}% wins (${it.trades} fit-free trades)" }
        lines += BacktestEvidence.lines(report)
        val verdict = Evidence.classify(findings)
        if (verdict != EvidenceClass.PASSED) lines += "Verdict: ${verdict.headline}"
        findings.forEach { lines += "  ${it.line()}" }
        // Measured failures are listed first, so the headline reason is never a shortfall when the strategy actually failed.
        val failedDetails = findings.filter { it.kind == FindingKind.PERFORMANCE_FAILURE }.map { it.detail }.toSet()
        val ordered = reasons.sortedBy { if (it in failedDetails) 0 else 1 }
        return ValidationReport(report.dept, report.symbol, nowMs, ordered.isEmpty(), ordered, if (ordered.isEmpty()) allowed else emptySet(), expectation, lines, findings)
    }
}

enum class ForwardState { PENDING, ON_TRACK, DIVERGING }

data class ForwardComparison(val state: ForwardState, val expectedPct: Double?, val actualPct: Double?, val trades: Int, val message: String)

/** Compares what testing promised with what Demo trading on live prices delivered. */
object ForwardCheck {
    const val MIN_TRADES = 20
    /** One-sided 95% limit: actual may sit this many standard errors under the expectation before it counts as a miss. */
    const val Z_LIMIT = 1.64

    fun compare(expectation: Expectation?, forwardNetPcts: List<Double>): ForwardComparison {
        val n = forwardNetPcts.size
        if (expectation == null) return ForwardComparison(ForwardState.PENDING, null, null, n, "no expectation: validation has not produced one")
        if (n < MIN_TRADES) return ForwardComparison(ForwardState.PENDING, expectation.averagePct, null, n, "$n/$MIN_TRADES forward trades")
        val actual = forwardNetPcts.average()
        val sd = if (n > 1) sqrt(forwardNetPcts.sumOf { (it - actual) * (it - actual) } / (n - 1)) else 0.0
        // A zero-variance or near-zero-variance paper sample must not turn a tiny mean difference into an infinite z-score.
        // Keep a 5% expectation / 0.01 percentage-point floor while retaining the measured standard error when larger.
        val seFloor = max(0.01, kotlin.math.abs(expectation.averagePct) * 0.05)
        val se = max(sd / sqrt(n.toDouble()), seFloor)
        val text = String.format(Locale.US, "forward %.3f%% vs expected %.3f%% per trade over %d trades", actual, expectation.averagePct, n)
        return when {
            actual <= 0.0 -> ForwardComparison(ForwardState.DIVERGING, expectation.averagePct, actual, n, "$text: forward trading is not profitable")
            (expectation.averagePct - actual) / se > Z_LIMIT -> ForwardComparison(ForwardState.DIVERGING, expectation.averagePct, actual, n, "$text: significantly below expectation")
            else -> ForwardComparison(ForwardState.ON_TRACK, expectation.averagePct, actual, n, text)
        }
    }
}

/** Open setup-quality policy may bypass Demo regime checks, never a Live regime restriction. */
internal fun mustBlockLiveRegime(live: Boolean, openPolicyBypassed: Boolean): Boolean =
    live || !openPolicyBypassed

/** Latest validation of each department pair, kept across restarts. */
object ValidationRegistry {
    const val MAX_AGE_MS = 3L * 86_400_000L
    private const val KEY = "validation_v1"
    private var reports: Map<String, ValidationReport> = emptyMap()
    private var store: ((String) -> Unit)? = null

    private fun key(dept: TradingDept, symbol: String) = "${dept.name}:$symbol"

    @Synchronized fun attach(saved: String?, save: (String) -> Unit) {
        store = save
        reports = saved?.let { decode(it) } ?: emptyMap()
    }

    @Synchronized fun record(r: ValidationReport) {
        // Only a sufficiently evidenced performance failure becomes a sticky rejection.
        // Thin samples and technical/data failures remain eligible for controlled Demo investigation.
        if (r.evidenceClass == StrategyEvidenceClass.GENUINE_FAILURE) {
            val why = r.findings.firstOrNull { it.kind == FindingKind.PERFORMANCE_FAILURE }?.detail ?: r.reasons.first()
            RejectedRegistry.reject(RejectedRegistry.pairKey(r.dept, r.symbol), why, "${r.dept.label} validation", liveOnly = true, nowMs = r.atMs)
        }
        reports = reports + (key(r.dept, r.symbol) to r)
        store?.invoke(encode(reports.values))
    }

    @Synchronized fun get(dept: TradingDept, symbol: String): ValidationReport? = reports[key(dept, symbol)]

    @Synchronized fun newestMs(): Long = reports.values.maxOfOrNull { it.atMs } ?: 0L

    @Synchronized fun clear() { reports = emptyMap() }

    /** Why this pair is not validated for Live, or null when it is. */
    fun refusal(trades: List<DeptTrade>, dept: TradingDept, symbol: String, nowMs: Long): String? {
        val r = get(dept, symbol) ?: return "not validated yet: the backtest runs daily and after each session"
        if (nowMs - r.atMs > MAX_AGE_MS) return "validation is older than 3 days; waiting for a fresh backtest"
        if (!r.passed) return when (r.evidenceClass) {
            StrategyEvidenceClass.INSUFFICIENT_EVIDENCE -> "insufficient evidence: ${r.reasons.first()}; continue controlled Demo forward testing, Live promotion remains unavailable"
            StrategyEvidenceClass.TECHNICAL_INCONCLUSIVE -> "technical validation incomplete: ${r.reasons.first()}; repair data and rerun before judging strategy performance"
            else -> "validation failed: ${r.reasons.first()}"
        }
        // Only post-validation Demo outcomes count; incomplete forward evidence must not pass Live promotion.
        val forward = trades.filter { it.dept == dept && it.symbol == symbol && !it.live && it.atMs >= r.atMs }.sortedBy { it.atMs }.takeLast(60)
        val check = ForwardCheck.compare(r.expectation, forward.map { it.netPct })
        return when (check.state) {
            ForwardState.PENDING -> "forward Demo evidence incomplete: ${check.message}; ${ForwardCheck.MIN_TRADES} post-validation closed trades required"
            ForwardState.DIVERGING -> "forward test diverges from validation: ${check.message}"
            ForwardState.ON_TRACK -> null
        }
    }

    /** Live entries only in the market conditions where the strategy earned money; null when allowed or not yet judged. */
    fun regimeRefusal(dept: TradingDept, symbol: String, regime: MarketRegime?): String? {
        val r = get(dept, symbol) ?: return null
        if (!r.passed) return null
        if (regime == null || regime == MarketRegime.UNKNOWN) return "market regime is unavailable; a validated strategy cannot trade without a confirmed allowed regime"
        return if (regime in r.allowedRegimes) null
            else "market is ${regime.name.lowercase(Locale.US).replace('_', ' ')}; this strategy earned only in ${r.allowedRegimes.joinToString { it.name.lowercase(Locale.US).replace('_', ' ') }}"
    }

    fun describe(trades: List<DeptTrade>, dept: TradingDept, symbol: String): String {
        val r = get(dept, symbol) ?: return "Validation: not run yet"
        val fwd = ForwardCheck.compare(r.expectation, trades.filter { it.dept == dept && !it.live && it.symbol == symbol && it.atMs >= r.atMs }.sortedBy { it.atMs }.takeLast(60).map { it.netPct })
        val head = when (r.evidenceClass) {
            StrategyEvidenceClass.PROMISING -> "Validation: PROMISING in ${r.allowedRegimes.joinToString { it.name.lowercase(Locale.US).replace('_', ' ') }}"
            StrategyEvidenceClass.INSUFFICIENT_EVIDENCE -> "Validation: INSUFFICIENT EVIDENCE (not a strategy failure: ${r.reasons.first()})"
            StrategyEvidenceClass.TECHNICAL_INCONCLUSIVE -> "Validation: TECHNICAL / DATA INCONCLUSIVE (${r.reasons.first()})"
            StrategyEvidenceClass.GENUINE_FAILURE -> "Validation: GENUINE FAILURE (${r.reasons.first()})"
        }
        return "$head • ${fwd.message}"
    }

    internal fun encode(list: Collection<ValidationReport>): String = JSONArray().also { a ->
        list.forEach { r ->
            a.put(JSONObject().put("dept", r.dept.name).put("symbol", r.symbol).put("at", r.atMs).put("passed", r.passed)
                .put("reasons", JSONArray(r.reasons)).put("f", Evidence.encode(r.findings)).put("regimes", JSONArray(r.allowedRegimes.map { it.name })).put("lines", JSONArray(r.lines))
                .put("exp", r.expectation?.let { JSONObject().put("n", it.trades).put("avg", it.averagePct).put("win", it.winRatePct).put("sd", it.stdevPct) }))
        }
    }.toString()

    internal fun decode(text: String): Map<String, ValidationReport>? = runCatching {
        val a = JSONArray(text)
        (0 until a.length()).mapNotNull { i ->
            runCatching {
                val o = a.getJSONObject(i)
                fun strings(name: String) = o.getJSONArray(name).let { j -> (0 until j.length()).map { j.getString(it) } }
                val dept = TradingDept.valueOf(o.getString("dept"))
                val exp = o.optJSONObject("exp")?.let { Expectation(it.getInt("n"), it.getDouble("avg"), it.getDouble("win"), it.getDouble("sd")) }
                ValidationReport(dept, o.getString("symbol"), o.getLong("at"), o.getBoolean("passed"), strings("reasons"),
                    strings("regimes").map { MarketRegime.valueOf(it) }.toSet(), exp, strings("lines"), Evidence.decode(o.optJSONArray("f")))
            }.getOrNull()
        }.associateBy { key(it.dept, it.symbol) }
    }.getOrNull()
}
