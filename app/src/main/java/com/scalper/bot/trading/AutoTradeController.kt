package com.scalper.bot.trading

import com.scalper.bot.history.DecisionAudit
import com.scalper.bot.history.AuditClassifier
import com.scalper.bot.history.AuditCondition
import com.scalper.bot.history.AuditStage
import com.scalper.bot.history.AuditOutcome
import com.scalper.bot.desk.DeskRuntime
import com.scalper.bot.desk.DeskNotifier
import android.content.Context
import android.content.SharedPreferences
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.SnapshotStateList
import com.scalper.bot.AppGraph
import com.scalper.bot.agents.AgentCycleRunner
import com.scalper.bot.agents.AgentCycle
import com.scalper.bot.agents.toContextInputs
import com.scalper.bot.agents.Gates
import com.scalper.bot.data.ApiClient
import com.scalper.bot.data.AuthRepository
import com.scalper.bot.agents.AgentActivityBus
import com.scalper.bot.agents.CycleDecision
import com.scalper.bot.agents.CycleReport
import com.scalper.bot.data.BitgetStream
import com.scalper.bot.data.ExecutionRepository
import com.scalper.bot.data.FeedBreaker
import com.scalper.bot.data.FeedValidator
import com.scalper.bot.data.FxFeed
import com.scalper.bot.data.FxRepository
import com.scalper.bot.data.RetestDataRequirements
import com.scalper.bot.data.Kline
import com.scalper.bot.data.ForexMarketUniverse
import com.scalper.bot.data.MarketRepository
import com.scalper.bot.data.InstrumentRepository
import com.scalper.bot.data.TradingModeStore
import com.scalper.bot.trading.ForexPairStore
import com.scalper.bot.desk.intel.DepthTracker
import com.scalper.bot.engine.ActiveScalpPosition
import com.scalper.bot.engine.AutonomousTradeEngine
import com.scalper.bot.engine.AutonomousTradeState
import com.scalper.bot.engine.TradableCandidate
import com.scalper.bot.engine.TradeSignalType
import com.scalper.bot.history.TradeHistory
import com.scalper.bot.history.EventType
import com.scalper.bot.history.JournalEvent
import com.scalper.bot.agents.CriticDesk
import com.scalper.bot.agents.SessionRuntime
import com.scalper.bot.council.CouncilStore
import com.scalper.bot.agents.CriticLab
import com.scalper.bot.agents.TradeContext
import com.scalper.bot.agents.TradeContexts
import com.scalper.bot.agents.LossQueue
import com.scalper.bot.agents.PendingLoss
import com.scalper.bot.agents.RuleText
import com.scalper.bot.strategy.CompiledStrategy
import com.scalper.bot.strategy.Series
import com.scalper.bot.strategy.StrategySpec
import com.scalper.bot.strategy.StrategyCodec
import org.json.JSONObject
import com.scalper.bot.risk.OrderIntent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.util.Locale
import kotlin.math.abs

/** The pair the auto-trader most recently committed to; the Trade screen mirrors it into its price/header fields. */
data class PickedPair(val symbol: String, val broker: String, val price: Double)

/**
 * Process-wide owner of the autonomous trading loop.
 *
 * The loop used to live inside the Trade screen's composition, so it stopped (and its open-position state and settings were
 * lost) whenever the user switched tabs, and Android froze it when the app was backgrounded or the phone was locked.
 * It now runs in an app-level coroutine scope, kept alive by [AutoTradeService] (foreground service + wake lock), and its
 * state is persisted so it can resume after a process kill. UI screens only observe and send commands.
 *
 * Live execution uses the same continuous agent loop, with new entries only when the FX market is open.
 * Entries are allowed in every session; existing positions continue to be managed while the market is closed to new ones. Day Trading uses closed 15m institutional/SMC
 * confluence, while every Live order still passes the [SafetyGate], the order ledger and exchange-side TP/SL; prices/PnL are never
 * fabricated when the feed is down.
 */
object AutoTradeController {
    private const val PREFS = "jp_sigma_autotrade"
    private const val KEY_SNAPSHOT = "snapshot"
    private const val TICK_MS = 3000L
    private const val MAX_CONSECUTIVE_ERRORS = 10
    private const val MAX_LOG_LINES = 500
    private const val MIN_PART_CAPITAL_USD = 0.05
    private const val PURE_BATCH = 8
    /** A book this wide is refused in both entry policies. */
    private const val MAX_OPEN_SPREAD_BPS = 25.0

    /** After a process restart, Live positions remain exchange-managed and are reconciled from Bitget. */
    private const val RESUME_LIVE_AFTER_PROCESS_DEATH = true

    /** Pause between Live entry attempts (accepted, rejected or risk-blocked) so the bot never hammers the exchange. */



    // ---- Observable state (Compose reads these directly) -------------------------------------------------------------
    var isRunning by mutableStateOf(false)
        private set
    var pickedPair by mutableStateOf<PickedPair?>(null)
        private set
    var config by mutableStateOf(AutoConfig())
        private set
    /** Summary of a Live order awaiting the user's broker-terminal reconciliation; blank when none. */
    var liveOrderNotice by mutableStateOf("")
    val logs: SnapshotStateList<String> = mutableStateListOf()

    // ---- Per-position bookkeeping (read by the loop, persisted in the snapshot) --------------------------------------
    private val usedSignals = HashMap<String, Long>()
    private val deptScanAt = HashMap<TradingDept, Long>()
    private val dayBotActivity = HashMap<String, String>()
    private val depth = HashMap<String, DepthTracker>()
    private val returns = HashMap<String, DoubleArray>()
    private val candleRotation = CandleRotation()
    private var pureCursor = 0
    private var lastSessionLabel = ""
    private var lastStudyMs = 0L
    private var lastCriticMs = 0L
    private var studyKey = ""
    private val studied = HashSet<String>()
    private var briefCursor = 0

    private const val STUDY_INTERVAL_MS = 20_000L
    private const val CRITIC_INTERVAL_MS = 60_000L
    private const val STUDY_PAIRS = 30
    private val JOURNAL_TAGS = listOf("[GOLD", "[RETEST", "[ORDER", "[LIVE", "[PURE OPEN", "[PURE RESULT", "[PURE TEST", "[CLOSED", "[MANUAL", "[TRAILING", "[DEPT", "[REPORT", "[RISK", "[TARGET PLAN", "[INSTITUTIONAL", "[AMD", "[INTELLIGENCE", "[STRATEGY", "[AUTO")

    private val VETO_TAGS = listOf("[AMD VETO", "[ORDER FLOW BLOCK", "[ORDER REJECTED", "[STRATEGY CONFLICT", "[STRATEGY LIBRARY BLOCK",
        "[INTELLIGENCE BLOCK", "[INTELLIGENCE VETO", "[TARGET PLAN BLOCK", "[RISK BLOCKED")

    /** Wall-clock time of the last completed loop pass; shown in the notification so a stalled loop is visible. */
    @Volatile var lastTickAtMs: Long = 0L
        private set

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val tickMutex = Mutex()
    private var job: Job? = null
    @Volatile private var generation = 0
    private var consecutiveErrors = 0
    private val staleLogged = HashSet<String>()
    private val unavailableLogged = HashSet<String>()

    @Volatile private var appContext: Context? = null
    private var prefs: SharedPreferences? = null

    // ---- Lifecycle ---------------------------------------------------------------------------------------------------

    /** Idempotent. Call after [TradingModeStore.init] and after the agents hub store is attached (AppGraph does). */
    @Synchronized
    fun init(context: Context) {
        if (appContext != null) return
        val app = context.applicationContext
        appContext = app
        prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        // Surface actual exchange lifecycle changes; never infer a fill from an order submission.
        OrderLedger.observer = { old, next ->
            val ctx = appContext
            if (ctx != null && next.mode == TradingModeStore.LIVE) {
                if (next.state == OrderState.CONFIRMED && old?.state != OrderState.CONFIRMED) {
                    TradePositionNotifier.liveOpened(ctx, next)
                } else if (next.state == OrderState.SENT && old?.state != OrderState.SENT) {
                    TradePositionNotifier.liveProgress(ctx, next, "SUBMITTED • exchange acknowledgement pending")
                } else if (next.state == OrderState.AMBIGUOUS && old?.state != OrderState.AMBIGUOUS) {
                    TradePositionNotifier.liveProgress(ctx, next, "OUTCOME UNKNOWN • reconciliation required; do not resubmit")
                } else if (next.protectionVerified && old?.protectionVerified != true) {
                    TradePositionNotifier.liveProgress(ctx, next, "EXCHANGE PROTECTIVE ORDERS VERIFIED")
                } else if (next.partialState != null && next.partialState != old?.partialState) {
                    TradePositionNotifier.liveProgress(ctx, next, "PARTIAL EXIT STATE: ${next.partialState}")
                } else if (next.state == OrderState.CLOSED && old?.state != OrderState.CLOSED) {
                    TradePositionNotifier.liveAwaitingClosePnl(ctx, next)
                } else if (next.state == OrderState.REJECTED && old?.state != OrderState.REJECTED) {
                    TradePositionNotifier.liveRejected(ctx, next)
                }
            }
        }
        TradingSettings.init(app)
        EntryPolicy.attach(prefs?.getString("entry_policy", null)) { prefs?.edit()?.putString("entry_policy", it)?.apply() }
        // No more strategy specifications to meet: OPEN is applied once to every install, so a saved STRICT choice from an earlier configuration does not keep refusing Live entries.
        if (prefs?.getBoolean("entry_policy_open_v1", false) != true) {
            EntryPolicy.select(EntryPolicyMode.OPEN)
            prefs?.edit()?.putBoolean("entry_policy_open_v1", true)?.apply()
        }
        InstrumentRepository.init(app)
        DepartmentStore.init(app)
        DayStyleStore.init(app)
        com.scalper.bot.lab.StrategyLab.init(app)
        RetestStore.init(app)
        DeptRecords.init(app)
        TradeHistory.init(app)
        // Bring saved history back on screen; the full record stays on disk.
        logs.addAll(TradeHistory.recent(MAX_LOG_LINES - logs.size).map { it.message }.filterNot { it.startsWith("[FLOOR]") })
        // Older builds paused Live trading until the user acknowledged an order. That gate is gone, so a leftover flag must not block anything.
        if (TradingModeStore.pendingLiveOrder() != null) {
            TradingModeStore.clearPendingLiveOrder()
            log("[LIVE] Cleared a legacy 'awaiting reconciliation' flag; Live auto-trading no longer pauses after an order.")
        }
        liveOrderNotice = ""
        log("[OBJECTIVE] PROFIT-FIRST MULTI-DEPARTMENT TRADING: Day Trading uses closed 15m institutional intelligence, SMC structure, liquidity and FVG/OB confluence; automated entries only during London and New York with one-hour pre-session study. Sydney and Asia are observation-only. Shared Live risk, exposure, duplicate-order and exchange-side protection gates remain authoritative.")
        log("[ENTRY POLICY] ${EntryPolicy.mode}: " + if (EntryPolicy.open) "strategy verdicts are recorded and do not refuse entries; money protections still apply." else "every strategy check must pass.")
        log("[SCANNER READY] Institutional 15m Day Trading squad and independent Scalping department are ready; entries are session-gated.")
        restore()
    }

    private fun restore() {
        val cutover = TradingModeStore.purgeLegacySimulationState()
        val snap = AutoTradeSnapshot.fromJson(prefs?.getString(KEY_SNAPSHOT, null)) ?: return
        config = snap.config
        usedSignals.putAll(snap.usedSignals)
        // Persist the empty local-position set even when the old snapshot was already marked Live.
        persist(running = false)
        if (cutover) {
            log("[LIVE ONLY] Legacy simulated state has been purged. Auto is OFF; exchange execution requires explicit start.")
            persist(running = false)
            return
        }
        if (!snap.wasRunning) return
        val mode = TradingModeStore.current()
        when {
            mode == TradingModeStore.LIVE && !RESUME_LIVE_AFTER_PROCESS_DEATH -> {
                log("[AUTO] The app restarted while Live auto-trading was on. It was NOT resumed; switch Auto on again when ready.")
                persist(running = false)
            }
            else -> {
                log("[AUTO RESUMED] Background auto-trading resumed after the app was restarted.")
                begin()
            }
        }
    }

    /** Turn auto-trading on. Returns false (with a log line) when it is not allowed right now. */
    fun start(): Boolean {
        if (appContext == null) return false
        if (isRunning) return true
        AgentActivityBus.operation(stage = "BOT STARTED", detail = "Autonomous ${TradingModeStore.current()} loop started; background service requested.")
        log("[AUTO STARTED] ${universeLine()} Multiple positions may be open at once (min $1 capital). Keeps running in the background.")
        begin()
        if (TradingModeStore.current() == TradingModeStore.LIVE) reportLiveReadiness()
        return true
    }

    /** Right after the switch is turned on in Live, says what (if anything) would stop an order. */
    private fun reportLiveReadiness() {
        scope.launch {
            val hasKeys = withContext(Dispatchers.IO) { AppGraph.secureStore?.has(ExchangePolicy.ONLY_EXCHANGE) == true }
            val probeSymbol = TradingUniverse.symbols.firstOrNull()
            if (probeSymbol == null) {
                log("[LIVE CHECK] No perpetual pair is selected, so no market data was read and no perpetual order can be sent. Select a pair in Pairs to trade.")
                return@launch
            }
            val marketOk = try {
                AppGraph.hub.marketContext(probeSymbol, ExchangePolicy.LABEL).oracleMarketStatus == "ok"
            } catch (e: CancellationException) { throw e } catch (_: Exception) { false }
            val blockers = LiveAutoPolicy.blockers(System.currentTimeMillis(), TradingSettings.deviceExecution, hasKeys, marketOk)
            if (blockers.isEmpty()) log("[LIVE CHECK] Auto is on and Live orders are allowed. Orders are sent when a signal passes the strategy and risk checks.")
            else blockers.forEach { log("[LIVE CHECK] $it") }
        }
    }

    private fun begin() {
        consecutiveErrors = 0
        staleLogged.clear()
        unavailableLogged.clear()
        deptScanAt.clear()
        dayBotActivity.clear()
        candleRotation.clear()
        isRunning = true
        persist()
        val ctx = appContext
        if (ctx != null && !AutoTradeService.start(ctx)) {
            log("[BACKGROUND] Android refused to start the keep-alive service; auto-trading will pause when the app is minimised.")
        }
        val gen = ++generation
        job?.cancel()
        job = scope.launch { runLoop(gen) }
    }

    /** Turn auto-trading off. An open exchange position is not closed implicitly. */
    fun stop(reason: String? = null) {
        AgentActivityBus.operation(stage = "BOT STOPPED", detail = reason ?: "Autonomous loop stopped by user.")
        if (reason != null) log(reason)
        generation++
        isRunning = false
        job?.cancel()
        job = null
        BitgetStream.stop()
        persist()
        appContext?.let { AutoTradeService.stop(it) }
    }

    fun updateConfig(next: AutoConfig) {
        config = next.sanitized()
        if (isRunning) persist()
    }

    /** One-line status for the foreground notification. */
    fun statusLine(): String {
        val mode = TradingModeStore.current().uppercase(Locale.US)
        val liveOpen = OrderLedger.openLive().size
        val session = if (SessionStore.sessionsOnly) " • " + SessionSchedule.status(System.currentTimeMillis()).label else ""
        val base = if (liveOpen > 0) "$mode • $liveOpen open on exchange • scanning markets" else "$mode • scanning markets"
        val age = if (lastTickAtMs > 0L) ((System.currentTimeMillis() - lastTickAtMs) / 1000L).coerceAtLeast(0L) else null
        return (if (age != null) "$base • checked ${age}s ago" else base) + session
    }

    // ---- Loop --------------------------------------------------------------------------------------------------------

    private suspend fun runLoop(gen: Int) {
        while (isRunning && gen == generation) {
            delay(TICK_MS + backoffMs())
            if (!isRunning || gen != generation) return
            try {
                tickMutex.withLock {
                    if (isRunning && gen == generation) tick(config, TradingModeStore.current())
                }
                consecutiveErrors = 0
                lastTickAtMs = System.currentTimeMillis()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                consecutiveErrors++
                Audit.broken("MARKET", "Auto-trading loop", e.message ?: e.javaClass.simpleName, TradingModeStore.current(), stage = AuditStage.SYSTEM)
                log("[AUTO ERROR] ${e.message ?: e.javaClass.simpleName} ($consecutiveErrors/$MAX_CONSECUTIVE_ERRORS)")
                if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
                    halt("[AUTO HALTED] Too many consecutive errors. Auto-trading stopped for safety; review the logs.")
                    return
                }
            }
        }
    }

    private fun backoffMs(): Long = (consecutiveErrors * TICK_MS).coerceAtMost(30_000L)

    /** Stops from inside the loop. Does not cancel the running coroutine, so an in-flight step finishes cleanly. */
    private fun halt(message: String) {
        log(message)
        TelegramBridge.alert(message)
        BitgetStream.stop()
        generation++
        isRunning = false
        persist()
        appContext?.let { AutoTradeService.stop(it) }
    }

    private suspend fun tick(cfg: AutoConfig, mode: String) {
        val now = System.currentTimeMillis()
        val status = SessionSchedule.status(now)
        if (SessionStore.sessionsOnly) announce(status)
        // Simulated/local positions are retired. Open Live positions are managed from the exchange order ledger.
        if (now - lastCriticMs >= CRITIC_INTERVAL_MS) {
            lastCriticMs = now
            reviseNextLoss()
        }
        if (status.studying.isNotEmpty() && now - lastStudyMs >= STUDY_INTERVAL_MS) {
            lastStudyMs = now
            study(status, cfg)
        }
        if (!entriesAllowed()) {
            Audit.note("MARKET", "Session clock", AuditOutcome.REJECTED, "No new entries: the FX market is closed or rolling over", AuditStage.SYSTEM, mode)
            return
        }
        val departments = DepartmentStore.config
        val deptStrategies = usesDepartmentStrategies(departments, mode)
        if (deptStrategies) {
            BitgetStream.ensure((departments.activePairs().filter { TradingUniverse.allows(it) } + OrderFlowHub.tracked()).toSet())
            scanDepartments(cfg, mode, departments)
        } else {
            // Agents still need real prints and depth for the symbols they are analysing.
            val wanted = OrderFlowHub.tracked()
            if (wanted.isEmpty()) BitgetStream.stop() else BitgetStream.ensure(wanted)
        }
        // Legacy scalp/CFD and parallel Forex runners are disabled; the MTF scan above owns all entries.
    }

    private fun usesDepartmentStrategies(d: DepartmentConfig, mode: String): Boolean =
        d.universe == PairUniverse.DEPARTMENTS && d.enabled(TradingDept.DAY)

    private fun universeLine(): String {
        val d = DepartmentStore.config
        return if (d.universe == PairUniverse.DEPARTMENTS) "Trading the department pairs: ${d.activePairs().joinToString { it.removeSuffix("USDT") }}."
        else "Scanning the Bitget perpetual universe; entries limited to ${TradingUniverse.label}."
    }

    /** Restricts scanner candidates to the department pairs unless the full-universe scanner is selected. */
    private fun inUniverse(candidates: List<TradableCandidate>): List<TradableCandidate> {
        val d = DepartmentStore.config
        // GBPUSD/GBPUSDT are reserved for the GBPUSD Multi-Timeframe Strategy; no other strategy may scan or enter them.
        val tradable = candidates.filter { TradingUniverse.allows(it.symbol) && !GbpUsdStrategyLock.disabledFor(it.symbol) }
        if (d.universe == PairUniverse.FULL_SCANNER) return tradable
        val pairs = d.activePairs()
        return tradable.filter { it.symbol in pairs }
    }

    private fun entriesAllowed(): Boolean {
        val now = System.currentTimeMillis()
        if (TradingModeStore.current() == TradingModeStore.LIVE && LiveAutoPolicy.weekendClosed(now)) return false
        return ForexAutoTradePolicy.windowOpen(now)
    }

    private fun announce(status: SessionStatus) {
        if (status.label == lastSessionLabel) return
        lastSessionLabel = status.label
        val (next, at) = SessionSchedule.upcoming(System.currentTimeMillis())
        val minutes = (at - System.currentTimeMillis()) / 60_000L
        val text = "${status.label}. Next open: ${next.label} in ${minutes / 60}h ${minutes % 60}m."
        log("[SESSION] $text")
        TradeHistory.event(JournalEvent(System.currentTimeMillis(), EventType.SESSION, "MARKET", text,
            SessionStore.opportunities.map { "watching ${it.symbol} (${it.broker}): ${it.note}" }))
    }

    /** Pre-session study uses only the dedicated GBPUSD H4/H1/M5 backtester. */
    private suspend fun study(@Suppress("UNUSED_PARAMETER") status: SessionStatus, @Suppress("UNUSED_PARAMETER") cfg: AutoConfig) {
        val report = AgentCycleRunner.backtestAllForexPairs().singleOrNull()
        if (report == null) {
            log("[MTF STUDY] GBPUSDUSDT: dedicated validation report unavailable.")
            return
        }
        log("[MTF STUDY] GBPUSDUSDT " + report.status + ": trades=" + report.trades.size +
            ", expectancy=" + String.format(Locale.US, "%.4f", report.expectancyPct) + "%, PF=" + report.profitFactor + ".")
    }

    /** Generic strategy rewrites are retired; the dedicated MTF rule set is not auto-mutated after a loss. */
    private suspend fun reviseNextLoss() = Unit

    private fun queueIfLost(pos: ActiveScalpPosition, realized: Double, strategyId: String?, entrySession: String) {
        if (realized >= 0.0) return
        val id = strategyId?.removePrefix(PureStrategy.ID_PREFIX)
        LossQueue.add(PendingLoss(pos.symbol, pos.broker, id, entrySession = entrySession))
        lastCriticMs = 0L
    }

    /** Strategy id as the strategy book knows it (pure-test trades of a learned strategy carry a prefix). */
    private fun bookId(strategyId: String?): String? = strategyId?.let { id ->
        val plain = id.removePrefix(PureStrategy.ID_PREFIX)
        if (AppGraph.strategyBook.get(plain) != null) plain else id
    }

    private fun journalEntry(symbol: String, side: String, price: Double, how: String, spec: StrategySpec?, details: List<String> = emptyList(), positionId: String = "") {
        val now = System.currentTimeMillis()
        val all = listOfNotNull(spec?.let { "strategy rules: ${RuleText.describe(it)}" }) + details + "session: ${SessionSchedule.status(now).label}"
        TradeContexts.put(TradingModeStore.current(), symbol, side, TradeContext(now, listOf("Opened by: $how @ $price.") + all), positionId)
        TradeHistory.event(JournalEvent(now, EventType.ENTRY, symbol, "$side entry @ $price ($how)", all))
    }

    // ---- Helpers -----------------------------------------------------------------------------------------------------

    fun log(message: String) {
        TradeHistory.record(message)
        if (JOURNAL_TAGS.any { message.startsWith(it) }) {
            val type = when {
                message.startsWith("[REPORT") -> EventType.REPORT
                VETO_TAGS.any { message.startsWith(it) } -> EventType.DISCARDED
                else -> EventType.ACTIVITY
            }
            TradeHistory.event(JournalEvent(System.currentTimeMillis(), type, pickedPair?.symbol ?: "MARKET", message))
        }
        logs.add(0, message)
        while (logs.size > MAX_LOG_LINES) logs.removeAt(logs.size - 1)
    }

    private fun persist(running: Boolean = isRunning) {
        val p = prefs ?: return
        try {
            val snap = AutoTradeSnapshot(
                wasRunning = running,
                config = config,
                position = null,
                tpPercent = null,
                slPercent = null,
                strategyId = null,
                leverage = null,
                trailingState = null,
                positions = emptyList(),
                usedSignals = usedSignals.toMap()
            )
            p.edit().putString(KEY_SNAPSHOT, snap.toJson()).apply()
        } catch (e: Exception) {
            // Persistence is best effort; trading must not stop because a snapshot could not be written.
        }
    }
}
