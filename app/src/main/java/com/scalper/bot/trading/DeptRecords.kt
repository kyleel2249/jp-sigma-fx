package com.scalper.bot.trading

import android.content.Context
import android.content.SharedPreferences
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.scalper.bot.data.MarketRepository
import com.scalper.bot.strategy.Series
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/** Durable department results, news pauses and on-demand backtests, observable by Compose. */
object DeptRecords {
    private const val CAP = 3000
    private var file: File? = null
    private var prefs: SharedPreferences? = null
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    var trades by mutableStateOf<List<DeptTrade>>(emptyList())
        private set
    var backtests by mutableStateOf<List<BacktestReport>>(emptyList())
        private set
    var backtestStatus by mutableStateOf("")
        private set
    var newsText by mutableStateOf("")
        private set
    var pausedUntilMs by mutableStateOf(0L)
        private set

    @Synchronized
    fun init(context: Context) {
        if (file != null) return
        val app = context.applicationContext
        val f = File(app.filesDir, "departments/trades.tsv")
        file = f
        trades = try { if (f.isFile) f.readLines().mapNotNull { DeptTradeCodec.decode(it) }.takeLast(CAP) else emptyList() } catch (_: Exception) { emptyList() }
        val p = app.getSharedPreferences("jp_sigma_news", Context.MODE_PRIVATE)
        prefs = p
        newsText = p.getString("events", "").orEmpty()
        pausedUntilMs = p.getLong("until", 0L)
    }

    @Synchronized
    fun add(t: DeptTrade) {
        if (!t.netPct.isFinite()) return
        trades = (trades + t).takeLast(CAP)
        val f = file ?: return
        try {
            f.parentFile?.mkdirs()
            f.writeText(trades.joinToString("") { DeptTradeCodec.encode(it) + "\n" })
        } catch (_: Exception) { /* kept in memory for this run */ }
    }

    fun setNews(text: String) {
        newsText = text
        prefs?.edit()?.putString("events", text)?.apply()
    }

    fun pauseFor(ms: Long) {
        pausedUntilMs = if (ms <= 0L) 0L else System.currentTimeMillis() + ms
        prefs?.edit()?.putLong("until", pausedUntilMs)?.apply()
    }

    fun blackout(nowMs: Long): String? = NewsBlackout.active(NewsBlackout.parse(newsText), pausedUntilMs, nowMs)

    /** Replays every enabled department pair on the latest candles the market feed returns. */
    fun runBacktests() {
        if (backtestStatus.startsWith("Running")) return
        scope.launch {
            val out = ArrayList<BacktestReport>()
            try {
                val cfg = DepartmentStore.config
                for (dept in TradingDept.values().filter { cfg.enabled(it) }) {
                    for (symbol in dept.pairs) {
                        backtestStatus = "Running ${dept.label} $symbol..."
                        val klines = MarketRepository.klines(symbol, ExchangePolicy.LABEL, dept.interval, 1000)
                        if (klines.size < 500) continue
                        val sessionsOnly = SessionStore.sessionsOnly
                        out += withContext(Dispatchers.Default) {
                            val s = Series.from(klines)
                            DeptBacktester.run(dept, symbol, s.slice(0, s.size - 1), sessionsOnly)
                        }
                        backtests = out.toList()
                    }
                }
                backtestStatus = "Done: ${out.size} pair run(s). Fees and slippage included."
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                backtestStatus = "Backtest failed: ${e.message ?: e.javaClass.simpleName}"
            }
        }
    }
}
