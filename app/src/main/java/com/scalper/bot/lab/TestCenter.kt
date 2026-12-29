package com.scalper.bot.lab

import android.content.Context
import android.content.SharedPreferences
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.scalper.bot.trading.BacktestData
import com.scalper.bot.trading.ForexBacktestTrade
import com.scalper.bot.trading.ForexOpenTrade
import com.scalper.bot.trading.TradingUniverse
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Runs the Backtest and Forward test buttons and keeps every result on the device. Places no orders. */
object TestCenter {
    private const val PREFS = "jp_sigma_tests"
    private const val KEY_RUNS = "runs_v1"
    private const val KEY_START = "forward_start"
    private const val KEY_FORWARD = "forward_trades"
    private const val RUNS_PER_KIND = 10
    private const val TRADES_PER_RUN = 200
    private const val SAVED_FORWARD_TRADES = 1000
    val PERIODS = listOf(7, 30, 50)

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var prefs: SharedPreferences? = null
    private var job: Job? = null
    private var forwardSaved: List<ForexBacktestTrade> = emptyList()

    var days by mutableStateOf(30)
    var running by mutableStateOf<TestKind?>(null)
        private set
    var status by mutableStateOf("")
        private set
    /** Newest first. */
    var runs by mutableStateOf<List<TestRun>>(emptyList())
        private set
    var forwardStartMs by mutableStateOf(0L)
        private set

    @Synchronized
    fun init(context: Context) {
        if (prefs != null) return
        val p = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        prefs = p
        forwardStartMs = p.getLong(KEY_START, 0L)
        forwardSaved = runCatching { trades(JSONArray(p.getString(KEY_FORWARD, "[]"))) }.getOrDefault(emptyList())
        runs = runCatching {
            val a = JSONArray(p.getString(KEY_RUNS, "[]"))
            (0 until a.length()).mapNotNull { i -> runCatching { decode(a.getJSONObject(i)) }.getOrNull() }
        }.getOrDefault(emptyList())
    }

    fun runBacktest() {
        val period = days
        start(TestKind.BACKTEST) {
            val now = System.currentTimeMillis()
            test(TestKind.BACKTEST, now - period * TestRuns.DAY_MS, now)
        }
    }

    /** The first tap starts the test from that moment; later taps bring it up to date. */
    fun runForward() {
        start(TestKind.FORWARD) {
            val now = System.currentTimeMillis()
            if (forwardStartMs == 0L) {
                forwardStartMs = now
                forwardSaved = emptyList()
                prefs?.edit()?.putLong(KEY_START, now)?.remove(KEY_FORWARD)?.apply()
            }
            val started = forwardStartMs
            val from = TestRuns.forwardFrom(started, forwardSaved, now)
            val run = test(TestKind.FORWARD, from, now) ?: return@start null
            val all = TestRuns.merge(forwardSaved, run.trades, run.fromMs)
            // The take-profit-only view is rebuilt from the replay window alone.
            forwardSaved = all.takeLast(SAVED_FORWARD_TRADES)
            prefs?.edit()?.putString(KEY_FORWARD, array(forwardSaved).toString())?.apply()
            run.copy(fromMs = if (from == started) run.fromMs else started, trades = all)
        }
    }

    fun cancel() { job?.cancel() }

    fun stopForward() {
        if (running != null) return
        forwardStartMs = 0L
        forwardSaved = emptyList()
        prefs?.edit()?.remove(KEY_START)?.remove(KEY_FORWARD)?.apply()
        status = "Forward test stopped. Its past results are kept below; the next tap starts a new one."
    }

    private fun start(kind: TestKind, work: suspend () -> TestRun?) {
        if (running != null) return
        running = kind
        status = "${kind.label}: reading ${TradingUniverse.ONLY_SYMBOL} candles from Bitget..."
        job = scope.launch {
            try {
                val run = work()
                if (run == null) {
                    status = "${kind.label} did not run: not enough Bitget candle history could be read. Check the connection and try again."
                } else {
                    val kept = (listOf(run.copy(trades = run.trades.takeLast(TRADES_PER_RUN))) + runs)
                    runs = TestKind.values().flatMap { k -> kept.filter { it.kind == k }.take(RUNS_PER_KIND) }.sortedByDescending { it.atMs }
                    save()
                    status = "${kind.label} finished at ${time(run.atMs)}: ${run.trades.size} closed trade(s)."
                }
            } catch (c: CancellationException) {
                status = "${kind.label} cancelled."
                throw c
            } catch (e: Exception) {
                status = "${kind.label} failed: ${e.message ?: e.javaClass.simpleName}"
            } finally {
                running = null
            }
        }
    }

    private suspend fun test(kind: TestKind, fromMs: Long, nowMs: Long): TestRun? {
        val symbol = TradingUniverse.ONLY_SYMBOL
        val h1 = BacktestData.forex(symbol, "1h", TestRuns.h1Target(fromMs, nowMs))
        val m5 = BacktestData.forex(symbol, "5m", TestRuns.m5Target(fromMs, nowMs))
        status = "${kind.label}: replaying the strategy..."
        return withContext(Dispatchers.Default) { TestRuns.replay(kind, h1, m5, fromMs, nowMs) { ensureActive() } }
    }

    fun time(ms: Long): String = SimpleDateFormat("d MMM HH:mm", Locale.US).format(Date(ms))

    private fun pct(v: Double) = String.format(Locale.US, "%+.2f%%", v)

    /** The result of one run in plain lines, used by the screen and by reports. */
    fun summary(r: TestRun): List<String> {
        val s = r.stats
        val n = r.noStopStats
        val lines = ArrayList<String>()
        lines += if (r.candles == 0) "Watching from ${time(r.fromMs)}: no new M5 candle has closed yet"
            else "Period ${time(r.fromMs)} to ${time(r.toMs)} (${r.candles} M5 candles)"
        lines += if (s.trades == 0) "With stop-loss: no closed trades yet" else
            "With stop-loss: ${s.trades} closed, ${s.wins} won, ${s.losses} lost (${String.format(Locale.US, "%.0f", s.winRatePct)}% won), net ${pct(s.netPct)}"
        if (s.trades > 0) lines += "Average ${pct(s.averagePct)} per trade; profit factor " +
            (s.profitFactor?.let { String.format(Locale.US, "%.2f", it) } ?: "n/a (no losses)") +
            "; biggest drop ${String.format(Locale.US, "%.2f%%", s.maxDrawdownPct)}"
        r.open?.let { lines += "Open now: " + openLine(it) }
        lines += "As Live orders are sent (take-profit only): ${n.trades} closed, net ${pct(n.netPct)}" +
            (r.noStopOpen?.let { "; 1 still open at ${pct(it.netPct)}" } ?: "") +
            "; worst move against a trade ${String.format(Locale.US, "%.2f%%", n.worstAdversePct)}"
        lines += "Strategy now: ${r.nowNote}"
        if (s.trades < 30) lines += "Fewer than 30 closed trades: too few to judge the strategy."
        return lines
    }

    fun openLine(t: ForexOpenTrade): String =
        "${t.side} from ${time(t.entryAt)} at ${String.format(Locale.US, "%.5f", t.entry)}, ${pct(t.netPct)} after costs"

    fun tradeLine(t: ForexBacktestTrade): String =
        "${time(t.entryAt)}  ${t.side}  ${String.format(Locale.US, "%.5f to %.5f", t.entry, t.exit)}  ${pct(t.netPct)}"

    fun reportLines(): List<String> = TestKind.values().flatMap { kind ->
        val r = runs.firstOrNull { it.kind == kind } ?: return@flatMap emptyList()
        listOf("Latest ${kind.label.lowercase()}, run ${time(r.atMs)}") + summary(r).map { "  $it" }
    }

    // ---- Storage -----------------------------------------------------------------------------------------------------

    private fun save() {
        runCatching { prefs?.edit()?.putString(KEY_RUNS, JSONArray().also { a -> runs.forEach { a.put(encode(it)) } }.toString())?.apply() }
    }

    private fun array(list: List<ForexBacktestTrade>) = JSONArray().also { a ->
        list.forEach {
            a.put(JSONArray().put(it.side).put(it.entryAt).put(it.exitAt).put(it.entry).put(it.exit)
                .put(it.grossPct).put(it.netPct).put(it.result).put(it.adversePct))
        }
    }

    private fun trades(a: JSONArray): List<ForexBacktestTrade> = (0 until a.length()).map { i ->
        val r = a.getJSONArray(i)
        ForexBacktestTrade(TradingUniverse.ONLY_SYMBOL, r.getString(0), r.getLong(1), r.getLong(2), r.getDouble(3),
            r.getDouble(4), r.getDouble(5), r.getDouble(6), r.getString(7), r.getDouble(8))
    }

    private fun open(t: ForexOpenTrade?): JSONObject? = t?.let {
        JSONObject().put("side", it.side).put("at", it.entryAt).put("entry", it.entry).put("stop", it.stop ?: 0.0)
            .put("target", it.target).put("last", it.last).put("net", it.netPct).put("adverse", it.adversePct)
    }

    private fun open(o: JSONObject?): ForexOpenTrade? = o?.let {
        ForexOpenTrade(it.getString("side"), it.getLong("at"), it.getDouble("entry"), it.getDouble("stop").takeIf { s -> s > 0.0 },
            it.getDouble("target"), it.getDouble("last"), it.getDouble("net"), it.getDouble("adverse"))
    }

    private fun encode(r: TestRun) = JSONObject().put("kind", r.kind.name).put("at", r.atMs).put("from", r.fromMs)
        .put("to", r.toMs).put("candles", r.candles).put("trades", array(r.trades)).put("open", open(r.open))
        .put("noStopTrades", array(r.noStopTrades.takeLast(TRADES_PER_RUN))).put("noStopOpen", open(r.noStopOpen)).put("now", r.nowNote)

    private fun decode(o: JSONObject) = TestRun(
        TestKind.valueOf(o.getString("kind")), o.getLong("at"), o.getLong("from"), o.getLong("to"), o.getInt("candles"),
        trades(o.getJSONArray("trades")), open(o.optJSONObject("open")), trades(o.getJSONArray("noStopTrades")),
        open(o.optJSONObject("noStopOpen")), o.getString("now")
    )
}
