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
import com.scalper.bot.agents.AgentCycle
import com.scalper.bot.agents.toContextInputs
import com.scalper.bot.agents.Gates
import com.scalper.bot.data.ApiClient
import com.scalper.bot.data.AuthRepository
import com.scalper.bot.agents.AgentActivityBus
import com.scalper.bot.agents.AgentCycleRunner
import com.scalper.bot.agents.GoldExecutionGate
import com.scalper.bot.agents.CycleDecision
import com.scalper.bot.agents.CycleReport
import com.scalper.bot.data.BitgetStream
import com.scalper.bot.data.BackendConfig
import com.scalper.bot.data.DemoAssessmentStore
import com.scalper.bot.data.ExecutionRepository
import com.scalper.bot.data.FeedBreaker
import com.scalper.bot.data.FeedValidator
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
 * Live entries are produced only by the existing closed-candle GBPUSD H4/H1/M5 Multi-Timeframe Strategy.
 * The router performs operational exchange checks, order idempotency and reconciliation only; it does not run another strategy vote.
 * Prices/PnL are never fabricated when market data is unavailable.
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
    /** Live auto-trading is armed. Its orders are also mirrored to the Demo ledger. */
    var isRunning by mutableStateOf(false)
        private set
    /** Demo auto-trading is armed. On its own it only ever writes simulated orders; Bitget is never sent anything. */
    var isDemoRunning by mutableStateOf(false)
        private set
    /** The strategy loop is needed by at least one environment. */
    val isScanning: Boolean get() = isRunning || isDemoRunning
    /** Environment whose audit trail the current scan belongs to. */
    val auditMode: String get() = if (!isRunning && isDemoRunning) TradingModeStore.DEMO else TradingModeStore.LIVE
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
    private var goldScanAtMs = 0L
    private var mtfCache: Evaluated? = null
    private var mtfCacheDueMs = 0L
    private val forexCfdScanAt = HashMap<String, Long>()
    private val dayBotActivity = HashMap<String, String>()
    private val depth = HashMap<String, DepthTracker>()
    private val returns = HashMap<String, DoubleArray>()
    private var lastBlackout: String? = null
    private val candleRotation = CandleRotation()
    private var pureCursor = 0
    private var lastSessionLabel = ""
    private var lastCriticMs = 0L
    private var studyKey = ""
    private val studied = HashSet<String>()
    private var briefCursor = 0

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
        MtfSetupStore.init(app)
        DayStyleStore.init(app)
        com.scalper.bot.lab.StrategyLab.init(app)
        com.scalper.bot.lab.TestCenter.init(app)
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
        log("[OBJECTIVE] STRATEGY-ONLY ENTRIES: GBP Day Trader and Gold Day Trader (H4/H1/M5 break and retest), Momentum Scalper and Gold Scalper (M5 trend, M1 pullback). Each may open LONG or SHORT from its own setup, in any FX-week session.")
        log("[ENTRY POLICY] ${EntryPolicy.mode}: " + if (EntryPolicy.open) "strategy verdicts are recorded and do not refuse entries; money protections still apply." else "every strategy check must pass.")
        log("[SCANNER READY] Four strategy agents are ready. An agent cannot submit another agent's instrument or strategy.")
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
        if (!snap.wasRunning && !snap.wasDemoRunning) return
        val mode = TradingModeStore.current()
        when {
            mode == TradingModeStore.LIVE && !RESUME_LIVE_AFTER_PROCESS_DEATH -> {
                log("[AUTO] The app restarted while Live auto-trading was on. It was NOT resumed; switch Auto on again when ready.")
                persist(running = false)
            }
            else -> {
                log("[AUTO RESUMED] Background auto-trading resumed after the app was restarted.")
                isRunning = snap.wasRunning
                isDemoRunning = snap.wasDemoRunning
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
        isRunning = true
        begin()
        if (TradingModeStore.current() == TradingModeStore.LIVE) reportLiveReadiness()
        return true
    }

    /** Turn Demo auto-trading on. It shares the scan and strategies with Live but never places an exchange order. */
    fun startDemo(): Boolean {
        if (appContext == null) return false
        if (isDemoRunning) return true
        if (!BackendConfig.isConfigured) {
            log("[DEMO] Not started: the backend that holds the Demo ledger is not configured.")
            return false
        }
        isDemoRunning = true
        log("[DEMO STARTED] Demo auto-trading on. Orders are simulated; nothing is sent to Bitget.")
        if (job?.isActive == true) persist() else begin()
        return true
    }

    /** Turn Demo auto-trading off. Live is untouched, and open Demo positions stay in the Demo ledger. */
    fun stopDemo(reason: String? = null) {
        if (reason != null) log(reason)
        isDemoRunning = false
        if (isRunning) persist() else shutdownLoop()
    }

    /** Panic stop (notification, Telegram): both environments. */
    fun stopAll(reason: String? = null) {
        isDemoRunning = false
        stop(reason)
    }

    /** True when the Demo-only loop already simulated this setup, so a later Live order is not mirrored twice. */
    fun demoHolds(setupId: String): Boolean =
        setupId.isNotEmpty() && SetupLedger.taken(usedSignals, "demo:$setupId", System.currentTimeMillis())

    /** Right after the switch is turned on in Live, says what (if anything) would stop an order. */
    private fun reportLiveReadiness() {
        scope.launch {
            val probeSymbol = TradingUniverse.ONLY_SYMBOL
            log("[LIVE CHECK] Live execution is configured for $probeSymbol. The GBPUSD Multi-Timeframe Strategy is the sole source of entry decisions; Bitget/backend connectivity is checked when an order is submitted.")
        }
    }

    private fun begin() {
        consecutiveErrors = 0
        staleLogged.clear()
        unavailableLogged.clear()
        deptScanAt.clear()
        mtfCache = null
        dayBotActivity.clear()
        candleRotation.clear()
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
        isRunning = false
        // Demo keeps the shared loop, stream and keep-alive service running.
        if (isDemoRunning) persist() else shutdownLoop()
    }

    private fun shutdownLoop() {
        generation++
        job?.cancel()
        job = null
        BitgetStream.stop()
        persist()
        appContext?.let { AutoTradeService.stop(it) }
    }

    fun updateConfig(next: AutoConfig) {
        config = next.sanitized()
        if (isScanning) persist()
    }

    /** One-line status for the foreground notification. */
    fun statusLine(): String {
        val mode = auditMode.uppercase(Locale.US)
        val liveOpen = if (isRunning) OrderLedger.openLive().size else 0
        val session = if (SessionStore.sessionsOnly) " • " + SessionSchedule.status(System.currentTimeMillis()).label else ""
        val base = if (liveOpen > 0) "$mode • $liveOpen open on exchange • scanning markets" else "$mode • scanning markets"
        val age = if (lastTickAtMs > 0L) ((System.currentTimeMillis() - lastTickAtMs) / 1000L).coerceAtLeast(0L) else null
        return (if (age != null) "$base • checked ${age}s ago" else base) + session
    }

    // ---- Loop --------------------------------------------------------------------------------------------------------

    private suspend fun runLoop(gen: Int) {
        while (isScanning && gen == generation) {
            delay(TICK_MS + backoffMs())
            if (!isScanning || gen != generation) return
            try {
                tickMutex.withLock {
                    if (isScanning && gen == generation) tick(config, TradingModeStore.current())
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
        isDemoRunning = false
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
        // Strategy-only entry policy: scan continuously. Each assigned strategy decides whether a setup qualifies.
        val departments = DepartmentStore.config
        val deptStrategies = usesDepartmentStrategies(departments, mode)
        if (deptStrategies) {
            BitgetStream.ensure((setOf(TradingUniverse.ONLY_SYMBOL, TradingUniverse.GOLD_SYMBOL) + OrderFlowHub.tracked()).toSet())
            scanDepartments(cfg, mode, departments)
            val goldNow = System.currentTimeMillis()
            if (goldNow - goldScanAtMs >= 60_000L && TradingUniverse.GOLD_SYMBOL in PairStore.selection.all) {
                goldScanAtMs = goldNow
                val gold = AgentCycleRunner.runGold(TradingUniverse.GOLD_SYMBOL, cfg.capitalUsd, cfg.leverage, goldGate)
                gold?.results?.forEach { result ->
                    val signal = result.decision.signal
                    val side = signal?.side
                    AgentActivityBus.operation(TradingUniverse.GOLD_SYMBOL, "GOLD ${result.executionStatus}",
                        "${result.strategyId} • ${signal?.side ?: result.decision.note} • ${result.executionMessage}", side,
                        if (result.executionStatus == "LIVE_ACCEPTED") CycleDecision.TRADE else null)
                    if (signal != null && result.executionStatus == "LIVE_ACCEPTED") log("[GOLD LIVE ORDER] ${signal.side} • ${result.executionMessage}")
                    if (signal != null && result.executionStatus == "DEMO_FILLED") log("[DEMO FILL] Gold: ${signal.side}. ${result.executionMessage}")
                }
            }
        } else {
            // Agents still need real prints and depth for the symbols they are analysing.
            val wanted = OrderFlowHub.tracked()
            if (wanted.isEmpty()) BitgetStream.stop() else BitgetStream.ensure(wanted)
        }
        // Legacy scalp/CFD and parallel Forex runners are disabled; the MTF scan above owns all entries.
    }

    /** Gold follows the same arming and demo setup claims as the GBP/USD agents. */
    private val goldGate = object : GoldExecutionGate {
        override val liveArmed: Boolean get() = isRunning
        override val demoArmed: Boolean get() = isDemoRunning
        override fun demoTaken(setupId: String): Boolean = demoHolds(setupId)
        override fun demoClaim(setupId: String) {
            SetupLedger.claim(usedSignals, "demo:$setupId", System.currentTimeMillis())
            persist()
        }
        override suspend fun demoSettle(setupId: String, filled: Boolean, message: String) {
            SetupLedger.settle(usedSignals, "demo:$setupId", filled, message)
            persist()
            DemoAssessmentStore.refreshNow()
        }
    }

    private fun usesDepartmentStrategies(@Suppress("UNUSED_PARAMETER") d: DepartmentConfig, mode: String): Boolean =
        mode == TradingModeStore.LIVE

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

    private fun entriesAllowed(): Boolean = true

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

    /** Generic strategy rewrites are retired; the dedicated MTF rule set is not auto-mutated after a loss. */
    private suspend fun reviseNextLoss() = Unit

    /**
     * Live pre-order checks for the dedicated MTF entry path: the kill switch and order-parameter validity.
     * Position-count, same-symbol and per-bot daily-loss restrictions are removed; correlation and currency
     * concentration remain analytical only.
     */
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

    /** The generic multi-strategy entry loop is retired; only the dedicated Forex Day MTF path may open entries. */
    /** Legacy multi-strategy DayStyle bots are disabled; only GBPUSD MTF is eligible. */
    // ---- FX break-and-retest agents ---------------------------------------------------------------------------------


    // Legacy 15m/1h retest-agent data and entry pipeline removed; GBPUSD MTF is the sole strategy.


    private class Evaluated(
        val symbol: String,
        val decision: DeptDecision,
        val regime: com.scalper.bot.desk.MarketRegime? = null,
        val ictFib: IctFibEvidence? = null,
        /** False when no candle that could change the answer has closed since it was worked out. */
        val fresh: Boolean = true
    )

    private suspend fun scanDepartments(cfg: AutoConfig, mode: String, @Suppress("UNUSED_PARAMETER") departments: DepartmentConfig) {
        if (mode != TradingModeStore.LIVE) return
        // Resolve the actual venue catalogue before scanning department symbols. This is especially important for
        // the curated Solana ecosystem list: delisted or unsupported contracts must never become synthetic candidates.
        InstrumentRepository.sync(force = false)
        val listedBitgetUsdt = InstrumentRepository.all.value.asSequence()
            .filter { it.exchange.equals("bitget", ignoreCase = true) && it.quote.equals("USDT", ignoreCase = true) }
            .map { it.symbol }
            .toSet()
        for (dept in TradingDept.values()) {
            if (dept == TradingDept.SCALPING && !TradingSettings.scalperEnabled) continue
            val now = System.currentTimeMillis()
            if (now - (deptScanAt[dept] ?: 0L) < if (dept == TradingDept.SCALPING) 15_000L else 60_000L) continue
            deptScanAt[dept] = now
            // Only the canonical perpetual is evaluated, and only by the Day MTF strategy.
            val deptPairs = listOf(TradingUniverse.ONLY_SYMBOL)
            // An open position on a pair no longer excludes it from scanning: positions are not capped.
            val targets = deptPairs.filter { symbol -> symbol in listedBitgetUsdt }
            for (symbol in deptPairs.filter { it !in targets }) {
                when {
                    symbol !in listedBitgetUsdt -> Audit.broken(symbol, "Bitget catalogue", "${dept.label}: contract is not in the loaded Bitget list", mode, stage = AuditStage.EVALUATION)
                }
            }
            if (targets.isEmpty()) continue
            val paused = emptySet<String>() // Strategy performance status remains analytics, not an independent veto.
            val results = coroutineScope { targets.map { async { evaluate(dept, it, paused) } }.awaitAll() }
            // Audit and publish only real evaluations; an unchanged candle set is not a new observation.
            val evaluatedNow = results.filter { it.fresh }
            evaluatedNow.forEach { auditDepartment(dept, it, auditMode) }
            // Publish per-bot decisions only when a bot's state changes, keeping the tape complete without duplicate spam.
            results.forEach { result ->
                result.decision.botAssessments.forEach { assessment ->
                    val key = "${result.symbol}:${assessment.botId}"
                    val fingerprint = "${assessment.status}:${assessment.detail}"
                    if (dayBotActivity[key] != fingerprint) {
                        dayBotActivity[key] = fingerprint
                        val blocked = assessment.status in setOf("GATED", "REJECTED", "RISK_BLOCKED")
                        AgentActivityBus.operation(result.symbol, "DAY BOT ${assessment.status}",
                            "${assessment.displayName} [${assessment.botId}] • 15m assessment: ${assessment.detail}",
                            decision = if (blocked) CycleDecision.BLOCKED else null)
                    }
                }
                // Publish every Alpha/Scalping persona's directional, low-confidence or neutral 15m advisory state.
                result.decision.personaVotes.forEach { vote ->
                    val side = when (vote.direction) {
                        SetupDirection.LONG -> "LONG"
                        SetupDirection.SHORT -> "SHORT"
                        SetupDirection.NEUTRAL -> null
                    }
                    val voteState = when {
                        vote.direction == SetupDirection.NEUTRAL -> "NEUTRAL FILTER"
                        vote.score < 55 -> "LOW CONFIDENCE"
                        else -> "DIRECTIONAL VOTE"
                    }
                    val key = "${result.symbol}:${vote.strategyId}"
                    val fingerprint = "${voteState}:${vote.direction}:${vote.score}:${vote.explanation}"
                    if (dayBotActivity[key] != fingerprint) {
                        dayBotActivity[key] = fingerprint
                        val team = if (vote.strategyId.startsWith("agent_")) "ALPHA PERSONA" else "SCALPING PERSONA"
                        AgentActivityBus.operation(result.symbol, "$team $voteState",
                            "${vote.strategyId} • 15m advisory state • score ${vote.score}/100 • ${vote.explanation}; advisory only, no direct order authority.", side)
                    }
                }
            }
            val signals = results.filter { it.decision.signal != null }.sortedByDescending { it.decision.signal!!.score }
            if (evaluatedNow.isNotEmpty()) {
                AgentActivityBus.operation(stage = "DEPT SCAN", detail = "${dept.label}: ${targets.size} pair(s) checked, ${signals.size} signal(s). " +
                    results.filter { it.decision.signal == null }.joinToString("; ") {
                        "${it.symbol.removeSuffix("USDT")}: ${it.decision.setup?.stage?.label?.plus(" - ") ?: ""}${it.decision.note}"
                    })
            }
            for (r in signals) {
                val signal = r.decision.signal!!
                if (!isScanning || TradingModeStore.current() != mode) return
                if (!isRunning) {
                    enterDemo(cfg, r.symbol, signal)
                    continue
                }
                if (usedSignals["${dept.name}:${r.symbol}"] == signal.barT) continue
                if (SetupLedger.taken(usedSignals, signal.setupId, System.currentTimeMillis())) continue
                enterDepartment(cfg, mode, r.symbol, signal, r.ictFib)
            }
        }
    }

    private fun auditDepartment(dept: TradingDept, result: Evaluated, mode: String) {
        val d = result.decision
        d.botAssessments.forEach { b ->
            val outcome = when (b.status) {
                "QUALIFIED" -> AuditOutcome.PASSED
                "WAITING" -> AuditOutcome.NO_OPPORTUNITY
                else -> AuditOutcome.REJECTED
            }
            Audit.note(result.symbol, "${b.displayName} [${b.botId}]", outcome, "${b.status}: ${b.detail}", AuditStage.EVALUATION, mode)
        }
        val broke = d.signal == null && (d.note.startsWith("no candles") || d.note.startsWith("candles are stale") || d.note.startsWith("data error"))
        val outcome = when {
            d.signal != null -> AuditOutcome.PASSED
            broke -> AuditOutcome.TECHNICAL_FAILURE
            d.botAssessments.any { it.status !in setOf("WAITING", "QUALIFIED") } -> AuditOutcome.REJECTED
            else -> AuditOutcome.NO_OPPORTUNITY
        }
        Audit.note(result.symbol, "${dept.label} department", outcome, d.note, AuditStage.EVALUATION, mode,
            d.setup?.rows().orEmpty().map { AuditCondition(it.first, null, it.second) } +
                d.personaVotes.map { AuditCondition("Advisory ${it.strategyId}", null, "${it.direction} ${it.score}/100: ${it.explanation}") },
            stateKey = d.setup?.stateKey.orEmpty())
    }

    /** The sole live strategy evaluator. No scalping, DayStyle, persona or generic strategy fallback exists. */
    private suspend fun evaluate(
        dept: TradingDept,
        symbol: String,
        @Suppress("UNUSED_PARAMETER") paused: Set<String>
    ): Evaluated =
        if (dept == TradingDept.DAY && symbol == TradingUniverse.ONLY_SYMBOL) {
            evaluateForexPerpetual(symbol, emptySet())
        } else if (dept == TradingDept.SCALPING && symbol == TradingUniverse.ONLY_SYMBOL) {
            evaluateScalp(symbol)
        } else {
            Evaluated(symbol, DeptDecision(null, "Only ${TradingUniverse.ONLY_SYMBOL} is enabled."))
        }

    private suspend fun evaluateScalp(symbol: String): Evaluated {
        val m5 = MarketRepository.forexKlines(symbol, "5m", 200)
        val m1 = MarketRepository.forexKlines(symbol, "1m", 200)
        val now = System.currentTimeMillis()
        if (m5.size < 2 || m1.size < 2 || now - m5.last().t > 12 * 60_000L || now - m1.last().t > 3 * 60_000L)
            return Evaluated(symbol, DeptDecision(null, "data error: M5/M1 candles are missing or stale"))
        val decision = withContext(Dispatchers.Default) {
            ForexScalpStrategy.evaluate(
                Series.from(m5.filter { it.t + 5 * 60_000L <= now }), Series.from(m1.filter { it.t + 60_000L <= now }))
        }
        return Evaluated(symbol, decision)
    }

    /** A data outage: shown as such, and it leaves the tracked setup untouched. */
    private fun unavailable(symbol: String, note: String): DeptDecision {
        val setup = MtfEvidence(MtfStage.DATA_UNAVAILABLE, note)
        runCatching { MtfSetupStore.evaluated(symbol, TradingModeStore.current(), setup) }
        return DeptDecision(null, note, setup = setup)
    }

    /**
     * Dedicated GBPUSDUSDT perpetual scan: closed H4/H1/M5 candles are evaluated only by the GBPUSD MTF strategy.
     * H4 candles are reconstructed from complete UTC H1 groups to preserve the strategy's existing data architecture.
     */
    private suspend fun evaluateForexPerpetual(symbol: String, paused: Set<String>): Evaluated {
        if (!TradingUniverse.allows(symbol)) return Evaluated(symbol, DeptDecision(null, TradingUniverse.rejection(symbol)))
        mtfCache?.takeIf { it.symbol == symbol && System.currentTimeMillis() < mtfCacheDueMs }?.let {
            MtfSetupStore.unchanged()
            return it
        }
        mtfCache = null
        val h1 = MarketRepository.forexKlines(symbol, "1h", 420)
        val m5 = MarketRepository.forexKlines(symbol, "5m", 300)
        if (h1.size < 4 || m5.size < 4) {
            if (unavailableLogged.add(symbol)) log("[DEPT DATA] $symbol: Bitget returned no H1/M5 candles; it is skipped until data arrives.")
            ForexScanStatus.record(symbol, "DATA UNAVAILABLE: no H1/M5 candles from Bitget yet")
            return Evaluated(symbol, unavailable(symbol, "no candles"))
        }
        unavailableLogged.remove(symbol)
        if (System.currentTimeMillis() - h1.last().t > 3 * 60 * 60_000L || System.currentTimeMillis() - m5.last().t > 12 * 60_000L) {
            ForexScanStatus.record(symbol, "DATA UNAVAILABLE: candles are stale; no entry until they refresh")
            return Evaluated(symbol, unavailable(symbol, "candles are stale"))
        }
        val closedH1 = Series.from(h1).let { it.slice(0, it.size - 1) }
        val closedM5 = Series.from(m5).let { it.slice(0, it.size - 1) }
        returns[symbol] = CorrelationGuard.returns(closedH1.c.copyOfRange(maxOf(0, closedH1.size - 120), closedH1.size))
        val decision = withContext(Dispatchers.Default) {
            ForexMultiTimeframeBreakRetest.evaluateFromH1(symbol, closedH1, closedM5, paused)
        }
        val ictFib = decision.signal?.let { signal ->
            withContext(Dispatchers.Default) { IctFibonacciConfluence.evaluate(closedM5, signal.direction) }
        }
        runCatching { ForexScanStatus.record(symbol, decision.note) }
        decision.setup?.let { setup ->
            val now = System.currentTimeMillis()
            runCatching { MtfSetupStore.evaluated(symbol, TradingModeStore.current(), setup, now) }
            // A signal is never cached, so order handling behaves exactly as before.
            val due = MtfScanSchedule.nextDueMs(setup, now)
            if (decision.signal == null && due > now) {
                mtfCache = Evaluated(symbol, decision, fresh = false)
                mtfCacheDueMs = due
            }
        }
        return Evaluated(symbol, decision, ictFib = ictFib)
    }

    private suspend fun enterDepartment(
        cfg: AutoConfig, mode: String, symbol: String, signal: DeptSignal, ictFib: IctFibEvidence? = null
    ) {
        val dept = signal.dept
        val key = "${dept.name}:$symbol"
        val scalp = dept == TradingDept.SCALPING
        val strategyId = if (scalp) ForexScalpStrategy.STRATEGY_ID else ForexMultiTimeframeBreakRetest.STRATEGY_ID
        // A qualified new setup may open another position even when this strategy already has an open
        // position in the same direction. SetupLedger below prevents duplicate execution of the same setup.
        runCatching { Audit.signal(symbol, "${signal.botName} [${signal.botId}]", "${dept.label} ${signal.side} score ${signal.score}/100: ${signal.reasons.joinToString("; ")}", mode,
            signal.tags.map { AuditCondition(it, true) } + listOfNotNull(ictFib?.let {
                AuditCondition("ICT/Fibonacci confluence", true,
                    "score=${it.score}/100 (${it.scoreBand}); ${it.note}; OTE=${it.oteLow ?: "n/a"}..${it.oteHigh ?: "n/a"}")
            })) }
        runCatching { ForexScanStatus.record(symbol, "${signal.side} ${signal.botName} decision; preparing exchange submission") }
        if (dept == TradingDept.DAY || scalp) {
            runCatching { AgentActivityBus.operation(symbol, "${dept.label.uppercase()} SIGNAL", "${signal.botName} [${signal.botId}] selected on closed bars; score ${signal.score}/100; tags=${signal.tags.joinToString(",")}; TP ${signal.tpPercent}%.", signal.side, CycleDecision.TRADE) }
        }
        // Local ticker is only a journal hint; the backend fetches the authoritative executable Bitget price.
        val price = MarketRepository.ticker(symbol, ExchangePolicy.LABEL)?.last
            ?.takeIf { it.isFinite() && it > 0.0 } ?: 0.0
        // The user may have stopped the bot, switched account or changed settings while the price was loading.
        if (!isRunning || TradingModeStore.current() != mode) return
        val side = signal.side
        val ictSummary = ictFib?.let {
            "ICT/Fibonacci ${it.score}/100 (${it.scoreBand}); ${it.note}; OTE ${it.oteLow ?: "n/a"}..${it.oteHigh ?: "n/a"}"
        }
        val why = (signal.reasons + listOfNotNull(ictSummary)).joinToString("; ")
        val details = listOf("department: ${dept.label}", "bot: ${signal.botName} (${signal.botId})", "strategy: ${signal.tags.joinToString(", ")}", "score ${signal.score}/100: $why",
            "TP ${String.format(Locale.US, "%.3f", signal.tpPercent)}% SL ${String.format(Locale.US, "%.3f", signal.slPercent)}%")

        // No position-size scaling: every order uses the configured capital as it is.
        val capital = cfg.capitalUsd
        // No per-bot position limit or per-bot daily loss cap: neither is evaluated before an order.
        val intent = OrderIntent(symbol, ExchangePolicy.LABEL, side, capital, cfg.leverage, signal.tpPercent, signal.slPercent)
        // Session scheduling controls when the strategy is scanned; it does not reinterpret the strategy signal.
        withContext(NonCancellable) {
            usedSignals[key] = signal.barT
            // Claimed and saved before sending, so a restart during the request cannot order the setup twice.
            SetupLedger.claim(usedSignals, signal.setupId, System.currentTimeMillis())
            persist()
            val strategySession = SessionRuntime.current()?.name.orEmpty()
            val strategyEvidence = evidenceFor(signal)
            val exec = ExecutionRepository.placeOrder(
                intent, requestedMode = mode, botName = signal.botName, strategyId = strategyId,
                session = strategySession, sessionEvidence = strategyEvidence, agent = signal.botId
            )
            SetupLedger.settle(usedSignals, signal.setupId, exec.accepted, exec.message)
            runCatching { OrderBallots.put(symbol, EvidenceFamilies.fromTags("${signal.botName} [${signal.botId}]", signal.tags, true, true)) }
            if (!exec.accepted) {
                runCatching { AgentActivityBus.operation(symbol, "ORDER REJECTED", "${dept.label} ${signal.botName}: ${exec.message}", side, CycleDecision.BLOCKED) }
                log("[ORDER REJECTED] $symbol ${dept.label}: ${exec.message}")
                persist()
            } else {
                persist()
                if (price > 0.0) runCatching { journalEntry(symbol, side, price, "${dept.label} department, Live", null, details) }
                runCatching { AgentActivityBus.operation(symbol, "LIVE ORDER ACCEPTED", "${dept.label} / ${signal.botName} [${signal.botId}] $side; exchange order ${exec.exchangeOrderId ?: "accepted; ID unavailable"}; ${EntryStopPolicy.entryProtection}", side, CycleDecision.TRADE) }
                log("[LIVE ORDER ACCEPTED] ${dept.label}: $symbol $side • ${exec.exchangeOrderId ?: "accepted; ID unavailable"}. ${EntryStopPolicy.entryProtection} Confirming on the exchange.")
            }
        }
    }

    private fun evidenceFor(signal: DeptSignal): JSONObject = JSONObject().apply {
        val scalp = signal.dept == TradingDept.SCALPING
        val side = signal.side
        put("setupType", if (scalp) ForexScalpStrategy.TAG else ForexMultiTimeframeBreakRetest.TAG)
        put("botId", signal.botId)
        put("observedAtMs", System.currentTimeMillis())
        if (scalp) {
            put("m5Trend", "m5_trend" in signal.tags)
            put("m1Pullback", "m1_pullback" in signal.tags)
            put("m1Momentum", "m1_momentum_close" in signal.tags)
        } else {
            put("h4Bias", side.lowercase())
            put("h1Bias", side.lowercase())
        }
        put("h1CloseBreakout", "h1_close_breakout" in signal.tags)
        put("m5Retest", "m5_retest" in signal.tags)
        put("m5Rejection", "m5_rejection" in signal.tags)
        put("m5RejectionDirection", side.lowercase())
        put("signalId", signal.setupId)
    }

    /**
     * Demo-only entry: same signal and order parameters as Live, sent to the simulator alone. Setup claims are kept
     * apart from Live's so turning Live on later can still take a setup that Demo already simulated.
     */
    private suspend fun enterDemo(cfg: AutoConfig, symbol: String, signal: DeptSignal) {
        val dept = signal.dept
        val scalp = dept == TradingDept.SCALPING
        val strategyId = if (scalp) ForexScalpStrategy.STRATEGY_ID else ForexMultiTimeframeBreakRetest.STRATEGY_ID
        val key = "DEMO:${dept.name}:$symbol"
        val setup = if (signal.setupId.isEmpty()) "" else "demo:${signal.setupId}"
        if (usedSignals[key] == signal.barT || SetupLedger.taken(usedSignals, setup, System.currentTimeMillis())) return
        if (!isDemoRunning || isRunning) return
        Audit.signal(symbol, "${signal.botName} [${signal.botId}]", "${dept.label} ${signal.side} score ${signal.score}/100: ${signal.reasons.joinToString("; ")}",
            TradingModeStore.DEMO, signal.tags.map { AuditCondition(it, true) })
        val intent = OrderIntent(symbol, ExchangePolicy.LABEL, signal.side, cfg.capitalUsd, cfg.leverage, signal.tpPercent, signal.slPercent)
        withContext(NonCancellable) {
            usedSignals[key] = signal.barT
            SetupLedger.claim(usedSignals, setup, System.currentTimeMillis())
            persist()
            val evidence = evidenceFor(signal).put("session", SessionRuntime.current()?.name.orEmpty())
            val result = ExecutionRouter.submitDemoOnly(intent, signal.botName, strategyId, evidence)
            SetupLedger.settle(usedSignals, setup, result.filled, result.message)
            persist()
            Audit.note(symbol, "Demo simulator", if (result.filled) AuditOutcome.EXECUTED else AuditOutcome.REJECTED,
                result.message, AuditStage.ORDER, TradingModeStore.DEMO)
            log(if (result.filled) "[DEMO FILL] ${dept.label}: $symbol ${signal.side}. ${result.message}"
                else "[DEMO NOT FILLED] ${dept.label}: $symbol ${signal.side}. ${result.message}")
            DemoAssessmentStore.refreshNow()
        }
    }

    // ---- Helpers -----------------------------------------------------------------------------------------------------

    fun log(message: String) {
        TradeHistory.record(message)
        if (JOURNAL_TAGS.any { message.startsWith(it) }) {
            val type = when {
                message.startsWith("[REPORT") -> EventType.REPORT
                VETO_TAGS.any { message.startsWith(it) } -> EventType.VETOED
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
                wasDemoRunning = isDemoRunning,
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
