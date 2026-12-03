package com.scalper.bot.desk

import android.content.Context
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.scalper.bot.agents.AgentActivityBus
import com.scalper.bot.data.MarketRepository
import com.scalper.bot.strategy.Series
import com.scalper.bot.trading.TradingDept
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.io.File

/** What the Home panel shows. Rebuilt after every desk pass. */
data class DeskView(
    val status: String = "Starting",
    val updatedMs: Long = 0L,
    val scans: List<DeskScan> = emptyList(),
    val board: List<RankedAgent> = emptyList(),
    val departments: List<DepartmentPerformance> = emptyList(),
    val events: List<DeskEvent> = emptyList(),
    val investigations: Map<String, FailureInvestigation> = emptyMap(),
    val openTrades: Int = 0,
    val nextResearchMs: Long = 0L
)

/**
 * Runs the trading desk in the background on real Bitget candles: reads the regime, collects agent signals, forward paper trades
 * them (see [ShadowBook]), judges the agents on those verified Demo results, and re-researches agents that are unproven or
 * suspended. Read-only market data; it never places an order, so it cannot affect Live or Demo execution or their risk limits.
 * State survives restarts in the app's private files directory.
 */
object DeskRuntime {
    val SYMBOLS: List<String> = TradingDept.allPairs

    /** Which departments' agents may paper trade a symbol. */
    fun departmentsFor(symbol: String): Set<Department> = buildSet {
        if (symbol in TradingDept.SCALPING.pairs) add(Department.SCALPING)
        if (symbol in TradingDept.DAY.pairs) add(Department.DAY_TRADING)
    }
    private const val BROKER = "Bitget"
    private const val INTERVAL = "5m"
    private const val CANDLES = 1000
    private const val PASS_MS = 60_000L
    /** Research looks at a fresh window at most this often, so repeated attempts cannot be used to fish for a lucky sealed result. */
    private const val RESEARCH_MS = 6 * 60 * 60_000L
    private const val TAG = "DeskRuntime"

    var view by mutableStateOf(DeskView())
        private set

    @Volatile private var started = false
    @Volatile private var researchRequested = false
    @Volatile private var lastResearchMs = 0L
    private var file: File? = null
    private var desk = TradingDesk()
    private var book = ShadowBook()
    private var lastScans = LinkedHashMap<String, DeskScan>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    @Synchronized
    fun start(context: Context) {
        if (started) return
        started = true
        val dir = File(context.applicationContext.filesDir, "desk")
        file = File(dir, "desk.tsv")
        try {
            val text = file?.takeIf { it.exists() }?.readText()
            // The file holds the desk (agents, outcomes, events) and, after a divider line, the open paper trades.
            val parts = text.orEmpty().split(DIVIDER, limit = 2)
            desk = DeskCodec.decode(parts.getOrNull(0))
            book = ShadowBook.decode(parts.getOrNull(1))
            lastResearchMs = desk.events().lastOrNull { it.kind == "RESEARCH" }?.atMs ?: 0L
        } catch (e: Exception) {
            Log.w(TAG, "Could not read saved desk state; starting fresh", e)
            desk = TradingDesk()
            book = ShadowBook()
        }
        publish("Waiting for the first market pass", 0L)
        scope.launch {
            while (isActive) {
                try {
                    pass()
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    Log.w(TAG, "desk pass failed", e)
                    publish("Pass failed: ${e.message ?: e.javaClass.simpleName}; retrying", System.currentTimeMillis())
                }
                delay(PASS_MS)
            }
        }
    }

    /** Asks for the lab to run on the next pass instead of waiting out the interval. */
    fun requestResearch() {
        researchRequested = true
    }

    private suspend fun pass() {
        val now = System.currentTimeMillis()
        val fetched = LinkedHashMap<String, Series>()
        for (symbol in SYMBOLS) {
            val klines = MarketRepository.klines(symbol, BROKER, INTERVAL, CANDLES)
            if (klines.size >= 60) fetched[symbol] = Series.from(klines)
        }
        if (fetched.isEmpty()) {
            publish("Market data unavailable; retrying", now)
            return
        }

        val needsResearch = desk.agents().any { it.status == AgentStatus.UNPROVEN || it.status == AgentStatus.SUSPENDED }
        if (researchRequested && !needsResearch) researchRequested = false
        val due = researchRequested || now - lastResearchMs >= RESEARCH_MS
        var researchNote = ""
        val primary = fetched[SYMBOLS.first()] ?: fetched.values.first()
        if (needsResearch && due) {
            researchRequested = false
            lastResearchMs = now
            val results = desk.research(primary.slice(0, primary.size - 1), now)
            val promoted = results.count { it.promoted }
            researchNote = "Research: ${results.size} agent(s) tried, $promoted promoted"
            desk.logResearch(now, researchNote)
        }

        lastScans = LinkedHashMap()
        for ((symbol, series) in fetched) {
            val r = DeskCycle.step(desk, book, symbol, series, now, departmentsFor(symbol)) ?: continue
            lastScans[symbol] = r.scan
        }
        // Every status change made during this pass (research and trade results alike) carries this pass's timestamp.
        desk.events().filter { it.atMs == now && it.kind in ANNOUNCED }
            .forEach { AgentActivityBus.operation("DESK", "DESK ${it.kind}", "${it.agentId}: ${it.detail}") }
        save()
        publish(researchNote.ifEmpty { "Watching ${fetched.keys.joinToString(", ")} on live ${INTERVAL} candles" }, now)
    }

    private fun publish(status: String, now: Long) {
        val agents = desk.agents()
        view = DeskView(
            status = status,
            updatedMs = now,
            scans = lastScans.values.toList(),
            board = desk.leaderboard(),
            departments = desk.departments(),
            events = desk.events().takeLast(15).reversed(),
            investigations = agents.mapNotNull { a -> desk.investigation(a.id)?.let { a.id to it } }.toMap(),
            openTrades = book.openCount(),
            nextResearchMs = lastResearchMs + RESEARCH_MS
        )
    }

    private fun save() {
        val f = file ?: return
        try {
            f.parentFile?.mkdirs()
            val tmp = File(f.parentFile, "desk.tsv.tmp")
            tmp.writeText(DeskCodec.encode(desk) + DIVIDER + "\n" + book.encode())
            if (!tmp.renameTo(f)) {
                f.writeText(tmp.readText())
                tmp.delete()
            }
        } catch (e: Exception) {
            Log.w(TAG, "Could not save desk state", e)
        }
    }

    private const val DIVIDER = "\n#SHADOW"
    private val ANNOUNCED = setOf("PROMOTED", "REQUALIFIED", "ACTIVATED", "SUSPENDED")
}
