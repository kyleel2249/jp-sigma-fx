package com.scalper.bot.lab

import com.scalper.bot.history.TradeHistory
import com.scalper.bot.history.JournalEvent
import com.scalper.bot.history.EventType
import android.content.Context
import android.content.SharedPreferences
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.scalper.bot.AppGraph
import com.scalper.bot.data.ForexMarketUniverse
import com.scalper.bot.data.Kline
import com.scalper.bot.data.MarketRepository
import com.scalper.bot.strategy.Indicators
import com.scalper.bot.strategy.Series
import com.scalper.bot.trading.DeptRecords
import com.scalper.bot.trading.BacktestData
import com.scalper.bot.trading.DeptBacktester
import com.scalper.bot.trading.DepartmentStore
import com.scalper.bot.trading.ExchangePolicy
import com.scalper.bot.trading.Expectation
import com.scalper.bot.trading.ForexPairStore
import com.scalper.bot.trading.ForwardCheck
import com.scalper.bot.trading.RetestAgent
import com.scalper.bot.trading.SelectedPairs
import com.scalper.bot.trading.SessionStore
import com.scalper.bot.trading.StrategyValidation
import com.scalper.bot.trading.TradingDept
import com.scalper.bot.trading.TradingUniverse
import com.scalper.bot.trading.ValidationRegistry
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.sqrt
import java.io.File

/**
 * Backtesting and forward testing, available only through explicit manual actions. Forex pairs only.
 *
 * SELECTED PAIRS ONLY. Every step here (backtest, forward-test enrolment, forward-test refresh, candle download) works only
 * on the pairs the user has selected ([SelectedPairs]). A pair that is not selected is never downloaded, tested or followed.
 * A forward test whose pair is later deselected is PAUSED, not deleted: its recorded trades are kept, it is not updated,
 * and it resumes if the pair is selected again.
 *
 * BACKTESTING replays every strategy on past candles with real costs, exactly the way it would have traded (see [LabEngine]),
 * then judges the result on repeatable profit rather than one good run: out-of-sample data, walk-forward stretches, Monte Carlo
 * resampling, cost stress, a parameter-robustness sweep, a buy-and-hold benchmark and market-regime / session breakdowns
 * ([LabJudge], [LabOptimizer]). The last backtest is kept on the phone ([LabStore]). The Day squad's dedicated setups (Magic
 * Lines, session cycle, break-and-retest) are each tested on their own as well ([LabSetups]).
 *
 * The strategy library is tested on every selected forex pair: the USDT forex perpetuals ([TradingUniverse]) and the Bitget
 * forex CFD pairs ([ForexPairStore]). [coverage] reports which selected pairs were tested and why any were not.
 * Non-forex symbols are never tested; saved results or forward tests on them from older versions are dropped.
 *
 * FORWARD TESTING (manual) watches the strategies that passed on candles that arrive AFTER the test was started, so the result cannot
 * have been fitted to the past. Closed forward trades are kept on the phone and compared with what the backtest promised
 * ([ForwardCheck]): on track, still pending, or diverging. A strategy whose forward results keep up with its backtest is ESTABLISHED.
 * Forward tests refresh only when explicitly requested; no background refresh loop is started.
 *
 * Department pairs also feed the existing validation gate ([ValidationRegistry]) exactly as the Department backtest does.
 * Nothing here places an order.
 */
object StrategyLab {
    private const val FORWARD_CAP = 500
    private const val MAX_PROBLEMS_SHOWN = 3
    private const val PREFS = "jp_sigma_lab"
    private const val KEY_FORWARD = "forward_v1"
    private const val KEY_AUTO = "auto"
    /** Most under-sampled ideas followed at once. */
    private const val MAX_EVIDENCE_FORWARD = 20
    private const val MAX_DISCARD_LINES = 400
    private const val KEY_AUTO_SET = "auto_set"
    private const val KEY_AUTO_BACKTEST = "auto_backtest"
    private const val KEY_AUTO_WINNERS = "auto_forward_winners"

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val forwardMutex = Mutex()
    private var prefs: SharedPreferences? = null
    private var resultsFile: File? = null
    private var runJob: Job? = null
    private val forwardEntries = LinkedHashMap<String, ForwardEntry>()

    var status by mutableStateOf("Ready. Run a backtest to test every strategy on the latest forex market data.")
        private set
    var running by mutableStateOf(false)
        private set
    var progress by mutableStateOf(0f)
        private set
    var results by mutableStateOf<List<LabResult>>(emptyList())
        private set
    var markets by mutableStateOf<List<MarketView>>(emptyList())
        private set
    var lastRunMs by mutableStateOf(0L)
        private set
    var forward by mutableStateOf<List<ForwardView>>(emptyList())
        private set
    var forwardStatus by mutableStateOf("")
        private set
    /** Automatic backtesting and forward-test refresh are intentionally disabled. */
    var forwardAuto by mutableStateOf(false)
        private set
    var autoBacktest by mutableStateOf(false)
        private set
    var autoForwardWinners by mutableStateOf(false)
        private set
    /** Which selected forex pairs the last backtest covered. */
    var coverage by mutableStateOf<ForexCoverage?>(null)
        private set
    var depth by mutableStateOf(LabDepth.QUICK)

    /** Agents and bots backtest and forward-test forex pairs only (USDT forex perpetuals, Bitget forex CFDs, spot FX). */
    internal fun forexOnly(symbol: String): Boolean = ForexMarketUniverse.isForexStrategyPair(symbol)

    /** A forex pair the user has selected: the only kind this lab downloads, tests or follows. */
    internal fun selectedForex(symbol: String): Boolean = forexOnly(symbol) && SelectedPairs.allows(symbol)

    @Synchronized
    fun init(context: Context) {
        if (prefs != null) return
        val app = context.applicationContext
        val p = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        prefs = p
        val file = File(app.filesDir, "lab/results_v1.json")
        resultsFile = file
        val stored = p.getString(KEY_FORWARD, null)?.let { decode(it) }.orEmpty()
        stored.filter { forexOnly(it.target.symbol) }.forEach { forwardEntries[it.target.key] = it }
        if (stored.size != forwardEntries.size) save() // forward tests on non-forex symbols from older versions are dropped
        publishForward()
        // Force legacy persisted automation preferences off so older installs cannot restart test jobs.
        forwardAuto = false
        autoBacktest = false
        autoForwardWinners = false
        p.edit()
            .putBoolean(KEY_AUTO, false)
            .putBoolean(KEY_AUTO_SET, true)
            .putBoolean(KEY_AUTO_BACKTEST, false)
            .putBoolean(KEY_AUTO_WINNERS, false)
            .apply()
        // Bring back the last backtest without blocking start-up. Only selected pairs are shown; the saved file is untouched.
        scope.launch {
            val saved = withContext(Dispatchers.Default) {
                try { if (file.isFile) LabStore.decode(file.readText()) else null } catch (_: Exception) { null }
            }
            if (saved != null && results.isEmpty() && !running) {
                results = saved.results.filter { selectedForex(it.target.symbol) }
                markets = saved.markets.filter { selectedForex(it.symbol) }
                lastRunMs = saved.atMs
                status = "Showing the saved backtest from ${LabReport.time(saved.atMs)} for the selected pairs. Run a new one to refresh it."
            }
        }
    }

    // ---- Backtesting -------------------------------------------------------------------------------------------------

    fun runBacktest() {
        if (running) return
        running = true
        progress = 0f
        status = "Starting backtest..."
        runJob = scope.launch {
            try {
                execute()
            } catch (c: CancellationException) {
                status = "Backtest cancelled."
                throw c
            } catch (e: Exception) {
                status = "Backtest failed: ${e.message ?: e.javaClass.simpleName}"
            } finally {
                running = false
            }
        }
    }

    fun cancel() { runJob?.cancel() }

    /** Retained for compatibility with older UI callers; automatic test scheduling is disabled. */
    fun enableAutoBacktest(on: Boolean) {
        autoBacktest = false
        prefs?.edit()?.putBoolean(KEY_AUTO_BACKTEST, false)?.apply()
    }

    /** Retained for compatibility with older UI callers; automatic winner enrollment is disabled. */
    fun enableAutoForwardWinners(on: Boolean) {
        autoForwardWinners = false
        prefs?.edit()?.putBoolean(KEY_AUTO_WINNERS, false)?.apply()
    }

    /** Every selected forex pair: USDT forex perpetuals first, then the selected Bitget forex CFD pairs. */
    private fun labSymbols(): List<String> = SelectedPairs.all().filter(::forexOnly)

    /** History for a backtest: Bitget perpetual candles for a USDT forex perpetual, the CFD / spot FX chain otherwise. */
    private suspend fun labHistory(symbol: String, interval: String, bars: Int): List<Kline> =
        if (ForexMarketUniverse.isBitgetForexPerpetual(symbol)) BacktestData.perpetual(symbol, interval, bars)
        else BacktestData.forex(symbol, interval, bars)

    /** The newest candles for a forward test, from the same source the backtest used. Nothing is fetched for an unselected pair. */
    private suspend fun latestCandles(symbol: String, interval: String, limit: Int): List<Kline> {
        if (!selectedForex(symbol)) return emptyList()
        if (ForexMarketUniverse.isBitgetForexPerpetual(symbol)) return MarketRepository.klines(symbol, ExchangePolicy.LABEL, interval, limit)
        val cfd = if (ForexMarketUniverse.isBitgetForexCfd(symbol)) MarketRepository.cfdKlines(symbol, interval, null) else emptyList()
        return cfd.ifEmpty { MarketRepository.spotFxKlines(symbol, interval, limit) }
    }

    private class Batch(val results: List<LabResult>, val market: MarketView?, val silent: List<String>)

    private suspend fun execute() {
        val chosen = depth
        val symbols = labSymbols()
        if (symbols.isEmpty()) {
            status = "No pairs are selected, so nothing was analysed or backtested. Select the pairs to trade, then run the backtest."
            progress = 1f
            return
        }
        val config = DepartmentStore.config
        val departments = TradingDept.values().filter { config.enabled(it) }
        // Retest agents are tested only when their own pair is selected.
        val retestAgents = RetestAgent.values().filter { !it.isCross && selectedForex(it.contract) }
        val specs = AppGraph.strategyBook.reusable().map { it.spec }
        val total = (symbols.size * chosen.intervals.size + departments.sumOf { it.pairs.size } + retestAgents.size).coerceAtLeast(1)
        var done = 0
        fun step(text: String) { done++; progress = done.toFloat() / total; status = text }
        val out = ArrayList<LabResult>()
        val views = ArrayList<MarketView>()
        val silent = ArrayList<String>()
        val sessionsOnly = SessionStore.sessionsOnly
        val testedSymbols = HashSet<String>()
        val skipReasons = HashMap<String, String>()

        for (symbol in symbols) {
            for (interval in chosen.intervals) {
                status = "Fetching $symbol $interval candles..."
                val klines = labHistory(symbol, interval, chosen.bars)
                if (klines.size < 250) {
                    skipReasons[symbol] = "only ${klines.size} candles on $interval"
                    step("$symbol $interval: only ${klines.size} candles, skipped")
                    continue
                }
                testedSymbols += symbol
                status = "Testing the strategy library on $symbol $interval..."
                val batch = withContext(Dispatchers.Default) {
                    val whole = Series.from(klines)
                    val s = whole.slice(0, whole.size - 1)
                    val atr = Indicators.atr(s.h, s.l, s.c, 14)
                    val hold = LabBenchmark.holdPct(s)
                    val found = ArrayList<LabResult>()
                    val quiet = ArrayList<String>()
                    fun quietIdea(name: String) { quiet += "$name $symbol $interval: the rule never fired on ${s.size} candles (0 trades)" }
                    val votes = LabRunner.librarySignals(s, 0) { ensureActive() }
                    for ((id, arr) in votes) {
                        ensureActive()
                        val trades = LabRunner.libraryTrades(s, arr, atr, 0) { ensureActive() }
                        if (trades.isEmpty()) { quietIdea(LabRunner.libraryName(id)); continue }
                        var r = LabAnalyzer.analyze(LabTarget(LabKind.LIBRARY, id, LabRunner.libraryName(id), symbol, interval), trades, s.size, s.t.first(), s.t.last())
                            .copy(benchmarkPct = hold)
                        // A strategy with enough trades also has to earn across nearby stop and target settings, not only at one.
                        if (r.assessment.verdict != LabVerdict.INSUFFICIENT) {
                            r = LabOptimizer.withOptimization(r, LabOptimizer.optimize(s, arr, atr) { ensureActive() })
                        }
                        found += r
                    }
                    for (spec in specs) {
                        ensureActive()
                        val trades = LabRunner.bookTrades(s, spec)
                        if (trades.isEmpty()) { quietIdea("Learned ${spec.id}"); continue }
                        found += LabAnalyzer.analyze(LabTarget(LabKind.BOOK, spec.id, "Learned ${spec.id}", symbol, interval), trades, s.size, s.t.first(), s.t.last())
                            .copy(benchmarkPct = hold)
                    }
                    // The Day squad's dedicated setups (Magic Lines, session cycle, break-and-retest), each on its own 15m signals.
                    if (interval == "15m") {
                        for (setup in LabSetup.values()) {
                            ensureActive()
                            val trades = LabSetups.trades(s, setup) { ensureActive() }
                            if (trades.isEmpty()) { quietIdea(setup.label); continue }
                            found += LabAnalyzer.analyze(LabTarget(LabKind.DEPARTMENT, setup.id, setup.label, symbol, interval), trades, s.size, s.t.first(), s.t.last())
                                .copy(benchmarkPct = hold)
                        }
                    }
                    Batch(found, if (interval == "15m") LabRunner.marketView(symbol, s).copy(holdPct = hold) else null, quiet)
                }
                out += batch.results
                silent += batch.silent
                batch.market?.let { views += it }
                step("$symbol $interval: ${batch.results.size} strategy tests")
            }
        }

        for (dept in departments) {
            for (symbol in dept.pairs.filter(::selectedForex)) {
                status = "Testing ${dept.label} on $symbol..."
                val klines = BacktestData.department(dept, symbol)
                if (klines.size < 500) { step("${dept.label} $symbol: only ${klines.size} candles, skipped"); continue }
                val (report, hold) = withContext(Dispatchers.Default) {
                    val s = Series.from(klines)
                    DeptBacktester.run(dept, symbol, s, sessionsOnly) to LabBenchmark.holdPct(s)
                }
                // The same record the Department backtest keeps: it feeds the Live gate with unseen-data and regime validation.
                ValidationRegistry.record(StrategyValidation.assess(report, System.currentTimeMillis()))
                val trades = LabRunner.deptTrades(report, dept)
                if (trades.isNotEmpty()) {
                    out += LabAnalyzer.analyze(LabTarget(LabKind.DEPARTMENT, dept.name, "${dept.label} department", symbol, dept.interval), trades, report.bars, report.firstMs, report.lastMs)
                        .copy(benchmarkPct = hold)
                } else silent += "${dept.label} department $symbol: the rule never fired on ${report.bars} candles (0 trades)"
                step("${dept.label} $symbol: ${trades.size} trades")
            }
        }

        for (agent in retestAgents) {
            status = "Testing FX retest agent ${agent.symbol}..."
            val m15 = BacktestData.perpetual(agent.contract, "15m", BacktestData.DAY_BARS)
            val h1 = BacktestData.perpetual(agent.contract, "1h", BacktestData.RETEST_H1_BARS)
            if (m15.size < 250 || h1.size < 210) { step("Retest ${agent.symbol}: not enough candles (${m15.size} 15m, ${h1.size} 1h)"); continue }
            val result = withContext(Dispatchers.Default) {
                val s = Series.from(m15)
                val trades = LabRunner.retestTrades(s, Series.from(h1)) { ensureActive() }
                if (trades.isEmpty()) null
                else LabAnalyzer.analyze(LabTarget(LabKind.RETEST, agent.id, "Retest ${agent.symbol} break and retest", agent.contract, "15m"), trades, s.size, s.t.first(), s.t.last())
                    .copy(benchmarkPct = LabBenchmark.holdPct(s))
            }
            if (result != null) out += result else silent += "Retest ${agent.symbol}: the rule never fired on ${m15.size} candles (0 trades)"
            step("Retest ${agent.symbol}: ${result?.trades?.size ?: 0} trades")
        }

        val sorted = out.filter { selectedForex(it.target.symbol) }.sortedWith(compareBy({ it.assessment.verdict.ordinal }, { -it.metrics.tStat }))
        val withBest = views.map { v ->
            val best = sorted.filter { it.target.symbol == v.symbol }.mapNotNull { r ->
                val m = r.byRegime[v.regime]
                if (m != null && m.trades >= 4 && m.expectancyPct > 0.0) r to m else null
            }.sortedByDescending { it.second.tStat }.take(3).map { (r, m) -> "${r.target.label} ${r.target.interval} (exp ${String.format(java.util.Locale.US, "%+.3f", m.expectancyPct)}%)" }
            v.copy(bestNow = best)
        }
        val cover = ForexLabCoverage.build(symbols, testedSymbols, skipReasons)
        results = sorted
        markets = withBest
        coverage = cover
        lastRunMs = System.currentTimeMillis()
        progress = 1f
        val counts = LabVerdict.values().joinToString(", ") { v -> "${sorted.count { it.assessment.verdict == v }} ${v.label.lowercase(java.util.Locale.US)}" }
        status = "Done: ${sorted.size} strategy tests ($counts). ${silent.size} produced no trades on this data (not enough evidence, not failures). Costs, slippage and spread included. ${cover.summary()}"
        saveResults(sorted, withBest, lastRunMs)
        recordDiscarded(sorted, silent)
    }

    /** A permanent record of what this run set aside and why, kept in the trade journal. */
    private fun recordDiscarded(results: List<LabResult>, silent: List<String>) {
        val failed = results.filter { it.assessment.verdict == LabVerdict.REJECTED }
        val thin = results.filter { it.assessment.verdict == LabVerdict.INSUFFICIENT }
        if (failed.isEmpty() && thin.isEmpty() && silent.isEmpty()) return
        fun line(r: LabResult) = "${r.assessment.verdict.label}: ${r.target.label} ${r.target.symbol} ${r.target.interval}: " +
            "${r.assessment.unmet.joinToString("; ")} [${r.metrics.describe()}]"
        TradeHistory.event(JournalEvent(System.currentTimeMillis(), EventType.DISCARDED, "LAB",
            "Strategy Lab: ${failed.size} failed on results, ${thin.size + silent.size} lack evidence",
            (failed.map(::line) + thin.map(::line) + silent).take(MAX_DISCARD_LINES)))
    }

    private suspend fun saveResults(list: List<LabResult>, views: List<MarketView>, atMs: Long) {
        val file = resultsFile ?: return
        try {
            withContext(Dispatchers.IO) {
                file.parentFile?.mkdirs()
                val tmp = File(file.parentFile, file.name + ".tmp")
                tmp.writeText(LabStore.encode(list, views, atMs))
                if (!tmp.renameTo(file)) { file.delete(); tmp.renameTo(file) }
            }
        } catch (c: CancellationException) {
            throw c
        } catch (_: Exception) {
            // The results stay on screen for this run even if they cannot be saved.
        }
    }

    // ---- Forward testing ---------------------------------------------------------------------------------------------

    /** Starts forward tests for the strategies that passed (or, with [includePromising], also the promising ones). */
    /** A preliminary baseline is for Demo observation only; it never satisfies Live promotion. */
    private fun provisionalExpectation(r: LabResult): Expectation? {
        val values = r.trades.map { it.netPct }
        if (values.isEmpty()) return null
        val mean = values.average()
        val variance = if (values.size > 1) values.sumOf { (it - mean) * (it - mean) } / (values.size - 1) else 0.0
        return Expectation(values.size, mean, values.count { it > 0.0 } * 100.0 / values.size, sqrt(variance))
    }

    fun startForward(includePromising: Boolean) {
        // Only results on currently selected pairs can start a forward test.
        val eligible = results.filter { selectedForex(it.target.symbol) }
        val winners = eligible.filter {
            it.assessment.verdict == LabVerdict.PROFITABLE ||
                (includePromising && it.assessment.verdict in setOf(LabVerdict.PROMISING, LabVerdict.INSUFFICIENT))
        }
        // Under-sampled ideas that have not lost money are followed too, so evidence can build. Forward tests place no orders.
        val running = forwardEntries.keys.toSet()
        val gathering = eligible.filter {
            it.assessment.verdict == LabVerdict.INSUFFICIENT && it.metrics.netPct > 0.0 && it.target.key !in running
        }.sortedByDescending { it.metrics.netPct }
            .take((MAX_EVIDENCE_FORWARD - eligible.count { it.assessment.verdict == LabVerdict.INSUFFICIENT && it.target.key in running }).coerceAtLeast(0))
        val wanted = winners + gathering
        if (wanted.isEmpty()) {
            forwardStatus = if (SelectedPairs.all().isEmpty())
                "No pairs are selected, so nothing can be forward-tested. Select the pairs to trade first."
            else "Nothing to forward-test yet: run a backtest on the selected pairs first. A strategy must be profitable or promising, or under-sampled without a loss; thin-sample candidates are also available through the promising/insufficient experiment action."
            return
        }
        val now = System.currentTimeMillis()
        var added = 0
        var provisional = 0
        for (r in wanted) {
            if (forwardEntries.containsKey(r.target.key)) continue
            val baseline = r.expectation ?: provisionalExpectation(r)
            val isProvisional = r.assessment.verdict == LabVerdict.INSUFFICIENT || r.expectation == null
            forwardEntries[r.target.key] = ForwardEntry(r.target, now, baseline, emptyList(), isProvisional)
            if (isProvisional) provisional++
            added++
        }
        save()
        publishForward()
        forwardStatus = "Forward testing $added new strateg${if (added == 1) "y" else "ies"} from now; $provisional use provisional baselines and are Demo-only, ${forwardEntries.size} in total. " +
            "Only candles that arrive after this moment count, and a trade is counted once it has closed. Provisional tests can never establish Live approval."
        refreshForward()
    }

    fun refreshForward() {
        scope.launch {
            try {
                forwardMutex.withLock { refreshForwardNow() }
            } catch (c: CancellationException) {
                throw c
            } catch (e: Exception) {
                forwardStatus = "Forward update failed: ${e.message ?: e.javaClass.simpleName}"
            }
        }
    }

    fun stopForward(key: String) {
        forwardEntries.remove(key)
        save()
        publishForward()
    }

    fun clearForward() {
        forwardEntries.clear()
        save()
        publishForward()
        forwardStatus = "All forward tests stopped."
    }

    /** Automatic forward-test refresh is disabled; this setter cannot enable background work. */
    @JvmName("applyForwardAuto")
    fun setForwardAuto(on: Boolean) {
        forwardAuto = false
        prefs?.edit()?.putBoolean(KEY_AUTO, false)?.putBoolean(KEY_AUTO_SET, true)?.apply()
    }

    private suspend fun refreshForwardNow() {
        val all = forwardEntries.values.toList()
        if (all.isEmpty()) { forwardStatus = "No forward tests are running."; return }
        // A forward test on a pair that is no longer selected is paused: kept as it is, not updated, resumed on reselection.
        val entries = all.filter { selectedForex(it.target.symbol) }
        val pausedCount = all.size - entries.size
        val pausedNote = if (pausedCount == 0) "" else " $pausedCount paused (pair not selected; trades kept)."
        if (entries.isEmpty()) { forwardStatus = "No forward test is on a selected pair, so nothing was updated.$pausedNote"; return }
        forwardStatus = "Updating ${entries.size} forward test(s) with the newest candles..."
        var newTrades = 0
        val problems = ArrayList<String>()
        val groups = entries.groupBy { Triple(it.target.kind, it.target.symbol, it.target.interval) }
        for ((group, list) in groups) {
            val (kind, symbol, interval) = group
            try {
                val klines = latestCandles(symbol, interval, 1000)
                if (klines.size < 250) {
                    problems += "$symbol $interval: only ${klines.size} candles received"
                    continue
                }
                val h1 = if (kind == LabKind.RETEST) Series.from(latestCandles(symbol, "1h", 500)) else null
                val minStart = list.minOf { it.startMs }
                val sessionsOnly = SessionStore.sessionsOnly
                val fresh = withContext(Dispatchers.Default) {
                    val whole = Series.from(klines)
                    freshTrades(kind, whole.slice(0, whole.size - 1), h1, list, minStart, sessionsOnly) { ensureActive() }
                }
                for (e in list) {
                    val computed = fresh[e.target.key]
                    if (computed == null) {
                        // A library strategy that did not vote in this window simply has nothing; the others should always produce a list.
                        if (e.target.kind == LabKind.BOOK || e.target.kind == LabKind.DEPARTMENT) {
                            problems += "${e.target.label} $symbol $interval: strategy not found, no trades can be computed"
                        }
                        continue
                    }
                    val add = computed.filter { it.entryMs >= e.startMs }
                    val known = e.trades.map { it.entryMs }.toHashSet()
                    val added = add.count { it.entryMs !in known }
                    if (added > 0) {
                        val merged = (e.trades + add).distinctBy { it.entryMs }.sortedBy { it.entryMs }.takeLast(FORWARD_CAP)
                        newTrades += added
                        forwardEntries[e.target.key] = e.copy(trades = merged)
                    }
                }
            } catch (c: CancellationException) {
                throw c
            } catch (e: Exception) {
                // One market failing must not stop the others; it is tried again on the next update and shown in the status.
                problems += "$symbol $interval: ${e.message ?: e.javaClass.simpleName}"
            }
        }
        save()
        publishForward()
        val tail = if (problems.isEmpty()) "" else
            " Problems: " + problems.take(MAX_PROBLEMS_SHOWN).joinToString("; ") +
                (if (problems.size > MAX_PROBLEMS_SHOWN) " (+${problems.size - MAX_PROBLEMS_SHOWN} more)" else "") + "."
        forwardStatus = "Updated ${entries.size} forward test(s) at ${LabReport.time(System.currentTimeMillis())}: $newTrades new closed trade(s).$pausedNote$tail"
    }

    /** Trades each forward strategy would have made, recomputed from the newest candles. */
    private fun freshTrades(
        kind: LabKind, s: Series, h1: Series?, list: List<ForwardEntry>, minStart: Long, sessionsOnly: Boolean, check: () -> Unit
    ): Map<String, List<LabTrade>> {
        val out = HashMap<String, List<LabTrade>>()
        when (kind) {
            LabKind.LIBRARY -> {
                val startIdx = s.t.indexOfFirst { it >= minStart }
                if (startIdx < 0) return out
                val from = maxOf(80, startIdx - 2)
                val votes = LabRunner.librarySignals(s, from, check)
                val atr = Indicators.atr(s.h, s.l, s.c, 14)
                for (e in list) {
                    val arr = votes[e.target.id] ?: continue
                    out[e.target.key] = LabRunner.libraryTrades(s, arr, atr, from, check)
                }
            }
            LabKind.DEPARTMENT -> for (e in list) {
                // A Day setup tested on its own (Magic Lines, session cycle, break-and-retest) or a whole department.
                val setup = LabSetup.byId(e.target.id)
                if (setup != null) {
                    out[e.target.key] = LabSetups.trades(s, setup, check)
                    continue
                }
                val dept = TradingDept.values().firstOrNull { it.name == e.target.id } ?: continue
                out[e.target.key] = LabRunner.deptTrades(DeptBacktester.run(dept, e.target.symbol, s, sessionsOnly), dept)
            }
            LabKind.RETEST -> if (h1 != null) {
                val trades = LabRunner.retestTrades(s, h1, check)
                for (e in list) out[e.target.key] = trades
            }
            LabKind.BOOK -> for (e in list) {
                val spec = AppGraph.strategyBook.get(e.target.id)?.spec ?: continue
                out[e.target.key] = LabRunner.bookTrades(s, spec)
            }
        }
        return out
    }

    private fun publishForward() {
        forward = forwardEntries.values.sortedBy { it.startMs }.map { ForwardView(it, ForwardCheck.compare(it.expectation, it.trades.map { t -> t.netPct })) }
    }

    /** The lab as text lines for the end-of-session PDF. */
    fun reportLines(): List<String> =
        listOf("Pairs analysed (selected only): ${SelectedPairs.describe()}") + listOfNotNull(coverage?.summary()) + LabReport.full(results, markets, forward)

    // ---- Persistence of forward tests --------------------------------------------------------------------------------

    private fun save() {
        try {
            prefs?.edit()?.putString(KEY_FORWARD, encode(forwardEntries.values))?.apply()
        } catch (_: Exception) {
            // A value that cannot be stored must not take the forward test (or the caller) down; the next save tries again.
        }
    }

    /** org.json refuses NaN and infinity, so a statistic that could not be computed is stored as zero. */
    private fun finite(d: Double): Double = if (d.isFinite()) d else 0.0

    private fun encode(list: Collection<ForwardEntry>): String = JSONArray().also { array ->
        list.forEach { e ->
            array.put(JSONObject()
                .put("kind", e.target.kind.name).put("id", e.target.id).put("label", e.target.label)
                .put("symbol", e.target.symbol).put("interval", e.target.interval).put("start", e.startMs)
                .put("expProvisional", e.expectationProvisional)
                .put("exp", e.expectation?.let { JSONObject().put("n", it.trades).put("avg", finite(it.averagePct)).put("win", finite(it.winRatePct)).put("sd", finite(it.stdevPct)) })
                .put("trades", JSONArray().also { rows ->
                    e.trades.forEach { t -> rows.put(JSONArray().put(t.entryMs).put(t.exitMs).put(t.side).put(finite(t.netPct)).put(t.reason)) }
                }))
        }
    }.toString()

    private fun decode(text: String): List<ForwardEntry>? = try {
        val array = JSONArray(text)
        (0 until array.length()).mapNotNull { i ->
            try {
                val o = array.getJSONObject(i)
                val target = LabTarget(LabKind.valueOf(o.getString("kind")), o.getString("id"), o.getString("label"), o.getString("symbol"), o.getString("interval"))
                val exp = o.optJSONObject("exp")?.let { Expectation(it.getInt("n"), it.getDouble("avg"), it.getDouble("win"), it.getDouble("sd")) }
                val rows = o.getJSONArray("trades")
                val trades = (0 until rows.length()).map { k ->
                    val r = rows.getJSONArray(k)
                    LabTrade(r.getLong(0), r.getLong(1), r.getInt(2), r.getDouble(3), r.getString(4))
                }
                ForwardEntry(target, o.getLong("start"), exp, trades, o.optBoolean("expProvisional", false))
            } catch (_: Exception) {
                null
            }
        }
    } catch (_: Exception) {
        null
    }
}
