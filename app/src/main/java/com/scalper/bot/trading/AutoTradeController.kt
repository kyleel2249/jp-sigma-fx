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
 * The loop used to live inside the Trade screen's composition, so it stopped (and its open Demo position and settings were
 * lost) whenever the user switched tabs, and Android froze it when the app was backgrounded or the phone was locked.
 * It now runs in an app-level coroutine scope, kept alive by [AutoTradeService] (foreground service + wake lock), and its
 * state is persisted so it can resume after a process kill. UI screens only observe and send commands.
 *
 * Live and Demo run the same continuous loop, but new entries are allowed in every session while the FX market is open.
 * Entries are allowed in every session; existing positions continue to be managed while the market is closed to new ones. Day Trading uses closed 15m institutional/SMC
 * confluence, while every Live order still passes the [SafetyGate], the order ledger and exchange-side TP/SL; prices/PnL are never
 * fabricated when the feed is down.
 */
object AutoTradeController {
    private const val PREFS = "jp_sigma_autotrade"
    private const val KEY_SNAPSHOT = "snapshot"
    private const val TICK_MS = 3000L
    private const val RETEST_SCAN_MS = 30_000L
    private const val RETEST_MAX_DRIFT_ATR = 0.25
    private const val MAX_CONSECUTIVE_ERRORS = 10
    private const val MAX_LOG_LINES = 500
    private const val MIN_PART_CAPITAL_USD = 0.05
    private const val PURE_BATCH = 8
    /** A book this wide is refused in both entry policies. */
    private const val MAX_OPEN_SPREAD_BPS = 25.0
    private const val OPEN_RETEST_MAX_DRIFT_ATR = 0.75

    /** After a process kill both Demo and Live auto-trading resume by themselves (Live positions keep their exchange-side TP/SL). */
    private const val RESUME_LIVE_AFTER_PROCESS_DEATH = true

    /** Pause between Live entry attempts (accepted, rejected or risk-blocked) so the bot never hammers the exchange. */
    private const val LIVE_ENTRY_COOLDOWN_MS = 10_000L
    private const val LIVE_RISK_BLOCK_COOLDOWN_MS = 60_000L



    // ---- Observable state (Compose reads these directly) -------------------------------------------------------------
    var isRunning by mutableStateOf(false)
        private set
    /** Every open Demo position. Live positions are tracked by the [OrderLedger]. */
    var openPositions by mutableStateOf<List<ManagedPosition>>(emptyList())
        private set
    /** The oldest open Demo position, or null when flat. */
    val activePosition: ActiveScalpPosition? get() = openPositions.firstOrNull()?.position
    var pickedPair by mutableStateOf<PickedPair?>(null)
        private set
    var config by mutableStateOf(AutoConfig())
        private set
    /** Summary of a Live order awaiting the user's broker-terminal reconciliation; blank when none. */
    var liveOrderNotice by mutableStateOf("")
    val logs: SnapshotStateList<String> = mutableStateListOf()

    // ---- Per-position bookkeeping (read by the loop, persisted in the snapshot) --------------------------------------
    /** Agent cycle that approved a position, by position id. In memory only. */
    private val cycles = HashMap<String, CycleReport>()
    private val usedSignals = HashMap<String, Long>()
    private val deptScanAt = HashMap<TradingDept, Long>()
    private val forexCfdScanAt = HashMap<String, Long>()
    private val deptCooldown = HashMap<String, Long>()
    private val dayBotActivity = HashMap<String, String>()
    private val depth = HashMap<String, DepthTracker>()
    private val returns = HashMap<String, DoubleArray>()
    private var lastBlackout: String? = null
    @Volatile private var liveCooldownUntilMs = 0L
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
    private val JOURNAL_TAGS = listOf("[GOLD", "[RETEST", "[ORDER", "[DEMO", "[LIVE", "[PURE OPEN", "[PURE RESULT", "[PURE TEST", "[CLOSED", "[MANUAL", "[TRAILING", "[DEPT", "[REPORT", "[RISK", "[TARGET PLAN", "[INSTITUTIONAL", "[AMD", "[INTELLIGENCE", "[STRATEGY", "[AUTO")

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
        // No more strategy specifications to meet: OPEN is applied once to every install, so a saved STRICT choice from the Demo era does not keep refusing Live entries.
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
        // Every agent and bot follows the selected account the moment it is switched (registered once: init is idempotent).
        TradingModeStore.addModeListener { from, to -> scope.launch { onModeSwitched(from, to) } }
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

    /**
     * Moves every agent and bot to the newly selected account at once. Entries follow the account that is selected when the
     * order is sent; Demo positions stay Demo and Live orders are only ever sent while Live is selected.
     */
    private fun onModeSwitched(from: String, to: String) {
        liveCooldownUntilMs = 0L
        deptScanAt.clear()
        dayBotActivity.clear()
        retestScanAt = 0L
        pickedPair = openPositions.firstOrNull()?.position?.let { PickedPair(it.symbol, it.broker, it.entryPrice) }
        if (LiveAutoPolicy.stopsOnSwitch(isRunning, to)) {
            stop("[AUTO STOPPED] Switched to Live. Switch Auto on to start Live auto-trading. Open Demo positions are managed again once it is on.")
        }
        val text = if (to == TradingModeStore.LIVE) {
            "LIVE selected: no Live auto order is placed until you switch Auto on. Open Demo positions stay Demo and never touch the Live account."
        } else {
            "DEMO selected: every agent and bot trades the paper account. " +
                (if (TradingSettings.mirrorDemoToLive) "Demo-to-Live mirroring is ON, so their orders are also sent to Live with real money while Auto is on. "
                else "Demo-to-Live mirroring is off, so no exchange order is sent. ") + EntryStopPolicy.openPositionProtection
        }
        log("[MODE] Account switched ${from.uppercase(Locale.US)} -> ${to.uppercase(Locale.US)}. $text")
        AgentActivityBus.operation(stage = "ACCOUNT SWITCH", detail = text)
    }

    private fun restore() {
        val cutover = TradingModeStore.consumeDemoCutover()
        val snap = AutoTradeSnapshot.fromJson(prefs?.getString(KEY_SNAPSHOT, null)) ?: return
        config = snap.config
        // Positions held in the snapshot were paper positions. They are dropped; Live positions come from the exchange.
        openPositions = emptyList()
        usedSignals.putAll(snap.usedSignals)
        if (cutover) {
            log("[LIVE ONLY] Demo has been removed. Auto is OFF; every order from now on uses real money.")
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
        if (TradingSettings.mirrorDemoToLive && TradingModeStore.current() == TradingModeStore.DEMO) {
            log("[LIVE MIRROR] ON: agent orders opened on Demo are also sent to Live with real money. Switch it off on the Trade page.")
        }
        if (TradingModeStore.current() == TradingModeStore.LIVE || TradingSettings.mirrorDemoToLive) reportLiveReadiness()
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
        retestScanAt = 0L
        liveCooldownUntilMs = 0L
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

    /** Turn auto-trading off. An open Demo position stays recorded; nothing is closed implicitly. */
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
        if (isRunning || openPositions.isNotEmpty()) persist()
    }

    // ---- Demo wallet ---------------------------------------------------------------------------------------------

    /** Margin held by open Demo positions. Live positions live on the exchange and are never counted here. */
    val demoLockedUsd: Double
        get() = if (TradingModeStore.current() == TradingModeStore.DEMO) openPositions.sumOf { it.position.allocatedCapitalUsd } else 0.0

    /** Tops the Demo wallet up ahead of an entry of [requiredUsd] margin when auto refill is on. */
    fun fundDemoEntry(requiredUsd: Double) {
        if (TradingModeStore.current() != TradingModeStore.DEMO) return
        val added = TradingModeStore.autoRefillDemo(requiredUsd, demoLockedUsd) ?: return
        log("[DEMO WALLET] Auto refill added ${String.format(Locale.US, "%.2f", added)} USDT; balance ${String.format(Locale.US, "%.2f", TradingModeStore.demoBalanceUsd())} USDT.")
    }

    fun refillDemo(amountUsd: Double): String? {
        TradingModeStore.refillDemo(amountUsd)?.let { return it }
        log("[DEMO WALLET] Refilled ${String.format(Locale.US, "%.2f", amountUsd)} USDT; balance ${String.format(Locale.US, "%.2f", TradingModeStore.demoBalanceUsd())} USDT.")
        return null
    }

    fun withdrawDemo(amountUsd: Double): String? {
        // In Live mode the Demo positions are parked in storage; their margin cannot be seen, so nothing is withdrawn.
        if (TradingModeStore.current() != TradingModeStore.DEMO) return "Switch to Demo to withdraw Demo funds"
        TradingModeStore.withdrawDemo(amountUsd, demoLockedUsd)?.let { return it }
        log("[DEMO WALLET] Withdrew ${String.format(Locale.US, "%.2f", amountUsd)} USDT; balance ${String.format(Locale.US, "%.2f", TradingModeStore.demoBalanceUsd())} USDT.")
        return null
    }

    fun resetDemoWallet(): String? {
        if (openPositions.isNotEmpty()) return "Close open positions before resetting the Demo wallet"
        TradingModeStore.resetDemoBalance()
        log("[DEMO WALLET] Reset to ${String.format(Locale.US, "%.2f", TradingModeStore.demoBalanceUsd())} USDT.")
        return null
    }

    // ---- Manual-order hooks used by the Trade screen -----------------------------------------------------------------

    /** Why a manual Demo order on [symbol] cannot be opened now, or null when it can. */
    fun manualRefusal(symbol: String, capitalUsd: Double, leverage: Int): String? =
        PositionRules.refusal(openPositions, symbol, null, DepartmentStore.config)
            ?: if (TradingModeStore.current() == TradingModeStore.DEMO) null else PositionRules.exposureRefusal(openPositions, symbol, capitalUsd, leverage, TradingModeStore.demoBalanceUsd(),
                if (PureStrategyStore.enabled) null else TradingSettings.risk)

    fun registerManualDemoPosition(position: ActiveScalpPosition, tpPercent: Double, slPercent: Double, leverage: Int) {
        add(ManagedPosition(position, tpPercent, slPercent, null, leverage, openedAtMs = System.currentTimeMillis()), null)
        journalEntry(position.symbol, position.side, position.entryPrice, "manual order, Demo", null, listOf("TP $tpPercent% SL $slPercent%"), position.id)
    }

    /**
     * The Close trade button on a Demo position: books it at the pair's price right now, not at the last price the
     * Auto loop saw (which does not move while Auto is off). Returns why it was not closed, or null when it is closed.
     */
    suspend fun closePositionManually(id: String): String? = scope.async {
        val target = openPositions.firstOrNull { it.position.id == id } ?: return@async null
        val symbol = target.position.symbol
        val price = MarketRepository.lastPrice(symbol, target.position.broker)?.takeIf { it.isFinite() && it > 0.0 }
            ?: return@async "No current price for $symbol; the position was not closed. Try again."
        // Re-read: it may have hit its target while the quote was loading.
        val m = openPositions.firstOrNull { it.position.id == id } ?: return@async null
        val p = m.position
        if (p.entryPrice <= 0.0) return@async "$symbol has no entry price; it was not closed."
        val pct = (if (p.side == "SHORT") -1.0 else 1.0) * (price / p.entryPrice - 1.0) * 100.0
        log("[MANUAL CLOSE] Closed ${p.symbol} ${p.side} at $price")
        // An open position here is always a Demo position, so it is booked to the Demo account whichever account is selected now.
        close(m, OpenPositionPnl.demoRemainingGross(m, price), pct, price, "MANUAL", TradingModeStore.DEMO,
            liquidated = PureStrategy.isLiquidated(pct, m.leverage))
        null
    }.await()

    /** Closes every open Demo position. Returns the reasons for any that stayed open. */
    suspend fun closeActiveManually(): String? =
        openPositions.map { it.position.id }.mapNotNull { closePositionManually(it) }.joinToString("\n").ifEmpty { null }

    /** One-line status for the foreground notification. */
    fun statusLine(): String {
        val mode = TradingModeStore.current().uppercase(Locale.US)
        val open = openPositions
        val liveOpen = if (TradingModeStore.current() == TradingModeStore.LIVE) OrderLedger.openLive().size else 0
        val session = if (SessionStore.sessionsOnly) " • " + SessionSchedule.status(System.currentTimeMillis()).label else ""
        val base = if (open.isNotEmpty()) {
            val pnl = String.format(Locale.US, "%+.4f", open.sumOf { it.position.unrealizedPnlUsd })
            if (open.size == 1) "$mode • ${open[0].position.symbol} ${open[0].position.side} $pnl USDT" else "$mode • ${open.size} positions $pnl USDT"
        } else if (liveOpen > 0) {
            "$mode • $liveOpen open on exchange • scanning markets"
        } else {
            "$mode • scanning markets"
        }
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
        // Open positions are always managed, in or out of session, so stops and targets keep working. They are Demo
        // positions (Live orders are tracked by the order ledger), so they are always booked to the Demo account, even
        // if Live is the account selected right now.
        managePositions(cfg, TradingModeStore.DEMO)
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
        DeptRecords.refreshCalendar()
        val blackout = DeptRecords.blackout(now)
        if (blackout != lastBlackout) {
            lastBlackout = blackout
            log(if (blackout != null) "[NEWS] No new entries: $blackout. Open positions stay managed." else "[NEWS] Blackout over; entries resume.")
        }
        if (blackout != null) {
            Audit.note("MARKET", "News calendar", AuditOutcome.REJECTED, "No new entries: $blackout", AuditStage.SYSTEM, mode)
            return
        }
        scanRetest(cfg, mode)
        val departments = DepartmentStore.config
        val deptStrategies = usesDepartmentStrategies(departments, mode)
        if (deptStrategies) {
            BitgetStream.ensure(departments.activePairs() + OrderFlowHub.tracked())
            scanDepartments(cfg, mode, departments)
        } else {
            // Agents still need real prints and depth for the symbols they are analysing.
            val wanted = OrderFlowHub.tracked()
            if (wanted.isEmpty()) BitgetStream.stop() else BitgetStream.ensure(wanted)
        }
        scanForexCfd(cfg, mode, departments)
        if (mode == TradingModeStore.LIVE) scanDayStyle(cfg)
        // Demo and Live run the same pipeline: the full agent and veto cycle runs beside the departments in both accounts,
        // so every agent and bot trades whichever account is selected (Live never waits on promotion).
        if (mode == TradingModeStore.LIVE || PositionRules.refusal(openPositions, "", null, departments) == null) {
            scanAndEnter(cfg, mode)
        }
    }

    private fun usesDepartmentStrategies(d: DepartmentConfig, mode: String): Boolean =
        d.universe == PairUniverse.DEPARTMENTS && (mode != TradingModeStore.LIVE || d.liveDepartmentStrategies || (d.dayEnabled && d.liveDaySquadEnabled))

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

    /** One pair per step during the hour before a session: research, code, test and review without placing orders. */
    private suspend fun study(status: SessionStatus, cfg: AutoConfig) {
        val key = status.studying.joinToString("+") { "${it.name}@${SessionSchedule.nextOpen(it, System.currentTimeMillis())}" }
        if (key != studyKey) {
            studyKey = key
            studied.clear()
            SessionStore.clear()
        }
        if (studied.size >= STUDY_PAIRS) return
        val candidate = inUniverse(PerpetualUniverseScanner.scan())
            .sortedByDescending { ProfitFirstScalpingPolicy.candidateScore(it) }
            .firstOrNull { "${it.broker}:${it.symbol}" !in studied } ?: return
        studied += "${candidate.broker}:${candidate.symbol}"
        val report = AgentCycleRunner.run(candidate.symbol, candidate.broker, cfg.capitalUsd, cfg.leverage, cfg.bot.botName)
        if (report == null) {
            log("[STUDY] ${candidate.symbol}: no fresh candles.")
            return
        }
        val chosen = report.chosen
        val summary = "regime ${report.research?.regime ?: "unknown"}, decision ${report.decision}" +
            (chosen?.let { ", strategy ${it.spec.id} (design PF ${String.format(Locale.US, "%.2f", it.score)})" } ?: ", no validated edge")
        if (chosen != null) SessionStore.add(Opportunity(candidate.symbol, candidate.broker, chosen.spec.id, report.side, summary))
        log("[STUDY ${studied.size}/$STUDY_PAIRS] ${candidate.symbol} for ${status.studying.joinToString(" + ") { it.label }}: $summary")
        TradeHistory.event(JournalEvent(System.currentTimeMillis(), EventType.STUDY, candidate.symbol, summary,
            report.phases.map { "${it.role.label}: ${it.text}" } + listOfNotNull(chosen?.let { "strategy rules: ${RuleText.describe(it.spec)}" })))
    }

    /** Critic: rewrites the rules behind a queued losing trade and records every version tried. */
    private suspend fun reviseNextLoss() {
        val loss = LossQueue.take() ?: return
        var settled = false
        try {
            val klines = MarketRepository.klines(loss.symbol, ExchangePolicy.LABEL, "15m", 600)
            if (klines.size < 200) return
            val series = Series.from(klines)
            val brief = withContext(Dispatchers.IO) { CriticDesk.brief(AppGraph.hub.fullJournal(), loss.symbol, loss.strategyId, session = loss.entrySession.takeIf { it != "UNKNOWN" }) }
            val own = loss.strategyId?.let { AppGraph.strategyBook.get(it)?.spec }
            val adopted = withContext(Dispatchers.Default) {
                // The losing strategy first, then fresh ideas for this market if it cannot be repaired.
                val specs = (listOfNotNull(own) + CriticLab.seeds(series, session = loss.entrySession)).distinctBy { it.id }.take(1)
                var found: StrategySpec? = null
                for (spec in specs) {
                    val discarded = ArrayList<String>()
                    val result = CriticLab.improve(series, spec, loss.symbol, AppGraph.strategyBook, AppGraph.ledger, System.currentTimeMillis(),
                        realLossTimes = brief.losingEntryTimes, rejected = { discarded += it }, session = loss.entrySession.takeIf { it != "UNKNOWN" })
                    if (discarded.isNotEmpty()) TradeHistory.event(JournalEvent(System.currentTimeMillis(), EventType.DISCARDED, loss.symbol,
                        "Critic discarded ${discarded.size} rule variants of ${spec.id}", discarded))
                    result.attempts.forEach { AppGraph.hub.observer?.rewritten(loss.symbol, it.change, it.adopted, it.verdict) }
                    val sessionName = loss.entrySession.takeIf { it in setOf("NEW_YORK", "LONDON", "ASIA") }
                    val token = AuthRepository.idToken()
                    if (sessionName != null && token != null) {
                        fun version(candidate: StrategySpec): String = java.security.MessageDigest.getInstance("SHA-256")
                            .digest(StrategyCodec.fingerprint(candidate).toByteArray(Charsets.UTF_8))
                            .joinToString("") { "%02x".format(it) }
                        for (attempt in result.attempts) {
                            val candidateVersion = version(attempt.change.newSpec)
                            val payload = JSONObject()
                                .put("before", attempt.change.before)
                                .put("after", attempt.change.after)
                                .put("adopted", attempt.adopted)
                                .put("verdict", attempt.verdict)
                                .put("strategyRules", RuleText.describe(attempt.change.newSpec))
                                .put("reviewedAtMs", System.currentTimeMillis())
                            val audit = JSONObject()
                                .put("action", "experiment")
                                .put("session", sessionName)
                                .put("strategyId", spec.id)
                                .put("strategyVersion", candidateVersion)
                                .put("parentVersion", version(spec))
                                .put("stage", if (attempt.adopted) "validation" else "reject")
                                .put("reason", if (attempt.adopted) JSONObject.NULL else attempt.verdict)
                                .put("payload", payload)
                            try { ApiClient.postJson("/api/critic", audit.toString(), token) }
                            catch (_: Exception) { /* local rejection ledger remains authoritative until backend reconnects */ }
                        }
                    }
                    TradeHistory.event(JournalEvent(System.currentTimeMillis(), EventType.REWRITE, loss.symbol, "Critic review after a loss: ${result.note}",
                        listOf("losing trade used: ${loss.strategyId ?: "manual or unrecorded"}", "worked on: ${RuleText.describe(spec)}",
                            "rewrites tried: ${result.attempts.size}", "review number ${loss.tries + 1}") +
                            result.attempts.map { "rewritten rule: ${it.change.before} -> ${it.change.after}; ${if (it.adopted) "adopted" else "discarded"}; " +
                                "real losing trades avoided ${it.change.realLossesAvoided}; ${it.verdict}" } + brief.lines))
                    found = result.adopted
                    if (found != null) break
                }
                found
            }
            AppGraph.hub.saveMemory()
            if (adopted != null) {
                settled = true
                SessionStore.add(Opportunity(loss.symbol, loss.broker, adopted.id, null, "rewritten by Critic after a loss: ${adopted.id}"))
                log("[CRITIC] ${loss.symbol}: rewritten strategy adopted: ${RuleText.describe(adopted)}")
            } else {
                log("[CRITIC] ${loss.symbol}: no rewrite passed yet.")
            }
        } finally {
            if (!settled && !LossQueue.retry(loss)) log("[CRITIC] ${loss.symbol}: ${loss.tries + 1} reviews without a passing rewrite; it stays queued.")
        }
    }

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

    private suspend fun scanAndEnter(cfg: AutoConfig, mode: String) {
        val live = mode == TradingModeStore.LIVE
        if (live && System.currentTimeMillis() < liveCooldownUntilMs) return
        // Refresh the complete cached Bitget USDT perpetual universe. The scanner returns ranked
        // candidates from the exchange catalogues; entries are then limited to the trading universe.
        AgentActivityBus.operation(stage = "SCAN", detail = "Refreshing cached Bitget USDT perpetual universe; mode=$mode.")
        val scanned = inUniverse(PerpetualUniverseScanner.scan()).filter { c -> live || openPositions.none { it.dept == null && it.position.symbol == c.symbol } }
        AgentActivityBus.operation(stage = "UNIVERSE", detail = "${PerpetualUniverseScanner.status.instruments} instruments, ${PerpetualUniverseScanner.status.tickers} tickers, ${PerpetualUniverseScanner.status.eligible} eligible; source=${PerpetualUniverseScanner.status.source}.")
        val busy = if (live) OrderLedger.all()
            .filter { it.mode == TradingModeStore.LIVE && it.active }
            .map { it.exchange.lowercase(Locale.US) to it.symbol }.toSet() else emptySet()
        if (PureStrategy.isActive(PureStrategyStore.enabled, mode)) {
            scanAndEnterPure(cfg, scanned)
            return
        }
        val pool = scanned.filter { candidate ->
            val ex = candidate.broker.lowercase(Locale.US)
            ExchangePolicy.allowed(ex) && (ex to candidate.symbol) !in busy &&
                candidate.spreadScoreOk && (EntryPolicy.open ||
                    candidate.signal != TradeSignalType.NONE && candidate.confidence >= ProfitFirstScalpingPolicy.MIN_CANDIDATE_CONFIDENCE)
        }.filter { candleRotation.due("$mode:${it.symbol}", System.currentTimeMillis()) }
        val waiting = candleRotation.waiting(mode, System.currentTimeMillis())
        val ranked = pool.sortedByDescending { ProfitFirstScalpingPolicy.candidateScore(it) }
        val briefed = briefedFirst(ranked)
        // Do not let one stale top-ranked quote starve every other candidate.
        // Pick the highest-ranked candidate that still has a fresh executable price.
        val picked = briefed.firstNotNullOfOrNull { candidate ->
            MarketRepository.lastPrice(candidate.symbol, candidate.broker)
                ?.takeIf { it.isFinite() && it > 0.0 }
                ?.let { price -> candidate.copy(price = price) }
        }
        if (PerpetualUniverseScanner.status.warning != null) {
            log("[SCANNER] ${PerpetualUniverseScanner.status.warning}")
        }
        log("[SCANNER] universe=${PerpetualUniverseScanner.status.instruments}, tickers=${PerpetualUniverseScanner.status.tickers}, eligible=${PerpetualUniverseScanner.status.eligible}, source=${PerpetualUniverseScanner.status.source}")
        if (picked == null) {
            val spreadRejected = scanned.count { !it.spreadScoreOk }
            val noSignal = scanned.count { it.signal == TradeSignalType.NONE }
            val lowConfidence = scanned.count { it.confidence < ProfitFirstScalpingPolicy.MIN_CANDIDATE_CONFIDENCE }
            val noExecutablePrice = briefed.size
            if (ranked.isEmpty() && waiting > 0) {
                AgentActivityBus.operation(stage = "WAITING", detail = "$waiting pair(s) already analysed on this 15m candle; they are re-checked when it closes.")
                return
            }
            val detail = "No executable candidate. universe=${scanned.size}, ranked=${ranked.size}, briefed=${briefed.size}, spreadRejected=$spreadRejected, noSignal=$noSignal, lowConfidence=$lowConfidence, missingFreshPrice=$noExecutablePrice."
            AgentActivityBus.operation(stage = "NO CANDIDATE", detail = detail)
            if (scanned.isEmpty() || (ranked.isNotEmpty() && briefed.isNotEmpty())) {
                Audit.broken("MARKET", "Market scanner", detail + (PerpetualUniverseScanner.status.warning?.let { " $it" } ?: ""), mode, stage = AuditStage.EVALUATION)
            } else {
                Audit.note("MARKET", "Market scanner", AuditOutcome.NO_OPPORTUNITY, detail, AuditStage.EVALUATION, mode, listOf(
                    AuditCondition("Spread acceptable", spreadRejected == 0, "$spreadRejected rejected"),
                    AuditCondition("Has a signal", noSignal == 0, "$noSignal without one"),
                    AuditCondition("Confidence floor ${ProfitFirstScalpingPolicy.MIN_CANDIDATE_CONFIDENCE}", lowConfidence == 0, "$lowConfidence below it")))
            }
            log("[SCAN] $detail Re-scanning on the next tick.")
            return
        }
        AgentActivityBus.operation(picked.symbol, "CANDIDATE", "Selected ${picked.symbol} on ${picked.broker} at ${picked.price}; confidence ${picked.confidence}.")
        // Agent cycle: research -> code -> test -> trade -> review. Runs on every pick.
        val cycle = AgentCycleRunner.run(picked.symbol, picked.broker, cfg.capitalUsd, cfg.leverage, cfg.bot.botName, interval = "15m")
        if (cycle == null) {
            AgentActivityBus.operation(picked.symbol, "DATA BLOCK", "No fresh broker 15m candles; this candidate was skipped and no order was attempted.")
            log("[AGENTS] No fresh broker candles for ${picked.symbol}; entry blocked. Live requires live market data.")
            Audit.broken(picked.symbol, "Market data", "No fresh broker candles; no order was attempted", mode)
            return
        }
        cycle.phases.asReversed().forEach { log("[${it.role.label.uppercase()}] ${it.text}") }
        // The strategy verdict cannot change until the next 15m candle closes, so the next pass tries another pair.
        if (cycle.decision != CycleDecision.TRADE) candleRotation.judged("$mode:${picked.symbol}", System.currentTimeMillis())
        AgentActivityBus.operation(picked.symbol, "AGENT DECISION", "Agent cycle returned ${cycle.decision}; side=${cycle.side ?: "none"}.", cycle.side, cycle.decision)
        if (cycle.decision != CycleDecision.TRADE) {
            val idea = cycle.chosen?.spec
            if (idea != null && cycle.decision != CycleDecision.HOLD) {
                TradeHistory.event(JournalEvent(System.currentTimeMillis(), EventType.DISCARDED, picked.symbol, "Discarded trade idea: ${cycle.decision}",
                    listOf("rules: ${RuleText.describe(idea)}") + cycle.phases.map { "${it.role.label}: ${it.text}" }))
            }
            return
        }

        // Independent candle-intelligence confirmation is applied after the agent cycle and before any order intent
        // is constructed. Both 5m and 15m feeds must agree; 1h may be neutral but may not contradict them.
        val candles5m = MarketRepository.klines(picked.symbol, picked.broker, "5m", 600)
            .map { MarketCandle(it.t, it.o, it.h, it.l, it.c, it.v) }
        val candles15m = MarketRepository.klines(picked.symbol, picked.broker, "15m", 200)
            .map { MarketCandle(it.t, it.o, it.h, it.l, it.c, it.v) }
        val candles1h = MarketRepository.klines(picked.symbol, picked.broker, "1h", 100)
            .map { MarketCandle(it.t, it.o, it.h, it.l, it.c, it.v) }

        // Intel analytics are refreshed independently of trade decisions by IntelligenceRefreshWorker.

        val intelligence5m = InstitutionalCandleIntelligence.analyze(candles5m)
        val intelligence15m = InstitutionalCandleIntelligence.analyze(candles15m)
        val intelligence1h = InstitutionalCandleIntelligence.analyze(candles1h)

        // Session AMD and live order-book intelligence participate in every bot entry decision.
        val amd = SessionAmdIntelligence.evaluate(candles5m)
        val liveBook = MarketRepository.orderBook(picked.symbol, picked.broker, 20)
        val orderFlow = OrderBookStrategy.evaluate(liveBook, picked.price)
        val checkAt = System.currentTimeMillis()
        OrderFlowHub.track(picked.symbol, checkAt)
        OrderFlowHub.onPolledTrades(picked.symbol, MarketRepository.recentTrades(picked.symbol, picked.broker), checkAt, liveBook)
        val tapeReading = OrderFlowHub.tapeReading(picked.symbol, checkAt)
        val structural = SessionRuntime.analyze(candles15m, candles15m.size >= 25 && liveBook != null &&
            SessionRuntime.candlesCurrent(candles15m, 15 * 60_000L))
        val institutional15m = InstitutionalCandleIntelligence.analyze(candles15m)
        val fvgGap15m = institutional15m.bullishFvg ?: institutional15m.bearishFvg
        val marketContext = AppGraph.hub.marketContext(picked.symbol, picked.broker)
        val isLongBias = structural.bias == "long"
        val isShortBias = structural.bias == "short"
        val biasDir = if (isLongBias) 1 else if (isShortBias) -1 else 0
        val cvdOk = tapeReading?.cvdConfirms(biasDir) ?: false
        val tapeOk = tapeReading?.aggressionConfirms(biasDir) ?: false
        val slip = orderFlow.spreadBps?.let { spread -> if (orderFlow.depthUsd > 0.0) spread + (cfg.capitalUsd * cfg.leverage / orderFlow.depthUsd) * 10.0 else null }
        val finalEvidence = structural.copy(
            cvdConfirmed = cvdOk, tapeAggressionConfirmed = tapeOk, spreadBps = orderFlow.spreadBps,
            flowLong = tapeReading?.let { it.cvdConfirms(1) && it.aggressionConfirms(1) } ?: false,
            flowShort = tapeReading?.let { it.cvdConfirms(-1) && it.aggressionConfirms(-1) } ?: false,
            expectedSlippageBps = slip, marketIntelligenceAvailable = marketContext.oracleMarketStatus == "ok",
            bosConfirmed = structural.bosConfirmed || institutional15m.bullishBreakOfStructure || institutional15m.bearishBreakOfStructure,
            fvgLower = structural.fvgLower ?: fvgGap15m?.lower, fvgUpper = structural.fvgUpper ?: fvgGap15m?.upper
        )
        val finalGate = SessionRuntime.evaluate(cycle.session, finalEvidence, cycle.chosen?.spec?.family ?: "", live, marketContext.economicEventBlocked, cycle.side)
        AppGraph.hub.lastReport = cycle.copy(sessionGate = finalGate)
        if (cycle.session == null || cycle.session != SessionRuntime.current() || !finalGate.allowed) {
            val reasons = finalGate.reasons.joinToString("; ")
            AgentActivityBus.operation(picked.symbol, "SESSION POLICY VETO", "Final pre-order validation failed: $reasons", decision = CycleDecision.BLOCKED)
            log("[SESSION POLICY BLOCK] ${picked.symbol}: $reasons; no order was sent.")
            Audit.refused(picked.symbol, "Session policy", reasons.ifBlank { "the session changed during analysis" }, mode, null)
            return
        }
        AgentActivityBus.operation(picked.symbol, "SESSION AMD", "${amd.session} • ${amd.phase} • ${amd.direction} • confidence=${amd.confidence}; ${amd.explanation}")
        AgentActivityBus.operation(picked.symbol, "ORDER FLOW", "imbalance=${String.format(Locale.US, "%+.1f", orderFlow.imbalancePct)}%, spread=${orderFlow.spreadBps?.let { String.format(Locale.US, "%.2f", it) } ?: "n/a"} bps, depth=${String.format(Locale.US, "%.0f", orderFlow.depthUsd)} USDT, quality=${orderFlow.quality}/100.")
        if (amd.phase == AmdPhase.MANIPULATION && !EntryPolicy.bypass("AMD manipulation wait")) {
            AgentActivityBus.operation(picked.symbol, "AMD WAIT", "Manipulation/opening range detected. Wait for post-sweep displacement before entry.", decision = CycleDecision.BLOCKED)
            log("[AMD WAIT] ${picked.symbol}: ${amd.explanation} No order sent until distribution is confirmed.")
            Audit.refused(picked.symbol, "Session AMD intelligence", "Waiting out manipulation phase: ${amd.explanation}", mode, null)
            return
        }
        if (amd.direction != SetupDirection.NEUTRAL && amd.phase == AmdPhase.DISTRIBUTION && amd.direction != intelligence5m.direction &&
            !EntryPolicy.bypass("AMD direction conflict")) {
            AgentActivityBus.operation(picked.symbol, "AMD VETO", "Session distribution direction conflicts with 5m candle intelligence.", decision = CycleDecision.BLOCKED)
            log("[AMD VETO] ${picked.symbol}: session distribution ${amd.direction} conflicts with candle direction ${intelligence5m.direction}.")
            Audit.refused(picked.symbol, "Session AMD intelligence", "Distribution ${amd.direction} conflicts with 5m candle direction ${intelligence5m.direction}", mode, null)
            return
        }
        if (!orderFlow.executable && ((orderFlow.spreadBps ?: 0.0) > MAX_OPEN_SPREAD_BPS || !EntryPolicy.bypass("Order-book quality"))) {
            AgentActivityBus.operation(picked.symbol, "ORDER FLOW VETO", orderFlow.warning, decision = CycleDecision.BLOCKED)
            log("[ORDER FLOW BLOCK] ${picked.symbol}: ${orderFlow.warning} No order was sent.")
            Audit.refused(picked.symbol, "Order-flow agent", orderFlow.warning, mode, null)
            return
        }
        if (OrderBookStrategy.conflicts(orderFlow, intelligence5m.direction) && !EntryPolicy.bypass("Order-book imbalance")) {
            AgentActivityBus.operation(picked.symbol, "ORDER FLOW VETO", "Strong order-book imbalance opposes the candle direction.", decision = CycleDecision.BLOCKED)
            log("[ORDER FLOW BLOCK] ${picked.symbol}: strong ${orderFlow.direction} imbalance opposes ${intelligence5m.direction}.")
            Audit.refused(picked.symbol, "Order-flow agent", "Strong ${orderFlow.direction} imbalance opposes ${intelligence5m.direction}", mode, null)
            return
        }
        val minScore = ProfitFirstScalpingPolicy.MIN_MTF_SCORE
        val intelligenceDecision = MultiTimeframeIntelligenceGate.evaluate(
            intelligence5m, intelligence15m, intelligence1h, minScore
        )
        val intel = AppGraph.hub.marketContext(picked.symbol, picked.broker).toContextInputs()
        val strategies5m = StrategyIndicatorLibrary.evaluate(candles5m, intelligence5m.regime, amd, orderFlow, intel)
        val strategies15m = StrategyIndicatorLibrary.evaluate(candles15m, intelligence15m.regime)
        val strategies1h = StrategyIndicatorLibrary.evaluate(candles1h, intelligence1h.regime)
        if ((!strategies5m.indicators.valid || !strategies15m.indicators.valid || !strategies1h.indicators.valid) &&
            !EntryPolicy.bypass("Indicator history")) {
            AgentActivityBus.operation(picked.symbol, "STRATEGY VETO", "Indicator history invalid or insufficient; no order was sent.", decision = CycleDecision.BLOCKED)
            log("[STRATEGY LIBRARY BLOCK] ${picked.symbol}: indicator history invalid or insufficient; no order was sent.")
            Audit.broken(picked.symbol, "Strategy library", "Indicator history invalid or insufficient", mode)
            return
        }
        val sessionFamilyConfirmed = when (cycle.session) {
            com.scalper.bot.agents.TradingSession.NEW_YORK ->
                strategies5m.signals.any { it.family == StrategyFamily.TREND_FOLLOWING || it.family == StrategyFamily.MOMENTUM || it.family == StrategyFamily.BREAKOUT }
            com.scalper.bot.agents.TradingSession.LONDON ->
                strategies5m.signals.any { it.family == StrategyFamily.TREND_FOLLOWING || it.family == StrategyFamily.MOMENTUM || it.family == StrategyFamily.MEAN_REVERSION }
            com.scalper.bot.agents.TradingSession.ASIA ->
                strategies5m.signals.any { it.family == StrategyFamily.TREND_FOLLOWING || it.family == StrategyFamily.MOMENTUM || it.family == StrategyFamily.BREAKOUT ||
                    (it.family == StrategyFamily.MEAN_REVERSION && it.direction == strategies5m.direction) }
            null -> false
        }
        val structuralConfirmation = when (cycle.session) {
            com.scalper.bot.agents.TradingSession.ASIA ->
                strategies5m.signals.any { it.strategyId == "bollinger_rsi_reversion" && it.direction == strategies5m.direction } ||
                    strategies5m.signals.any {
                        it.strategyId in setOf("smc_fvg_sweep_bos", "session_amd_accumulation_manipulation_distribution", "order_block_structure_confirmation") && it.direction == strategies5m.direction
                    }
            else -> strategies5m.signals.any {
                it.strategyId in setOf("smc_fvg_sweep_bos", "session_amd_accumulation_manipulation_distribution", "order_block_structure_confirmation") && it.direction == strategies5m.direction
            }
        }
        val strategyAligned = strategies5m.direction != SetupDirection.NEUTRAL &&
            strategies5m.direction == strategies15m.direction &&
            strategies5m.direction == intelligenceDecision.direction &&
            strategies5m.confidence >= ProfitFirstScalpingPolicy.MIN_STRATEGY_CONFIDENCE && strategies15m.confidence >= ProfitFirstScalpingPolicy.MIN_STRATEGY_CONFIDENCE &&
            sessionFamilyConfirmed && structuralConfirmation &&
            (strategies1h.direction == SetupDirection.NEUTRAL || strategies1h.direction == strategies5m.direction)

        val strategyChecks = listOf(
            AuditCondition("5m has a direction", strategies5m.direction != SetupDirection.NEUTRAL, "${strategies5m.direction}"),
            AuditCondition("15m agrees with 5m", strategies5m.direction == strategies15m.direction, "${strategies15m.direction}"),
            AuditCondition("Candle intelligence agrees", strategies5m.direction == intelligenceDecision.direction, "${intelligenceDecision.direction}"),
            AuditCondition("5m confidence at least ${ProfitFirstScalpingPolicy.MIN_STRATEGY_CONFIDENCE}", strategies5m.confidence >= ProfitFirstScalpingPolicy.MIN_STRATEGY_CONFIDENCE, "${strategies5m.confidence}"),
            AuditCondition("15m confidence at least ${ProfitFirstScalpingPolicy.MIN_STRATEGY_CONFIDENCE}", strategies15m.confidence >= ProfitFirstScalpingPolicy.MIN_STRATEGY_CONFIDENCE, "${strategies15m.confidence}"),
            AuditCondition("Session strategy family present", sessionFamilyConfirmed, "${cycle.session}"),
            AuditCondition("Structural confirmation", structuralConfirmation),
            AuditCondition("1h does not oppose", strategies1h.direction == SetupDirection.NEUTRAL || strategies1h.direction == strategies5m.direction, "${strategies1h.direction}")
        ) + strategies5m.eligibleStrategies.map { AuditCondition("5m strategy $it", true) } + strategies5m.rejectedStrategies.map { AuditCondition("5m strategy", false, it) }
        Audit.note(picked.symbol, "Multi-timeframe strategy consensus", if (strategyAligned) AuditOutcome.PASSED else AuditOutcome.REJECTED,
            if (strategyAligned) "5m, 15m and 1h agree ${strategies5m.direction}" else "Multi-timeframe strategy conflict", AuditStage.EVALUATION, mode, strategyChecks)
        if (!strategyAligned && !EntryPolicy.bypass("Multi-timeframe consensus")) {
            AgentActivityBus.operation(picked.symbol, "STRATEGY VETO", "Multi-timeframe strategy conflict; no order was sent.", decision = CycleDecision.BLOCKED)
            log("[STRATEGY CONFLICT] ${picked.symbol}: 5m strategy=${strategies5m.direction}/${strategies5m.confidence}, " +
                "15m strategy=${strategies15m.direction}/${strategies15m.confidence}, 1h strategy=${strategies1h.direction}/${strategies1h.confidence}, SMC=${intelligence5m.direction}. " +
                "Eligible 5m=${strategies5m.eligibleStrategies.joinToString(",")}; rejected=${strategies5m.rejectedStrategies.joinToString("; ")}. No order was sent.")
            return
        }
        AgentActivityBus.operation(picked.symbol, "STRATEGY CONSENSUS", "5m/15m/1h validation passed; direction=${strategies5m.direction}, confidence=${strategies5m.confidence}/${strategies15m.confidence}/${strategies1h.confidence}.")
        log("[STRATEGY CONSENSUS] ${picked.symbol}: ${strategies5m.eligibleStrategies.joinToString(", ")} " +
            "agree ${strategies5m.direction}; indicators=${strategies5m.indicators.values.size}; " +
            "5m/15m/1h confidence=${strategies5m.confidence}/${strategies15m.confidence}/${strategies1h.confidence}.")
        if (!intelligenceDecision.allowed && !EntryPolicy.bypass("Candle intelligence gate")) {
            Audit.refused(picked.symbol, "Candle intelligence gate", intelligenceDecision.reasons.joinToString("; "), mode, null)
            AgentActivityBus.operation(picked.symbol, "INTELLIGENCE VETO", intelligenceDecision.reasons.joinToString("; "), decision = CycleDecision.BLOCKED)
            log("[INTELLIGENCE BLOCK] ${picked.symbol}: " + intelligenceDecision.reasons.joinToString("; ") +
                ". 5m=${intelligence5m.direction}/${intelligence5m.score}, " +
                "15m=${intelligence15m.direction}/${intelligence15m.score}, 1h=${intelligence1h.direction}/${intelligence1h.score}. " +
                "No order was sent.")
            return
        }
        // In OPEN the strategy that signalled decides the side; the candle intelligence reading is advisory.
        val side = (if (EntryPolicy.open) cycle.side?.uppercase(Locale.US) else null)
            ?: if (intelligenceDecision.direction == SetupDirection.LONG) "LONG" else "SHORT"
        val direction = if (side == "LONG") SetupDirection.LONG else SetupDirection.SHORT
        Audit.signal(picked.symbol, "Agent loop (${cfg.bot.botName})", "$side signal agreed by the agent cycle, strategy consensus and candle intelligence", mode, strategyChecks)
        val combinedConfidence = (minOf(strategies5m.confidence, strategies15m.confidence) * 0.8 + orderFlow.quality * 0.2).toInt().coerceIn(0, 100)
        val baseCapitalUsd = ProfitFirstScalpingPolicy.positionCapital(cfg.capitalUsd, combinedConfidence)
        // The trading desk (verified agents only) can resize this trade within hard bounds, never above the configured capital.
        // It cannot veto or delay an order; the risk guard below still evaluates the final size.
        val deskVote = DeskRuntime.advise(picked.symbol, side == "LONG")
        // A strategy on controlled forward testing keeps its reduced size whatever the confidence or desk vote say.
        val tradeCapitalUsd = minOf(cfg.capitalUsd, baseCapitalUsd * deskVote.sizeFactor) * cycle.sizeFactor
        if (cycle.sizeFactor < 1.0) log("[FORWARD TEST] ${picked.symbol}: under-sampled strategy, size reduced to ${(cycle.sizeFactor * 100).toInt()}%.")
        AgentActivityBus.operation(picked.symbol, "DESK VOTE", "${deskVote.note}; size x${String.format(Locale.US, "%.2f", deskVote.sizeFactor)}.", side)
        Audit.note(picked.symbol, "Trading desk", AuditOutcome.PASSED, "${deskVote.note}; size x${deskVote.sizeFactor} (sizes only, cannot veto)", mode = mode, flowId = DecisionAudit.flowFor(picked.symbol))
        log("[DESK VOTE] ${picked.symbol} $side: ${deskVote.note}; size x${String.format(Locale.US, "%.2f", deskVote.sizeFactor)}.")
        log("[PROFIT-FIRST SIZING] ${String.format(Locale.US, "%.2f", tradeCapitalUsd)} USDT allocated from configured ${String.format(Locale.US, "%.2f", cfg.capitalUsd)} USDT; strategy/book confidence=${combinedConfidence}%.")
        if (cycle.side != null && !cycle.side.equals(side, ignoreCase = true)) {
            log("[INTELLIGENCE VETO] Agent cycle direction ${cycle.side} conflicts with candle intelligence ${side}; no order was sent.")
            Audit.refused(picked.symbol, "Candle intelligence gate", "Agent cycle direction ${cycle.side} conflicts with $side", mode)
            return
        }
        AgentActivityBus.operation(picked.symbol, "INTELLIGENCE APPROVED", "Direction=$side, score=${intelligence5m.score}/100, regime=${intelligence5m.regime}.", side, CycleDecision.TRADE)
        log("[INTELLIGENCE APPROVED] ${picked.symbol} ${side} score=${intelligence5m.score}/100; " +
            "regime=${intelligence5m.regime}; 5m/15m aligned; 1h=${intelligence1h.direction}. " +
            intelligence5m.reasons.joinToString("; "))
        // Build executable TP/SL from opposing liquidity and auction levels, not arbitrary fixed percentages.
        val entryPrice = MarketRepository.lastPrice(picked.symbol, picked.broker)
        if (entryPrice == null || !entryPrice.isFinite() || entryPrice <= 0.0) {
            log("[TARGET PLAN BLOCK] ${picked.symbol}: no fresh executable entry price; no order was sent.")
            Audit.broken(picked.symbol, "Target planner", "No fresh executable entry price", mode, DecisionAudit.flowFor(picked.symbol))
            return
        }
        val auctionSnapshot = AuctionMarketStrategyEngine.evaluate(candles5m)
        val targetResult = InstitutionalTargetPlanner.plan(
            candles = candles5m,
            auction = auctionSnapshot,
            direction = direction,
            entryPrice = entryPrice,
            maxStopLossPercent = ProfitFirstScalpingPolicy.MAX_STRUCTURAL_STOP_PERCENT,
            minRewardToRisk = ProfitFirstScalpingPolicy.MIN_REWARD_TO_RISK
        )
        val targetPlan = targetResult.plan
        // OPEN falls back to the signalling strategy's own stop and target when no structural plan exists.
        val fallback = cycle.intent?.takeIf { targetPlan == null && EntryPolicy.bypass("Structural target planner") }
        if (targetPlan == null && fallback == null) {
            log("[TARGET PLAN BLOCK] ${picked.symbol}: ${targetResult.reason}. No order was sent.")
            Audit.refused(picked.symbol, "Target planner", targetResult.reason, mode)
            return
        }
        val tp = targetPlan?.tpPercent ?: fallback!!.tpPercent
        val sl = targetPlan?.slPercent ?: fallback!!.slPercent
        val plannedCandidate = picked.copy(price = entryPrice)
        if (cycle.intent != null && (cycle.intent.tpPercent != tp || cycle.intent.slPercent != sl)) {
            log("[TARGET PLAN] Agent percentage targets were superseded by structural liquidity/auction levels.")
        }
        AgentActivityBus.operation(picked.symbol, "TARGET PLAN", "${targetResult.reason}; TP=${String.format(Locale.US, "%.4f", tp)}%, SL=${String.format(Locale.US, "%.4f", sl)}%.", side)
        log("[TARGET PLAN] ${picked.symbol}: ${targetResult.reason}; TP=${String.format(Locale.US, "%.4f", tp)}%, SL=${String.format(Locale.US, "%.4f", sl)}%.")

        pickedPair = PickedPair(picked.symbol, picked.broker, entryPrice)

        val intent = OrderIntent(
            symbol = picked.symbol,
            broker = picked.broker,
            side = side,
            capitalUsd = tradeCapitalUsd,
            leverage = cfg.leverage,
            tpPercent = tp,
            slPercent = sl
        )
        // Demo deliberately observes balance/exposure breaches instead of using them as entry blockers.
        if (mode == TradingModeStore.DEMO) {
            val projected = openPositions.sumOf { it.notionalUsd } + tradeCapitalUsd * cfg.leverage
            if (projected > TradingModeStore.demoBalanceUsd()) {
                log("[DEMO AUDIT] Projected exposure exceeds Demo equity; recorded for observation, not used to veto the simulation.")
            }
        }
        val verdict = AppGraph.riskGuardFor(mode).evaluate(intent)
        if (mode != TradingModeStore.DEMO && !verdict.allowed) {
            pickedPair = null
            Audit.refused(picked.symbol, "Risk guard", verdict.reasons.joinToString(" "), mode)
            if (live) {
                // Live keeps running after a policy veto; no daily-loss or loss-streak stop is configured.
                liveCooldownUntilMs = System.currentTimeMillis() + LIVE_RISK_BLOCK_COOLDOWN_MS
                AgentActivityBus.operation(picked.symbol, "RISK VETO", verdict.reasons.joinToString(" ") + " Live remains enabled; retry after cooldown.", side, CycleDecision.BLOCKED)
                log("[RISK BLOCKED] " + verdict.reasons.joinToString(" ") + " Live auto-trading stays on and re-checks in ${LIVE_RISK_BLOCK_COOLDOWN_MS / 1000}s.")
            } else {
                halt("[RISK BLOCKED] " + verdict.reasons.joinToString(" "))
            }
            return
        }

        val blocked = if (mode == TradingModeStore.DEMO) null else correlationRefusal(mode, picked.symbol, side, tradeCapitalUsd * cfg.leverage)
            ?: FundingFilter.refusal(side, MarketRepository.ticker(picked.symbol, picked.broker)?.fundingRate)
        if (blocked != null) {
            pickedPair = null
            if (live) liveCooldownUntilMs = System.currentTimeMillis() + LIVE_ENTRY_COOLDOWN_MS
            log("[RISK BLOCKED] ${picked.symbol}: $blocked.")
            Audit.refused(picked.symbol, "Correlation and funding filter", blocked, mode)
            return
        }

        if (!entriesAllowed()) {
            pickedPair = null
            log("[SESSION] ${picked.symbol}: the session closed during analysis; no order was sent.")
            Audit.refused(picked.symbol, "Session clock", "The session closed during analysis", mode)
            return
        }
        // The analysis above takes many network calls. If the account was switched meanwhile, this pass belongs to the
        // old account and must not send an order: the next pass runs on the newly selected one.
        if (TradingModeStore.current() != mode) {
            pickedPair = null
            log("[MODE] ${picked.symbol}: the account was switched to ${TradingModeStore.current().uppercase(Locale.US)} during analysis; no order was sent from the ${mode.uppercase(Locale.US)} pass.")
            Audit.refused(picked.symbol, "Account guard", "You switched the account during analysis; the old pass sends nothing", mode)
            return
        }

        // The order and the bookkeeping that records it must not be torn apart by a stop request: a Live order whose
        // outcome was never recorded would be an unreconciled position.
        withContext(NonCancellable) {
            val ev = cycle.sessionGate?.evidence
            OrderBallots.put(picked.symbol, EvidenceFamilies.fromSession("Agent cycle ${cycle.chosen?.spec?.id ?: "(no strategy)"}",
                structure = ev != null && (ev.bias != null || ev.bosConfirmed), liquidity = ev != null && ((ev.sweep && ev.reclaim) || ev.liquidityRejection),
                momentum = ev != null && ev.displacement && ev.fvg, orderFlow = ev != null && ev.cvdConfirmed && ev.tapeAggressionConfirmed,
                executionOk = ev?.spreadBps != null && ev.expectedSlippageBps != null, riskOk = cycle.sessionGate?.allowed == true))
            val exec = ExecutionRepository.placeOrder(intent, requestedMode = mode, strategyId = cycle.chosen?.spec?.id, agent = cfg.bot.botName)
            when {
                !exec.accepted -> {
                    AgentActivityBus.operation(picked.symbol, "ORDER REJECTED", exec.message, side, CycleDecision.BLOCKED)
                    log("[ORDER REJECTED] ${exec.message}")
                    pickedPair = null
                    if (live) liveCooldownUntilMs = System.currentTimeMillis() + LIVE_ENTRY_COOLDOWN_MS
                }
                mode == TradingModeStore.DEMO -> {
                    log("[ORDER DEMO] ${exec.message}")
                    val state = AutonomousTradeState(
                        isAutoExecutionEnabled = true,
                        isWeekendBlocked = false,
                        selectedCapitalUsd = tradeCapitalUsd,
                        leverage = cfg.leverage,
                        marginMode = cfg.marginMode,
                        orderType = cfg.orderType,
                        tpSlEnabled = cfg.tpSlEnabled,
                        tpPercent = tp,
                        slPercent = sl,
                        protectCapitalMode = cfg.protectCapital,
                        activeBot = cfg.bot,
                        activeAlphaAgent = cfg.alphaAgent,
                        currentlySelectedPair = picked.symbol,
                        currentlySelectedBroker = picked.broker
                    )
                    val opened = AutonomousTradeEngine.openScalpPosition(state, plannedCandidate.copy(price = exec.entryPrice ?: plannedCandidate.price), side)
                    add(ManagedPosition(opened, tp, sl, cycle.chosen?.spec?.id, cfg.leverage, openedAtMs = System.currentTimeMillis()), cycle)
                    AgentActivityBus.operation(picked.symbol, "DEMO POSITION", "${opened.botName} opened $side; capital=${String.format(Locale.US, "%.2f", opened.allocatedCapitalUsd)} USDT.", side, CycleDecision.TRADE)
                    journalEntry(opened.symbol, side, opened.entryPrice, "agent loop, Demo", cycle.chosen?.spec, listOf("TP $tp% SL $sl% from structural levels", "strategies voting: ${voters(strategies5m, side)}", "desk: ${deskVote.note}"), opened.id)
                    log("[DEMO OPEN] ${opened.botName} picked ${opened.symbol} (${opened.broker}) $side with ${String.format(Locale.US, "%.2f", opened.allocatedCapitalUsd)}")
                }
                else -> {
                    val summary = "${picked.symbol} $side • ${exec.exchangeOrderId ?: "accepted; ID unavailable"}"
                    pickedPair = null
                    // The order ledger tracks it and ExecutionRouter reconciles it against the exchange in the background;
                    // the exchange-side TP/SL closes it. No synthetic local position or PnL is created for Live orders.
                    liveCooldownUntilMs = System.currentTimeMillis() + LIVE_ENTRY_COOLDOWN_MS
                    AgentActivityBus.operation(picked.symbol, "LIVE ORDER ACCEPTED", "$summary. ${EntryStopPolicy.entryProtection}", side, CycleDecision.TRADE)
                    journalEntry(picked.symbol, side, entryPrice, "agent loop, Live", cycle.chosen?.spec, listOf("TP $tp% SL $sl%", "strategies voting: ${voters(strategies5m, side)}", "desk: ${deskVote.note}"))
                    log("[LIVE ORDER ACCEPTED] $summary. ${EntryStopPolicy.entryProtection} Auto-trading continues scanning.")
                }
            }
        }
    }

    private fun voters(result: StrategyLibraryResult, side: String): String =
        result.signals.filter { it.direction.name == side && it.score >= 55 }.joinToString(", ") { it.strategyId }.ifEmpty { "none" }

    /** Rotates through studied opportunities, alternating with the live ranking so fresh movers are still seen. */
    private fun briefedFirst(ranked: List<TradableCandidate>): List<TradableCandidate> {
        val watch = SessionStore.opportunities
        briefCursor++
        if (watch.isEmpty() || ranked.isEmpty()) return ranked
        if (briefCursor % 2 == 0) return PureStrategy.window(ranked, briefCursor / 2, ranked.size)
        val target = watch[Math.floorMod(briefCursor / 2, watch.size)]
        val match = ranked.firstOrNull { it.symbol == target.symbol && it.broker == target.broker } ?: return ranked
        return listOf(match) + (ranked - match)
    }

    /** Opens a Demo trade from a studied or Critic-rewritten strategy that is signalling now. */
    private suspend fun enterLearned(cfg: AutoConfig, scanned: List<TradableCandidate>, capital: Double): Boolean {
        for (o in SessionStore.opportunities) {
            val id = o.strategyId ?: continue
            val entry = AppGraph.strategyBook.get(id) ?: continue
            if (AppGraph.strategyBook.isDemoted(id)) continue
            val candidate = scanned.firstOrNull { it.symbol == o.symbol && it.broker == o.broker } ?: continue
            val klines = MarketRepository.klines(o.symbol, o.broker, "5m", 600)
            if (klines.size < 200) continue
            val signal = withContext(Dispatchers.Default) { Series.from(klines).let { CompiledStrategy(entry.spec, it).signalAt(it.size - 2) } }
            if (signal == 0) continue
            if (openPositions.any { it.dept == null && it.position.symbol == o.symbol }) continue
            val price = MarketRepository.lastPrice(o.symbol, o.broker)
            if (price == null || !price.isFinite() || price <= 0.0) continue
            if (!PureStrategy.isActive(PureStrategyStore.enabled, TradingModeStore.current()) || !entriesAllowed()) return true
            val side = if (signal > 0) "LONG" else "SHORT"
            val opened = openPure(cfg, candidate.copy(price = price), side, capital, PureStrategy.ID_PREFIX + id, entry.spec.tpPct, entry.spec.slPct) ?: continue
            journalEntry(o.symbol, side, price, "learned strategy, Demo", entry.spec, listOf("study note: ${o.note}"), opened.id)
            return true
        }
        return false
    }

    /** Opens a pure-test position; null (with a log line) when the position rules refuse it. */
    private fun openPure(
        cfg: AutoConfig, candidate: TradableCandidate, side: String, capital: Double, strategyId: String, tp: Double, sl: Double,
        dept: TradingDept? = null, agent: String = cfg.bot.botName
    ): ActiveScalpPosition? {
        (AgentControls.refusal(agent, TradingModeStore.DEMO) ?: ForexAutoTradePolicy.entryRefusal(candidate.symbol))?.let {
            log("[PURE SKIP] ${candidate.symbol}: $it")
            Audit.refused(candidate.symbol, "Agent permission", it, TradingModeStore.DEMO)
            return null
        }
        val refusal = PositionRules.refusal(openPositions, candidate.symbol, dept, DepartmentStore.config)
            ?: PositionRules.exposureRefusal(openPositions, candidate.symbol, capital, cfg.leverage, TradingModeStore.demoBalanceUsd(), null)
        if (refusal != null) {
            log("[PURE SKIP] ${candidate.symbol}: $refusal.")
            Audit.refused(candidate.symbol, "Position rules (Pure Test)", refusal, TradingModeStore.DEMO)
            return null
        }
        val opened = openDemo(cfg, candidate.copy(price = candidate.price), side, capital, tp, sl)
        val flow = Audit.signal(opened.symbol, "Pure Test $strategyId", "$side opened on the paper account with veto layers off", TradingModeStore.DEMO)
        DecisionAudit.bind(opened.id, flow)
        Audit.order(opened.symbol, TradingModeStore.DEMO, side, strategyId, true, "Pure Test paper position.", null, flow)
        add(ManagedPosition(opened, tp, sl, strategyId, cfg.leverage, dept = dept, openedAtMs = System.currentTimeMillis()), null)
        AgentControls.opened(agent, TradingModeStore.DEMO, opened.symbol, side)
        // Pure Test entries do not pass through the order repository, so their Live copy is requested here. Live keeps its gates.
        ExecutionRepository.mirrorToLive(
            OrderIntent(candidate.symbol, candidate.broker, side, capital, cfg.leverage, tp, sl), agent,
            strategyId, agent
        )
        log("[PURE OPEN] ${opened.botName} ${opened.symbol} (${opened.broker}) $side @ ${candidate.price} | ${PureStrategy.strategiesOf(strategyId).joinToString(", ")}")
        return opened
    }

    private fun openDemo(cfg: AutoConfig, candidate: TradableCandidate, side: String, capital: Double, tp: Double, sl: Double): ActiveScalpPosition =
        newDemoPosition(cfg, candidate, side, capital, tp, sl).also { p -> DecisionAudit.flowFor(p.symbol)?.let { DecisionAudit.bind(p.id, it) } }

    private fun newDemoPosition(cfg: AutoConfig, candidate: TradableCandidate, side: String, capital: Double, tp: Double, sl: Double): ActiveScalpPosition {
        fundDemoEntry(capital)
        val state = AutonomousTradeState(
            isAutoExecutionEnabled = true,
            selectedCapitalUsd = capital,
            leverage = cfg.leverage,
            marginMode = cfg.marginMode,
            orderType = cfg.orderType,
            tpPercent = tp,
            slPercent = sl,
            activeBot = cfg.bot,
            activeAlphaAgent = cfg.alphaAgent,
            currentlySelectedPair = candidate.symbol,
            currentlySelectedBroker = candidate.broker
        )
        return AutonomousTradeEngine.openScalpPosition(state, candidate, side)
    }

    // ---- Departments -------------------------------------------------------------------------------------------------

    /** Same-direction correlated positions may use at most half of the total exposure ceiling. Pure Test skips this. */
    /** The Live-only checks the agent loops run in Live mode, applied to the Live copy of a Demo order. */
    internal fun liveMirrorRefusal(intent: OrderIntent, agent: String): String? {
        val verdict = AppGraph.riskGuardFor(TradingModeStore.LIVE).evaluate(intent)
        if (!verdict.allowed) return verdict.reasons.joinToString(" ")
        if (OrderLedger.all().any { it.mode == TradingModeStore.LIVE && it.active && it.symbol == intent.symbol }) {
            return "${intent.symbol} already has a Live order or position open"
        }
        DayTradingBotPersona.values().firstOrNull { it.botId == agent }
            ?.let { dayBotDailyLossBlock(it, TradingModeStore.LIVE, intent.capitalUsd, intent.leverage, intent.slPercent) }
            ?.let { return it }
        val liveOpen = OrderLedger.all().filter { it.mode == TradingModeStore.LIVE && it.active }.map { it.symbol to it.side }
        CurrencyExposure.refusal(liveOpen, intent.symbol, intent.side, TradingSettings.maxPerCurrency)?.let { return it }
        return correlationRefusal(TradingModeStore.LIVE, intent.symbol, intent.side, intent.capitalUsd * intent.leverage)
    }

    private fun correlationRefusal(mode: String, symbol: String, side: String, notional: Double): String? {
        if (PureStrategy.isActive(PureStrategyStore.enabled, mode)) return null
        val open = if (mode == TradingModeStore.LIVE) {
            OrderLedger.all().filter { it.mode == TradingModeStore.LIVE && it.active }.map { Exposure(it.symbol, it.side, it.notionalUsd) }
        } else {
            openPositions.map { Exposure(it.position.symbol, it.position.side, it.notionalUsd) }
        }
        return CorrelationGuard.refusal(open, Exposure(symbol, side, notional), returns, TradingSettings.risk.maxTotalExposureUsd / 2.0)
    }

    // ---- Day versions of the scalping bots (Live) -------------------------------------------------------------------

    private var dayStyleScanAt = 0L

    /** Every order here is a Live order, sent through the same department route and Live risk checks as the other bots. */
    private suspend fun scanDayStyle(cfg: AutoConfig) {
        val enabled = DayStyleStore.enabled
        val now = System.currentTimeMillis()
        if (enabled.isEmpty() || now - dayStyleScanAt < TradingDept.DAY.scanEveryMs) return
        dayStyleScanAt = now
        val mode = TradingModeStore.LIVE
        for (symbol in TradingDept.DAY.pairs.filter { !GbpUsdStrategyLock.disabledFor(it) }) {
            val checks = try {
                val klines = MarketRepository.klines(symbol, ExchangePolicy.LABEL, TradingDept.DAY.interval, TradingDept.DAY.candles)
                if (klines.size < 3 || System.currentTimeMillis() - klines.last().t > 30 * 60_000L) {
                    Audit.broken(symbol, "Day-style market data", "No fresh 15m candles", mode, stage = AuditStage.EVALUATION)
                    continue
                }
                val closed = Series.from(klines).let { it.slice(0, it.size - 1) }
                withContext(Dispatchers.Default) { DayStyle.evaluate(closed, enabled) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Audit.broken(symbol, "Day-style market data", e.message ?: e.javaClass.simpleName, mode, stage = AuditStage.EVALUATION)
                continue
            }
            for (check in checks) {
                val outcome = when {
                    check.signal != null -> AuditOutcome.PASSED
                    check.refused -> AuditOutcome.REJECTED
                    else -> AuditOutcome.NO_OPPORTUNITY
                }
                Audit.note(symbol, "Day style [${check.botId}]", outcome, check.reason, AuditStage.EVALUATION, mode,
                    check.conditions.map { AuditCondition(it.first, it.second) })
                enterDayStyle(cfg, symbol, check.botId, check.signal ?: continue)
            }
        }
    }

    private suspend fun enterDayStyle(cfg: AutoConfig, symbol: String, botId: String, signal: DayStyleSignal) {
        val mode = TradingModeStore.LIVE
        val agent = "Day style [$botId]"
        val key = "$botId:$symbol"
        if (DayStyleStore.usedBar(key) == signal.barT) return
        // Sent as a Day-department order carrying this bot's id, so the router applies the department signal approval.
        val strategyId = DeptTradeCodec.strategyId(TradingDept.DAY, botId, signal.tags)
        val side = if (signal.direction > 0) "LONG" else "SHORT"
        val price = MarketRepository.ticker(symbol, ExchangePolicy.LABEL)?.last
        if (price == null || !price.isFinite() || price <= 0.0) {
            Audit.broken(symbol, agent, "No fresh executable price", mode)
            return
        }
        val capital = cfg.capitalUsd
        val intent = OrderIntent(symbol, ExchangePolicy.LABEL, side, capital, cfg.leverage, signal.tpPercent, signal.slPercent)
        val ownOpen = OrderLedger.all().filter { it.mode == TradingModeStore.LIVE && it.active && DeptTradeCodec.parseStrategyId(it.strategyId)?.first == TradingDept.DAY && it.strategyId?.contains(":$botId:") == true }
        val refusal = when {
            ownOpen.any { it.symbol == symbol } -> "This bot already holds a Live day order on $symbol"
            ownOpen.size >= DayStyle.MAX_OPEN -> "Day-style position limit reached (${ownOpen.size}/${DayStyle.MAX_OPEN}) for this bot"
            else -> liveMirrorRefusal(intent, botId)
        }
        if (refusal != null) {
            Audit.refused(symbol, "$agent position limits", refusal, mode, null)
            return
        }
        if (!isRunning || TradingModeStore.current() != mode) return
        if (!entriesAllowed()) {
            Audit.refused(symbol, "Session clock", "Execution window closed before submission", mode)
            return
        }
        Audit.signal(symbol, agent, "$side on closed 15m bars, score ${signal.score}", mode)
        withContext(NonCancellable) {
            DayStyleStore.markBar(key, signal.barT)
            SessionRuntime.current()?.let { session ->
                DeptApprovals.put(symbol, DeptApproval(strategyId, side, session, System.currentTimeMillis()))
            }
            OrderBallots.put(symbol, EvidenceFamilies.fromTags(agent, signal.tags, true, true))
            val exec = ExecutionRepository.placeOrder(intent, requestedMode = mode, strategyId = strategyId, agent = botId)
            if (!exec.accepted) {
                log("[ORDER REJECTED] $symbol $agent: ${exec.message}")
                liveCooldownUntilMs = System.currentTimeMillis() + LIVE_ENTRY_COOLDOWN_MS
                return@withContext
            }
            persist()
            liveCooldownUntilMs = System.currentTimeMillis() + LIVE_ENTRY_COOLDOWN_MS
            val name = DayStyle.bots.firstOrNull { it.first == botId }?.second ?: botId
            journalEntry(symbol, side, price, "$name day version, Live", null,
                listOf("15m day version", "score ${signal.score}", String.format(Locale.US, "TP %.3f%% SL %.3f%%", signal.tpPercent, signal.slPercent)))
            AgentActivityBus.operation(symbol, "LIVE ORDER ACCEPTED", "$name day version $side; exchange order ${exec.exchangeOrderId ?: "accepted; ID unavailable"}", side, CycleDecision.TRADE)
            log("[LIVE ORDER ACCEPTED] $name day version: $symbol $side • ${exec.exchangeOrderId ?: "accepted; ID unavailable"}. Confirming on the exchange.")
        }
    }

    // ---- FX break-and-retest agents ---------------------------------------------------------------------------------

    private var retestScanAt = 0L

    private class RetestRead(val agent: RetestAgent, val decision: RetestDecision, val contractClose: Double)

    private suspend fun scanRetest(cfg: AutoConfig, mode: String) {
        if (!RetestStore.enabled) return
        val now = System.currentTimeMillis()
        if (now - retestScanAt < RETEST_SCAN_MS) return
        retestScanAt = now
        val cache = HashMap<String, FeedRead>()
        for (agent in RetestAgent.values()) {
            if (!RetestStore.agentOn(agent)) continue
            // Selected pairs only: an agent whose own pair is not selected downloads and analyses nothing.
            if (!SelectedPairs.allowsRetestAgent(agent)) {
                RetestStore.status[agent] = "NOT ANALYSED: ${agent.symbol} is not in your selected pairs"
                continue
            }
            // GBP/USD trades only the GBPUSD Multi-Timeframe Strategy; this break-and-retest agent is disabled for it.
            if (GbpUsdStrategyLock.disabledFor(agent.symbol) || GbpUsdStrategyLock.disabledFor(agent.contract)) {
                RetestStore.status[agent] = "DISABLED: GBPUSD trades only the ${GbpUsdStrategyLock.STRATEGY_NAME}"
                continue
            }
            // A feed that failed moments ago is not asked again until its cooldown ends: no request, no repeated error.
            val agentKey = "fxbr:${agent.id}"
            val waitMs = FeedBreaker.waitMs(agentKey, now)
            if (waitMs > 0L) {
                RetestStore.status[agent] = "DATA UNAVAILABLE: ${FeedBreaker.reason(agentKey)}. Retrying in ${(waitMs + 999) / 1000}s."
                continue
            }
            val read = try {
                readRetest(agent, cache, now)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                RetestStore.status[agent] = "DATA UNAVAILABLE: ${e.message ?: e.javaClass.simpleName}"
                null
            }
            if (read == null) {
                // Missing data is a technical failure, reported once per streak. It is never recorded as "no opportunity".
                val why = RetestStore.status[agent] ?: "DATA UNAVAILABLE"
                FeedBreaker.failure(agentKey, why.removePrefix("DATA UNAVAILABLE: ").take(160), now)
                val (report, repeats) = FeedBreaker.shouldReport(agentKey, now)
                if (report) {
                    Audit.broken(agent.contract, "FX retest agent ${agent.id}", if (repeats > 0) "$why ($repeats identical failures suppressed)" else why, mode, stage = AuditStage.EVALUATION)
                    AgentActivityBus.operation(agent.symbol, "RETEST DATA UNAVAILABLE", why)
                }
                continue
            }
            FeedBreaker.success(agentKey)
            Audit.note(agent.contract, "FX retest agent ${agent.id}", when {
                read.decision.signal != null -> AuditOutcome.PASSED
                read.decision.note.contains("insufficient_history") -> AuditOutcome.TECHNICAL_FAILURE
                read.decision.note.contains(Regex("too_deep|no_longer_aligned|expired|invalid")) -> AuditOutcome.REJECTED
                else -> AuditOutcome.NO_OPPORTUNITY
            }, "${read.decision.phase}: ${read.decision.note.replace('_', ' ')}", AuditStage.EVALUATION, mode)
            val note = "${read.decision.phase}: ${read.decision.note.replace('_', ' ')}"
            if (RetestStore.status[agent] != note) {
                RetestStore.status[agent] = note
                AgentActivityBus.operation(agent.symbol, "RETEST ${read.decision.phase}", "${agent.id}: ${read.decision.note}")
            }
            val signal = read.decision.signal ?: continue
            if (usedSignals["FXBR:${agent.id}"] == signal.barT) continue
            val signalOnly = when {
                !agent.ordersContract -> "synthetic crosses report signals only"
                mode == TradingModeStore.LIVE && !RetestPolicy.LIVE_ORDERS -> RetestPolicy.LIVE_REFUSAL
                !TradingUniverse.allows(agent.contract) -> TradingUniverse.rejection(agent.contract)
                else -> null
            }
            if (signalOnly != null) {
                usedSignals["FXBR:${agent.id}"] = signal.barT
                persist()
                log("[RETEST SIGNAL] ${agent.symbol} ${signal.side}: confirmed, not ordered. $signalOnly")
                Audit.refused(agent.contract, "Retest order switch", "${agent.symbol} ${signal.side} confirmed: $signalOnly", mode, null)
                continue
            }
            if (!isRunning || TradingModeStore.current() != mode || !entriesAllowed()) return
            if (mode == TradingModeStore.LIVE && System.currentTimeMillis() < liveCooldownUntilMs) return
            enterRetest(cfg, mode, read, signal)
        }
    }

    /** A validated feed, or the reason it cannot be used. Never an empty success. */
    private class FeedRead(val series: Series?, val reason: String?)

    /**
     * Closed Bitget candles for the agent contract, validated before any agent may use them. A failing feed is cached for the
     * scan and backs off between scans, so it is not requested again on every pass.
     */
    private suspend fun closedRetest(symbol: String, interval: String, barMs: Long, minBars: Int, limit: Int, maxStaleBars: Int, cache: HashMap<String, FeedRead>, now: Long): FeedRead {
        val key = "$symbol:$interval"
        cache[key]?.let { return it }
        val breakerKey = "bitget:$key"
        val read = if (FeedBreaker.waitMs(breakerKey, now) > 0L) {
            FeedRead(null, "$key ${FeedBreaker.reason(breakerKey) ?: "cooling_down"}")
        } else {
            val closed = FeedValidator.closed(MarketRepository.klines(symbol, ExchangePolicy.LABEL, interval, limit), barMs, now)
            val verdict = FeedValidator.validate(closed, barMs, minBars, now, maxStaleBars)
            if (verdict.ok) { FeedBreaker.success(breakerKey); FeedRead(Series.from(closed), null) }
            else { FeedBreaker.failure(breakerKey, verdict.reason, now); FeedRead(null, "$key ${verdict.reason}") }
        }
        cache[key] = read
        return read
    }

    private suspend fun fxRead(pair: String, interval: String, now: Long): Pair<List<Kline>?, String?> =
        when (val feed = FxRepository.klines(pair, interval, now)) {
            is FxFeed.Ok -> feed.klines to null
            is FxFeed.Unavailable -> null to "$pair $interval ${feed.reason}"
        }

    private suspend fun readRetest(agent: RetestAgent, cache: HashMap<String, FeedRead>, now: Long): RetestRead? {
        // Bitget is asked only for the agent contract. Every feed is validated before the agent may decide.
        // The history and freshness the strategy was backtested on (RetestDataRequirements), not a thinner feed.
        val m15 = closedRetest(agent.contract, "15m", 15 * 60_000L, RetestDataRequirements.MIN_BARS_15M, RetestDataRequirements.FETCH_BARS_15M, RetestDataRequirements.MAX_STALE_BARS_15M, cache, now)
        val h1 = closedRetest(agent.contract, "1h", 60 * 60_000L, RetestDataRequirements.MIN_BARS_1H, RetestDataRequirements.FETCH_BARS_1H, 3, cache, now)
        if (m15.series == null || h1.series == null) {
            RetestStore.status[agent] = "DATA UNAVAILABLE: ${m15.reason ?: h1.reason}"
            return null
        }
        var signal15: Series = m15.series
        var signal1h: Series = h1.series
        val pair = agent.fxPair
        if (pair != null) {
            val (fx15, why15) = fxRead(pair, "15m", now)
            val (fx1h, why1h) = fxRead(pair, "1h", now)
            if (fx15 == null || fx1h == null) {
                RetestStore.status[agent] = "DATA UNAVAILABLE: ${why15 ?: why1h} (no approved provider answered)"
                return null
            }
            signal15 = FxBreakoutRetest.cross(m15.series, Series.from(fx15), agent.op)
            signal1h = FxBreakoutRetest.cross(h1.series, Series.from(fx1h), agent.op)
            // The newest contract bar must have a matching rate bar.
            if (signal15.size == 0 || signal15.t[signal15.size - 1] != m15.series.t[m15.series.size - 1]) {
                RetestStore.status[agent] = "DATA UNAVAILABLE: $pair bars are not aligned with ${agent.contract}"
                return null
            }
        }
        returns[agent.contract] = CorrelationGuard.returns(m15.series.c.copyOfRange(maxOf(0, m15.series.size - 120), m15.series.size))
        val decision = withContext(Dispatchers.Default) { FxBreakoutRetest.evaluate(signal15, signal1h) }
        return RetestRead(agent, decision, m15.series.c[m15.series.size - 1])
    }

    private suspend fun enterRetest(cfg: AutoConfig, mode: String, read: RetestRead, signal: RetestSignal) {
        val agent = read.agent
        val symbol = agent.contract
        val live = mode == TradingModeStore.LIVE
        val key = "FXBR:${agent.id}"
        val side = signal.side
        val dir = signal.direction
        Audit.signal(symbol, "FX retest agent ${agent.id}", "$side break-and-retest confirmed", mode)
        fun block(why: String) {
            if (AuditClassifier.outcome(why) == AuditOutcome.TECHNICAL_FAILURE) Audit.broken(symbol, "Retest entry checks", why, mode, DecisionAudit.flowFor(symbol))
            else Audit.refused(symbol, "Retest entry checks (${agent.id})", why, mode)
            AgentActivityBus.operation(agent.symbol, "RETEST BLOCKED", why, side, CycleDecision.BLOCKED)
            log("[RISK BLOCKED] ${agent.symbol} FX retest agent: $why")
        }
        /** Drops the setup for good, so the same candle is not retried every scan. */
        fun skip(why: String) {
            usedSignals[key] = signal.barT
            persist()
            block(why)
        }
        val ticker = MarketRepository.ticker(symbol, ExchangePolicy.LABEL)
        val price = ticker?.last
        if (price == null || !price.isFinite() || price <= 0.0) return block("no fresh executable price")
        // The user may have stopped the bot or switched account while the price was loading.
        if (!isRunning || TradingModeStore.current() != mode || !RetestStore.enabled || !RetestStore.agentOn(agent)) return
        // Exits keep the structural distances, anchored to the contract's close on the signal candle.
        val stop = read.contractClose * (1.0 - dir * signal.slPercent / 100.0)
        val target = read.contractClose * (1.0 + dir * signal.tpPercent / 100.0)
        val atrPct = signal.atr / signal.entry
        val maxDrift = if (EntryPolicy.open) OPEN_RETEST_MAX_DRIFT_ATR else RETEST_MAX_DRIFT_ATR
        if (abs(price - read.contractClose) / read.contractClose > atrPct * maxDrift) {
            return skip("price moved more than $maxDrift ATR from the confirmation close")
        }
        val sl = (price - stop) * dir / price * 100.0
        val tp = (target - price) * dir / price * 100.0
        if (!(sl > 0.0) || tp < sl) return skip("remaining reward is smaller than the risk")
        FundingFilter.refusal(side, ticker.fundingRate)?.let { if (!EntryPolicy.bypass("Funding filter")) return block(it) }
        val busy = if (live) OrderLedger.all().any { it.mode == TradingModeStore.LIVE && it.active && it.symbol == symbol }
        else openPositions.any { it.position.symbol == symbol }
        // Not marked as used: a later scan of the same candle may find the contract free.
        if (busy) return block("$symbol already has an open position")

        val capital = VolatilitySizing.capital(cfg.capitalUsd, sl, 1.0)
        // FX retest agents pass the same closed-15m institutional/session gate as the main agent cycle.
        val activeSession = SessionRuntime.current()
        val retestMarket = AppGraph.hub.marketContext(symbol, ExchangePolicy.LABEL)
        val m15 = MarketRepository.klines(symbol, ExchangePolicy.LABEL, "15m", 120)
        val closedM15 = m15.filter { it.t + 15 * 60_000L <= System.currentTimeMillis() }
        val m15Candles = closedM15.map { MarketCandle(it.t, it.o, it.h, it.l, it.c, it.v) }
        val retestBook = MarketRepository.orderBook(symbol, ExchangePolicy.LABEL, 20)
        val bookFlow = OrderBookStrategy.evaluate(retestBook, price)
        val nowMs = System.currentTimeMillis()
        OrderFlowHub.track(symbol, nowMs)
        OrderFlowHub.onPolledTrades(symbol, MarketRepository.recentTrades(symbol, ExchangePolicy.LABEL), nowMs, retestBook)
        val tapeReading = OrderFlowHub.tapeReading(symbol, nowMs)
        val structural = SessionRuntime.analyze(m15Candles, closedM15.size >= 25 && retestBook != null && price > 0.0 &&
            SessionRuntime.candlesCurrent(m15Candles, 15 * 60_000L))
        val institutional15m = InstitutionalCandleIntelligence.analyze(m15Candles)
        val gap = institutional15m.bullishFvg ?: institutional15m.bearishFvg
        val cvdConfirmed = tapeReading?.cvdConfirms(dir) ?: false
        val tapeConfirmed = tapeReading?.aggressionConfirms(dir) ?: false
        val notional = capital * cfg.leverage
        val slippageEstimate = bookFlow.spreadBps?.let { spread -> if (bookFlow.depthUsd > 0.0) spread + (notional / bookFlow.depthUsd) * 10.0 else null }
        val retestEvidence = structural.copy(
            cvdConfirmed = cvdConfirmed,
            tapeAggressionConfirmed = tapeConfirmed,
            flowLong = tapeReading?.let { it.cvdConfirms(1) && it.aggressionConfirms(1) } ?: false,
            flowShort = tapeReading?.let { it.cvdConfirms(-1) && it.aggressionConfirms(-1) } ?: false,
            spreadBps = bookFlow.spreadBps,
            expectedSlippageBps = slippageEstimate,
            marketIntelligenceAvailable = retestMarket.oracleMarketStatus == "ok",
            bosConfirmed = institutional15m.bullishBreakOfStructure || institutional15m.bearishBreakOfStructure,
            fvgLower = gap?.lower,
            fvgUpper = gap?.upper
        )
        val sessionGate = SessionRuntime.evaluate(activeSession, retestEvidence, "trend", live, retestMarket.economicEventBlocked, side)
        if (live && !sessionGate.allowed) return skip("session policy: " + sessionGate.reasons.joinToString("; "))
        if (live) {
            val strategyVersion = java.security.MessageDigest.getInstance("SHA-256")
                .digest("FxBreakoutRetest-v1|${agent.id}|${RetestParams()}".toByteArray(Charsets.UTF_8))
                .joinToString("") { "%02x".format(it) }
            val approvedSession = sessionGate.session ?: return skip("Retest session unavailable")
            RetestSessionApprovals.put(symbol, RetestSessionApproval(approvedSession, sessionGate, strategyVersion, nowMs))
        }
        // A 15m close back inside the broken zone ends the setup (expressed in the ordered contract's prices).
        val edge = if (dir > 0) signal.zone.high else signal.zone.low
        val invalidation = read.contractClose * (1.0 - dir * abs(signal.entry - edge) / signal.entry)
        val intent = OrderIntent(symbol, ExchangePolicy.LABEL, side, capital, cfg.leverage, tp, sl, invalidation)
        var reasons = if (live) AppGraph.riskGuardFor(mode).evaluate(intent).reasons else emptyList()
        if (reasons.isEmpty() && !live && mode != TradingModeStore.DEMO) {
            PositionRules.exposureRefusal(openPositions, symbol, capital, cfg.leverage, TradingModeStore.demoBalanceUsd(), TradingSettings.risk)
                ?.let { reasons = listOf(it) }
        }
        if (reasons.isEmpty() && live) correlationRefusal(mode, symbol, side, capital * cfg.leverage)?.let { reasons = listOf(it) }
        if (reasons.isNotEmpty()) return skip(reasons.joinToString(" "))

        val details = listOf("agent: ${agent.id}", "signal market: ${agent.symbol}, ordered contract: $symbol",
            "zone ${String.format(Locale.US, "%.4f", signal.zone.low)} - ${String.format(Locale.US, "%.4f", signal.zone.high)}",
            "15m close outside the zone, retest, rejection; 1h EMA trend aligned",
            "TP ${String.format(Locale.US, "%.3f", tp)}% SL ${String.format(Locale.US, "%.3f", sl)}%")
        val strategyId = "FXBR:${agent.symbol}"
        // The analysis above made several network calls; an account switched meanwhile belongs to the next pass, not this order.
        if (!isRunning || TradingModeStore.current() != mode) return
        // An order and its bookkeeping must not be torn apart by a stop request.
        withContext(NonCancellable) {
            usedSignals[key] = signal.barT
            persist()
            val sharedRetestOrderId = "fxbr-${symbol}-${signal.barT}-${if (dir > 0) "BUY" else "SELL"}"
            OrderBallots.put(symbol, EvidenceFamilies.fromTags("FX retest agent ${agent.id}", listOf("htf_bias_1h_trend", "close_outside_breakout", "shallow_retest"), true, true))
            val exec = ExecutionRepository.placeOrder(intent, clientOrderId = sharedRetestOrderId, requestedMode = mode, strategyId = strategyId, agent = agent.id)
            if (live) liveCooldownUntilMs = System.currentTimeMillis() + LIVE_ENTRY_COOLDOWN_MS
            if (!exec.accepted) {
                AgentActivityBus.operation(agent.symbol, "ORDER REJECTED", exec.message, side, CycleDecision.BLOCKED)
                log("[ORDER REJECTED] ${agent.symbol} FX retest agent: ${exec.message}")
            } else if (!live) {
                val candidate = TradableCandidate(symbol, ExchangePolicy.LABEL, "Perp", price, true, true,
                    if (dir > 0) TradeSignalType.BUY else TradeSignalType.SELL, 80, "FX retest")
                val opened = openDemo(cfg, candidate, side, capital, tp, sl)
                add(ManagedPosition(opened, tp, sl, strategyId, cfg.leverage, openedAtMs = System.currentTimeMillis(), invalidationPrice = invalidation), null)
                journalEntry(symbol, side, price, "${agent.symbol} FX retest agent, Demo", null, details, opened.id)
                AgentActivityBus.operation(agent.symbol, "RETEST POSITION", "Demo $side on $symbol", side, CycleDecision.TRADE)
                log("[DEMO OPEN] ${agent.symbol} FX retest agent: $symbol $side @ $price")
            } else {
                journalEntry(symbol, side, price, "${agent.symbol} FX retest agent, Live", null, details)
                AgentActivityBus.operation(agent.symbol, "LIVE ORDER ACCEPTED", "$side on $symbol. ${EntryStopPolicy.entryProtection}", side, CycleDecision.TRADE)
                log("[LIVE ORDER ACCEPTED] ${agent.symbol} FX retest agent: $symbol $side • ${exec.exchangeOrderId ?: "accepted; ID unavailable"}. ${EntryStopPolicy.entryProtection} Confirming on the exchange.")
            }
        }
    }

    private var validationTriedMs = 0L

    private class Evaluated(
        val symbol: String,
        val decision: DeptDecision,
        val regime: com.scalper.bot.desk.MarketRegime? = null,
        val ictFib: IctFibEvidence? = null
    )

    private suspend fun scanDepartments(cfg: AutoConfig, mode: String, departments: DepartmentConfig) {
        // Resolve the actual venue catalogue before scanning department symbols. This is especially important for
        // the curated Solana ecosystem list: delisted or unsupported contracts must never become synthetic candidates.
        InstrumentRepository.sync(force = false)
        val listedBitgetUsdt = InstrumentRepository.all.value.asSequence()
            .filter { it.exchange.equals("bitget", ignoreCase = true) && it.quote.equals("USDT", ignoreCase = true) }
            .map { it.symbol }
            .toSet()
        for (dept in TradingDept.values()) {
            if (!departments.enabled(dept)) continue
            // Day squad has its own Live switch; the existing Scalping Live switch remains independent.
            if (mode == TradingModeStore.LIVE && dept == TradingDept.SCALPING && !departments.liveDepartmentStrategies) continue
            if (mode == TradingModeStore.LIVE && dept == TradingDept.DAY && !departments.liveDaySquadEnabled) continue
            val now = System.currentTimeMillis()
            if (now - (deptScanAt[dept] ?: 0L) < dept.scanEveryMs) continue
            deptScanAt[dept] = now
            val live = mode == TradingModeStore.LIVE
            val busy = if (live) OrderLedger.all().filter { it.mode == TradingModeStore.LIVE && it.active }.map { it.symbol }.toSet() else emptySet()
            // GBP/USD is excluded from both departments: it trades only the GBPUSD Multi-Timeframe Strategy (see scanForexCfd).
            val deptPairs = dept.pairs.filter { !GbpUsdStrategyLock.disabledFor(it) }
            val targets = deptPairs.filter { symbol ->
                symbol in listedBitgetUsdt &&
                // Owner decision: council rulings and the promotion gate no longer exclude pairs from Live scans.
                (deptCooldown["${dept.name}:$symbol"] ?: 0L) <= now &&
                    if (live) symbol !in busy else PositionRules.refusal(openPositions, symbol, dept, departments) == null
            }
            for (symbol in deptPairs.filter { it !in targets }) {
                when {
                    symbol !in listedBitgetUsdt -> Audit.broken(symbol, "Bitget catalogue", "${dept.label}: contract is not in the loaded Bitget list", mode, stage = AuditStage.EVALUATION)
                    (deptCooldown["${dept.name}:$symbol"] ?: 0L) > now -> Audit.refused(symbol, "Cooldown", "${dept.label}: waiting after the last trade or refusal", mode, null)
                    else -> Audit.refused(symbol, "Position rules", "${dept.label}: the pair already has a position or the position limit is reached", mode, null)
                }
            }
            // Fresh history tests every day, so promotion never rests on an old result.
            if (live && now - ValidationRegistry.newestMs() > 20L * 3_600_000L && now - validationTriedMs > 3_600_000L) {
                validationTriedMs = now
                DeptRecords.runBacktests()
            }
            if (targets.isEmpty()) continue
            val paused = if (EntryPolicy.open) emptySet() else TagScorecard.paused(DeptRecords.trades, dept, now)
            val results = coroutineScope { targets.map { async { evaluate(dept, it, paused) } }.awaitAll() }
            results.forEach { auditDepartment(dept, it, mode) }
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
            AgentActivityBus.operation(stage = "DEPT SCAN", detail = "${dept.label}: ${targets.size} pair(s) checked, ${signals.size} signal(s). " +
                results.filter { it.decision.signal == null }.joinToString("; ") { "${it.symbol.removeSuffix("USDT")}: ${it.decision.note}" })
            for (r in signals) {
                val signal = r.decision.signal!!
                if (usedSignals["${dept.name}:${r.symbol}"] == signal.barT) continue
                if (!isRunning || TradingModeStore.current() != mode || !entriesAllowed()) return
                if (live && System.currentTimeMillis() < liveCooldownUntilMs) break
                val regimeRefusal = if (live) ValidationRegistry.regimeRefusal(dept, r.symbol, r.regime) else null
                val regimeBypassed = regimeRefusal != null && EntryPolicy.bypass("Regime gate")
                if (regimeRefusal != null && mustBlockLiveRegime(live, regimeBypassed)) {
                    Audit.refused(r.symbol, "Regime gate", "${dept.label}: $regimeRefusal", mode, null)
                    continue
                }
                enterDepartment(cfg, mode, r.symbol, signal, r.ictFib)
            }
        }
    }

    /** Runs the separately selected Bitget CFD Forex universes without mixing CFD symbols into USDT-perpetual scans. */
    private suspend fun scanForexCfd(cfg: AutoConfig, mode: String, departments: DepartmentConfig) {
        val selected = ForexPairStore.selection
        val now = System.currentTimeMillis()
        if (departments.enabled(TradingDept.SCALPING) &&
            (mode != TradingModeStore.LIVE || departments.liveDepartmentStrategies)) {
            // Every selected pair gets a turn: the least recently scanned go first when more are selected than the scan cap.
            for (symbol in selected.scalping.filter { !GbpUsdStrategyLock.disabledFor(it) }.sortedBy { forexCfdScanAt["SCALP:$it"] ?: 0L }.take(departments.maxFor(TradingDept.SCALPING))) {
                val key = "SCALP:$symbol"
                if (now - (forexCfdScanAt[key] ?: 0L) < 60_000L) continue
                forexCfdScanAt[key] = now
                val report = AgentCycleRunner.runForexScalp(symbol, cfg.capitalUsd, cfg.leverage)
                if (report != null) {
                    ForexScanStatus.record(symbol, "Scalp ${report.executionStatus}: ${report.executionMessage}")
                    AgentActivityBus.operation(symbol, "FOREX SCALP ${report.executionStatus}",
                        report.executionMessage, report.decision.signal?.side)
                    if (report.executionStatus !in setOf("NO_SIGNAL", "WAITING", "DATA_UNAVAILABLE")) {
                        log("[FOREX SCALP] $symbol: ${report.executionStatus} — ${report.executionMessage}")
                    }
                }
            }
        }
        if (departments.enabled(TradingDept.DAY) &&
            (mode != TradingModeStore.LIVE || departments.liveDaySquadEnabled)) {
            // GBPUSD (CFD) and GBPUSDT / GBPUSDUSDT (perpetual) always get a turn and run only the GBPUSD Multi-Timeframe Strategy.
            // The perpetual is read from the Day pair selection, so selecting GBPUSDT there is what enables it.
            val gbpUsd = (selected.day + TradingUniverse.selection.day).filter { GbpUsdStrategyLock.isGbpUsd(it) }
                .map { GbpUsdStrategyLock.canonicalSymbol(it) }.distinct()
            val others = selected.day.filter { !GbpUsdStrategyLock.isGbpUsd(it) }
                .sortedBy { forexCfdScanAt["DAY:$it"] ?: 0L }.take(departments.maxFor(TradingDept.DAY))
            for (symbol in gbpUsd + others) {
                val key = "DAY:$symbol"
                if (now - (forexCfdScanAt[key] ?: 0L) < 5 * 60_000L) continue
                forexCfdScanAt[key] = now
                val report = AgentCycleRunner.runForex(symbol, cfg.capitalUsd, cfg.leverage)
                if (report != null) {
                    ForexScanStatus.record(symbol, "Day ${report.executionStatus}: ${report.executionMessage}")
                    AgentActivityBus.operation(symbol, "FOREX DAY ${report.executionStatus}",
                        report.executionMessage, report.decision.signal?.side)
                    if (report.executionStatus !in setOf("NO_SIGNAL", "WAITING", "DATA_UNAVAILABLE")) {
                        log("[FOREX DAY] $symbol: ${report.executionStatus} — ${report.executionMessage}")
                    }
                }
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
            d.personaVotes.map { AuditCondition("Advisory ${it.strategyId}", null, "${it.direction} ${it.score}/100: ${it.explanation}") })
    }

    /** Reads one pair for one department. Signals use closed candles only. */
    private suspend fun evaluate(dept: TradingDept, symbol: String, paused: Set<String>): Evaluated = try {
        if (dept == TradingDept.DAY && ForexMarketUniverse.isBitgetForexPerpetual(symbol)) {
            evaluateForexPerpetual(symbol, paused)
        } else {
        val klines = MarketRepository.klines(symbol, ExchangePolicy.LABEL, dept.interval, dept.candles)
        if (klines.size < 3) {
            if (unavailableLogged.add(symbol)) log("[DEPT DATA] $symbol: Bitget returned no ${dept.interval} candles; it is skipped until data arrives.")
            Evaluated(symbol, DeptDecision(null, "no candles"))
        } else {
            unavailableLogged.remove(symbol)
            val closed = Series.from(klines).let { it.slice(0, it.size - 1) }
            val regime = com.scalper.bot.desk.RegimeDetector.detect(closed).regime
            returns[symbol] = CorrelationGuard.returns(closed.c.copyOfRange(maxOf(0, closed.size - 120), closed.size))
            val barMs = if (dept == TradingDept.SCALPING) 60_000L else 15 * 60_000L
            if (System.currentTimeMillis() - klines.last().t > 2 * barMs) {
                Evaluated(symbol, DeptDecision(null, "candles are stale"))
            } else {
                val decision = if (dept == TradingDept.SCALPING) {
                    val book = BitgetStream.book(symbol) ?: MarketRepository.orderBook(symbol, ExchangePolicy.LABEL, 20)
                    val reading = book?.let { depth.getOrPut(symbol) { DepthTracker() }.update(it) }
                    val now = System.currentTimeMillis()
                    OrderFlowHub.track(symbol, now)
                    // The live stream pushes every print into the hub; poll only when it is not delivering.
                    if (BitgetStream.trades(symbol, now).isEmpty()) OrderFlowHub.onPolledTrades(symbol, MarketRepository.recentTrades(symbol, ExchangePolicy.LABEL), now, book)
                    val flow = OrderFlowHub.tapeReading(symbol, now)
                    val measured = OrderFlowHub.snapshot(symbol, now)
                    val bars = OrderFlowHub.barFlow(symbol, closed.t, 60_000L)
                    withContext(Dispatchers.Default) { ScalpingStrategy.evaluate(closed, reading, flow, paused, bars, measured) }
                } else {
                    withContext(Dispatchers.Default) { DayTradingSquad.evaluate(closed, paused) }
                }
                // Asset-agnostic ICT/Fibonacci evidence enriches every selected pair in both departments.
                // It is advisory and does not veto an otherwise valid strategy signal.
                val ictFib = decision.signal?.let { signal ->
                    withContext(Dispatchers.Default) { IctFibonacciConfluence.evaluate(closed, signal.direction) }
                }
                Evaluated(symbol, decision, regime, ictFib)
            }
        }
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Evaluated(symbol, DeptDecision(null, "data error: ${e.message ?: e.javaClass.simpleName}"))
    }

    /**
     * Day squad read of a Bitget USDT forex perpetual (GBPUSDUSDT, EURUSDUSDT, ...): the H4 / H1 / M5 break-and-retest council
     * on closed candles only. The forming candle is dropped, then the usual entry, risk and governance path takes over.
     */
    private suspend fun evaluateForexPerpetual(symbol: String, paused: Set<String>): Evaluated {
        val h1 = MarketRepository.forexKlines(symbol, "1h", 420)
        val m5 = MarketRepository.forexKlines(symbol, "5m", 300)
        if (h1.size < 4 || m5.size < 4) {
            if (unavailableLogged.add(symbol)) log("[DEPT DATA] $symbol: Bitget returned no H1/M5 candles; it is skipped until data arrives.")
            ForexScanStatus.record(symbol, "DATA UNAVAILABLE: no H1/M5 candles from Bitget yet")
            return Evaluated(symbol, DeptDecision(null, "no candles"))
        }
        unavailableLogged.remove(symbol)
        if (System.currentTimeMillis() - h1.last().t > 3 * 60 * 60_000L || System.currentTimeMillis() - m5.last().t > 12 * 60_000L) {
            ForexScanStatus.record(symbol, "DATA UNAVAILABLE: candles are stale; no entry until they refresh")
            return Evaluated(symbol, DeptDecision(null, "candles are stale"))
        }
        val closedH1 = Series.from(h1).let { it.slice(0, it.size - 1) }
        val closedM5 = Series.from(m5).let { it.slice(0, it.size - 1) }
        returns[symbol] = CorrelationGuard.returns(closedH1.c.copyOfRange(maxOf(0, closedH1.size - 120), closedH1.size))
        val decision = withContext(Dispatchers.Default) { DayTradingSquad.evaluateForex(symbol, closedH1, closedM5, paused) }
        val ictFib = decision.signal?.let { signal ->
            withContext(Dispatchers.Default) { IctFibonacciConfluence.evaluate(closedM5, signal.direction) }
        }
        ForexScanStatus.record(symbol, decision.note)
        return Evaluated(symbol, decision, ictFib = ictFib)
    }

    private suspend fun enterDepartment(
        cfg: AutoConfig, mode: String, symbol: String, signal: DeptSignal, ictFib: IctFibEvidence? = null
    ) {
        val dept = signal.dept
        val key = "${dept.name}:$symbol"
        val live = mode == TradingModeStore.LIVE
        val dayBot = if (dept == TradingDept.DAY) DayTradingBotPersona.values().firstOrNull { it.botId == signal.botId } else null
        Audit.signal(symbol, "${signal.botName} [${signal.botId}]", "${dept.label} ${signal.side} score ${signal.score}/100: ${signal.reasons.joinToString("; ")}", mode,
            signal.tags.map { AuditCondition(it, true) } + listOfNotNull(ictFib?.let {
                AuditCondition("ICT/Fibonacci confluence", true,
                    "score=${it.score}/100 (${it.scoreBand}); ${it.note}; OTE=${it.oteLow ?: "n/a"}..${it.oteHigh ?: "n/a"}")
            }))
        if (ForexMarketUniverse.isBitgetForexPerpetual(symbol)) {
            val nowMs = System.currentTimeMillis()
            val blocked = if (ForexEntryFilters.marketClosed(nowMs)) "FX market is closed (Friday 22:00 to Sunday 22:00 UTC)"
                else DeptRecords.currencyBlackout(ForexEntryFilters.currencies(symbol), nowMs)?.let { "Oracle: $it" }
            if (blocked != null) {
                deptCooldown[key] = nowMs + LIVE_RISK_BLOCK_COOLDOWN_MS
                ForexScanStatus.record(symbol, "${signal.side} held: $blocked")
                log("[DEPT BLOCK] $symbol ${dept.label}: $blocked.")
                Audit.refused(symbol, "Forex session and news filter", blocked, mode)
                return
            }
            ForexScanStatus.record(symbol, "${signal.side} signal from ${signal.botName}; sending to risk checks")
        }
        if (dept == TradingDept.DAY) {
            AgentActivityBus.operation(symbol, "DAY BOT SIGNAL", "${signal.botName} [${signal.botId}] selected on closed 15m bars; score ${signal.score}/100; tags=${signal.tags.joinToString(",")}; TP ${signal.tpPercent}% / SL ${signal.slPercent}%.", signal.side, CycleDecision.TRADE)
            if (dayBot != null) {
                val strategyId = "DEPT:DAY:${dayBot.botId}"
                val openForBot = if (live) {
                    OrderLedger.all().count { it.mode == TradingModeStore.LIVE && it.active && it.strategyId?.startsWith(strategyId) == true }
                } else {
                    openPositions.count { it.strategyId?.contains(dayBot.botId) == true }
                }
                if (openForBot >= dayBot.maxConcurrentPositions) {
                    val reason = "${openForBot}/${dayBot.maxConcurrentPositions} concurrent position limit reached."
                    AgentActivityBus.operation(symbol, "BOT RISK BLOCK", "${dayBot.displayName}: $reason", signal.side, CycleDecision.BLOCKED)
                    log("[BOT RISK BLOCK] ${dayBot.displayName}: $reason")
                    Audit.refused(symbol, "${dayBot.displayName} position limit", reason, mode)
                    return
                }
            }
        }
        val ticker = MarketRepository.ticker(symbol, ExchangePolicy.LABEL)
        val price = ticker?.last
        if (price == null || !price.isFinite() || price <= 0.0) {
            log("[DEPT BLOCK] $symbol: no fresh executable price; no order was sent.")
            Audit.broken(symbol, "Market data", "No fresh executable price", mode, DecisionAudit.flowFor(symbol))
            return
        }
        // The user may have stopped the bot, switched account or changed settings while the price was loading.
        val departments = DepartmentStore.config
        if (!isRunning || TradingModeStore.current() != mode || !usesDepartmentStrategies(departments, mode) || !departments.enabled(dept)) return
        val side = signal.side
        val seenAt = System.currentTimeMillis()
        val crowded = FundingFilter.refusal(side, BitgetStream.ticker(symbol, seenAt)?.fundingRate ?: ticker.fundingRate)
            ?: MarketPressure.refusal(side, if (dept == TradingDept.SCALPING) OrderFlowHub.tapeReading(symbol, seenAt) else null,
                BitgetStream.liquidations.totals(symbol, seenAt), BitgetStream.openInterest.change(symbol, seenAt))
        if (crowded != null && !EntryPolicy.bypass("Funding and market pressure")) {
            deptCooldown[key] = System.currentTimeMillis() + LIVE_RISK_BLOCK_COOLDOWN_MS
            log("[DEPT BLOCK] $symbol ${dept.label}: $crowded.")
            Audit.refused(symbol, "Funding and market-pressure filter", crowded, mode)
            return
        }
        val ictSummary = ictFib?.let {
            "ICT/Fibonacci ${it.score}/100 (${it.scoreBand}); ${it.note}; OTE ${it.oteLow ?: "n/a"}..${it.oteHigh ?: "n/a"}"
        }
        val why = (signal.reasons + listOfNotNull(ictSummary)).joinToString("; ")
        val details = listOf("department: ${dept.label}", "bot: ${signal.botName} (${signal.botId})", "strategy: ${signal.tags.joinToString(", ")}", "score ${signal.score}/100: $why",
            "TP ${String.format(Locale.US, "%.3f", signal.tpPercent)}% SL ${String.format(Locale.US, "%.3f", signal.slPercent)}%")
        val candidate = TradableCandidate(symbol, ExchangePolicy.LABEL, "Perp", price, true, true,
            if (signal.direction > 0) TradeSignalType.BUY else TradeSignalType.SELL, signal.score, dept.label)

        if (PureStrategy.isActive(PureStrategyStore.enabled, mode)) {
            fundDemoEntry(cfg.capitalUsd)
            val capital = PureStrategy.capital(cfg.capitalUsd, TradingModeStore.demoBalanceUsd() - openPositions.sumOf { it.position.allocatedCapitalUsd })
            if (capital == null) {
                if (openPositions.isEmpty()) halt("[PURE TEST OVER] Demo equity is below 1 USDT: the strategies lost the account. Refill the Demo wallet (Assets tab) and start again.")
                return
            }
            val pureDailyBlock = dayBot?.let { dayBotDailyLossBlock(it, mode, capital, cfg.leverage, signal.slPercent) }
            if (pureDailyBlock != null) {
                AgentActivityBus.operation(symbol, "BOT DAILY LOSS BLOCK", "${dayBot?.displayName}: $pureDailyBlock", side, CycleDecision.BLOCKED)
                log("[BOT DAILY LOSS BLOCK] ${dayBot?.displayName}: $pureDailyBlock")
                Audit.refused(symbol, "${dayBot?.displayName} daily loss limit", pureDailyBlock, mode)
                return
            }
            val id = PureStrategy.ID_PREFIX + "${dept.name.lowercase(Locale.US)}_${signal.botId}_" + signal.tags.joinToString("+")
            val opened = openPure(cfg, candidate, side, capital, id, signal.tpPercent, signal.slPercent, dept, signal.botId) ?: return
            usedSignals[key] = signal.barT
            persist()
            journalEntry(symbol, side, price, "${dept.label} department, Demo", null, details, opened.id)
            return
        }

        // Live never exceeds the configured capital; Demo may use up to twice it for very tight stops.
        val sizedCapital = VolatilitySizing.capital(ProfitFirstScalpingPolicy.positionCapital(cfg.capitalUsd, signal.score), signal.slPercent, if (live) 1.0 else 2.0)
        // The desk may resize within x0.60..x1.15, never above the cap that already applied to this order (Live: configured capital).
        val deskVote = DeskRuntime.advise(symbol, signal.direction > 0)
        val capital = minOf(cfg.capitalUsd * (if (live) 1.0 else 2.0), sizedCapital * deskVote.sizeFactor)
        AgentActivityBus.operation(symbol, "DESK VOTE", "${deskVote.note}; size x${String.format(Locale.US, "%.2f", deskVote.sizeFactor)}.", side)
        val dailyBlock = if (live) dayBot?.let { dayBotDailyLossBlock(it, mode, capital, cfg.leverage, signal.slPercent) } else null
        if (dailyBlock != null) {
            AgentActivityBus.operation(symbol, "BOT DAILY LOSS BLOCK", "${dayBot?.displayName}: $dailyBlock", side, CycleDecision.BLOCKED)
            log("[BOT DAILY LOSS BLOCK] ${dayBot?.displayName}: $dailyBlock")
            Audit.refused(symbol, "${dayBot?.displayName} daily loss limit", dailyBlock, mode)
            return
        }
        val intent = OrderIntent(symbol, ExchangePolicy.LABEL, side, capital, cfg.leverage, signal.tpPercent, signal.slPercent)
        var reasons = if (live) AppGraph.riskGuardFor(mode).evaluate(intent).reasons else emptyList()
        if (reasons.isEmpty() && !live) {
            val refusal = PositionRules.refusal(openPositions, symbol, dept, departments)
                ?: if (mode == TradingModeStore.DEMO) null else PositionRules.exposureRefusal(openPositions, symbol, capital, cfg.leverage, TradingModeStore.demoBalanceUsd(), TradingSettings.risk)
            if (refusal != null) reasons = listOf(refusal)
        }
        if (reasons.isEmpty() && live) correlationRefusal(mode, symbol, side, capital * cfg.leverage)?.let { reasons = listOf(it) }
        if (reasons.isNotEmpty()) {
            deptCooldown[key] = System.currentTimeMillis() + LIVE_RISK_BLOCK_COOLDOWN_MS
            AgentActivityBus.operation(symbol, "RISK VETO", "${dept.label} ${signal.botName}: ${reasons.joinToString(" ")}", side, CycleDecision.BLOCKED)
            log("[RISK BLOCKED] $symbol ${dept.label}: ${reasons.joinToString(" ")}")
            Audit.refused(symbol, "Risk, position and correlation checks", reasons.joinToString(" "), mode)
            return
        }
        // Re-check immediately before the non-cancellable order transaction; a scan that crosses the session close cannot enter.
        if (!entriesAllowed()) {
            log("[SESSION] $symbol: the FX market closed or started rolling over before submission; no order was sent.")
            Audit.refused(symbol, "Session clock", "Execution window closed before submission", mode)
            return
        }
        withContext(NonCancellable) {
            usedSignals[key] = signal.barT
            if (live) SessionRuntime.current()?.let { session ->
                DeptApprovals.put(symbol, DeptApproval(DeptTradeCodec.strategyId(dept, signal.botId, signal.tags), side, session, System.currentTimeMillis()))
            }
            OrderBallots.put(symbol, EvidenceFamilies.fromTags("${signal.botName} [${signal.botId}]", signal.tags, true, true))
            val exec = ExecutionRepository.placeOrder(intent, requestedMode = mode, strategyId = DeptTradeCodec.strategyId(dept, signal.botId, signal.tags), agent = signal.botId)
            if (!exec.accepted) {
                AgentActivityBus.operation(symbol, "ORDER REJECTED", "${dept.label} ${signal.botName}: ${exec.message}", side, CycleDecision.BLOCKED)
                log("[ORDER REJECTED] $symbol ${dept.label}: ${exec.message}")
                deptCooldown[key] = System.currentTimeMillis() + LIVE_RISK_BLOCK_COOLDOWN_MS
                if (live) liveCooldownUntilMs = System.currentTimeMillis() + LIVE_ENTRY_COOLDOWN_MS
                persist()
            } else if (!live) {
                val opened = openDemo(cfg, candidate.copy(price = exec.entryPrice ?: candidate.price), side, capital, signal.tpPercent, signal.slPercent)
                add(ManagedPosition(opened, signal.tpPercent, signal.slPercent, DeptTradeCodec.strategyId(dept, signal.botId, signal.tags), cfg.leverage, dept = dept, openedAtMs = System.currentTimeMillis()), null)
                journalEntry(symbol, side, price, "${dept.label} department, Demo", null, details, opened.id)
                AgentActivityBus.operation(symbol, "DEPT POSITION", "${dept.label} / ${signal.botName} [${signal.botId}] opened $side; score ${signal.score}; $why", side, CycleDecision.TRADE)
                log("[DEMO OPEN] ${dept.label}: $symbol $side with ${String.format(Locale.US, "%.2f", capital)} USDT @ $price")
            } else {
                persist()
                liveCooldownUntilMs = System.currentTimeMillis() + LIVE_ENTRY_COOLDOWN_MS
                journalEntry(symbol, side, price, "${dept.label} department, Live", null, details)
                AgentActivityBus.operation(symbol, "LIVE ORDER ACCEPTED", "${dept.label} / ${signal.botName} [${signal.botId}] $side; exchange order ${exec.exchangeOrderId ?: "accepted; ID unavailable"}; ${EntryStopPolicy.entryProtection}", side, CycleDecision.TRADE)
                log("[LIVE ORDER ACCEPTED] ${dept.label}: $symbol $side • ${exec.exchangeOrderId ?: "accepted; ID unavailable"}. ${EntryStopPolicy.entryProtection} Confirming on the exchange.")
            }
        }
    }


    /** Uses only this bot's realised Demo/Live closes from the current UTC day; one bot cannot consume another's loss budget. */
    private fun dayBotDailyLossBlock(
        bot: DayTradingBotPersona, mode: String, capitalUsd: Double, leverage: Int, stopPercent: Double
    ): String? {
        val now = System.currentTimeMillis()
        val dayStartUtc = now / 86_400_000L * 86_400_000L
        val strategyNeedle = bot.botId
        val realized = AppGraph.hub.fullJournal().asSequence()
            .filter { it.strategyId?.contains(strategyNeedle) == true && it.executionMode.equals(mode, ignoreCase = true) && it.atMs >= dayStartUtc }
            .sumOf { it.pnlUsd }
        val cap = DayBotRiskPolicy.dailyLossCapUsd(capitalUsd, leverage, stopPercent, bot.maxDailyLossR)
        if (DayBotRiskPolicy.blocks(realized, cap)) {
            return "realised PnL today is ${String.format(Locale.US, "%.4f", realized)} USDT; daily limit is -${String.format(Locale.US, "%.4f", cap)} USDT (${bot.maxDailyLossR}R)"
        }
        return null
    }

    /**
     * Demo Pure Strategy Test entry: the shared strategy/indicator library alone decides. No risk gateway, agent
     * gates, session/order-flow vetoes, multi-timeframe gate or target planner. Never reachable in Live.
     */
    private suspend fun scanAndEnterPure(cfg: AutoConfig, scanned: List<TradableCandidate>) {
        fundDemoEntry(cfg.capitalUsd)
        val capital = PureStrategy.capital(cfg.capitalUsd, TradingModeStore.demoBalanceUsd() - openPositions.sumOf { it.position.allocatedCapitalUsd })
        if (capital == null) {
            if (openPositions.isNotEmpty()) return
            halt("[PURE TEST OVER] Demo equity is below 1 USDT: the strategies lost the account. Refill the Demo wallet (Assets tab) and start again.")
            return
        }
        if (enterLearned(cfg, scanned, capital)) return
        val batch = PureStrategy.window(scanned, pureCursor, PURE_BATCH)
        pureCursor += batch.size
        for (candidate in batch) {
            val candles = MarketRepository.klines(candidate.symbol, candidate.broker, "5m", 250)
                .map { MarketCandle(it.t, it.o, it.h, it.l, it.c, it.v) }
            if (candles.size < 55) continue
            val book = MarketRepository.orderBook(candidate.symbol, candidate.broker, 20)
            val intel = AppGraph.hub.marketContext(candidate.symbol, candidate.broker).toContextInputs()
            val result = withContext(Dispatchers.Default) {
                val regime = InstitutionalCandleIntelligence.analyze(candles).regime
                StrategyIndicatorLibrary.evaluate(candles, regime, SessionAmdIntelligence.evaluate(candles), OrderBookStrategy.evaluate(book, candles.last().close), intel)
            }
            val side = PureStrategy.side(result) ?: continue
            val price = MarketRepository.lastPrice(candidate.symbol, candidate.broker)
            if (price == null || !price.isFinite() || price <= 0.0) continue
            // The user may have changed account or switched the test off while market data was loading.
            if (!PureStrategy.isActive(PureStrategyStore.enabled, TradingModeStore.current())) return
            if (!entriesAllowed()) return
            val id = PureStrategy.strategyId(result, side)
            val opened = openPure(cfg, candidate.copy(price = price), side, capital, id, cfg.tpPercent, cfg.slPercent) ?: continue
            AgentActivityBus.operation(candidate.symbol, "PURE ENTRY", "$side from strategies: ${result.eligibleStrategies.joinToString(", ")}; confidence=${result.confidence}.", side, CycleDecision.TRADE)
            journalEntry(candidate.symbol, side, price, "indicator library, Demo", null,
                listOf("strategies voting: ${PureStrategy.strategiesOf(id).joinToString(", ")}", "long score ${result.longScore}, short score ${result.shortScore}", "TP ${cfg.tpPercent}% SL ${cfg.slPercent}%") +
                    result.signals.filter { it.direction.name == side && it.score >= 55 }.map { "${it.strategyId}: ${it.explanation}" }, opened.id)
            return
        }
        log("[PURE SCAN] Checked ${batch.size} pairs; strategies gave no direction yet.")
    }

    private fun bookRealized(m: ManagedPosition, grossUsd: Double, liquidated: Boolean): DemoClosedCosts =
        DemoTradeAccounting.close(
            grossRemainingUsd = grossUsd,
            bankedUsd = m.bankedUsd,
            initialCapitalUsd = m.initialCapitalUsd,
            leverage = m.leverage,
            remainingMarginUsd = m.position.allocatedCapitalUsd,
            liquidated = liquidated
        )

    private fun close(m: ManagedPosition, grossUsd: Double, movePct: Double, exitPrice: Double, reason: String, mode: String, liquidated: Boolean) {
        val p = m.position
        Audit.note(p.symbol, "Position manager", AuditOutcome.EXECUTED, "Closed at $exitPrice: $reason; gross ${String.format(Locale.US, "%.4f", grossUsd)} USDT",
            AuditStage.EXIT, mode, flowId = DecisionAudit.flowOf(p.id) ?: p.id)
        // Remove first so the same position can never be booked twice.
        openPositions = openPositions.filterNot { it.position.id == p.id }
        staleLogged.remove(p.id)
        if (m.dept != null) deptCooldown["${m.dept.name}:${p.symbol}"] = System.currentTimeMillis() + m.dept.scanEveryMs
        val breakdown = bookRealized(m, grossUsd, liquidated)
        // Partial TP slices were booked earlier at gross; book only the remaining net now.
        AppGraph.riskGuardFor(mode).recordRealized(breakdown.netRemainingUsd)
        if (mode == TradingModeStore.DEMO) TradingModeStore.recordDemoRealized(breakdown.netRemainingUsd)
        val total = breakdown.totalNetUsd
        val openingNotional = m.initialCapitalUsd * m.leverage
        val netPct = if (openingNotional > 0.0) total / openingNotional * 100.0 else movePct
        if (m.strategyId.orEmpty().startsWith(PureStrategy.ID_PREFIX)) {
            PureStrategyStore.record(p.botName, PureStrategy.strategiesOf(m.strategyId.orEmpty()), total, breakdown.feesUsd - breakdown.fundingUsd, liquidated)
        }
        recordDepartment(m, total, mode)
        recordDayStyle(m, total, mode)
        val closedCycle = cycles.remove(p.id)
        val rep = AppGraph.hub.onTradeClosed(p.symbol, p.broker, p.side, p.entryPrice, exitPrice, netPct, total, reason,
            closedCycle, bookId(m.strategyId), mode, openedAtMs = m.openedAtMs, positionId = p.id,
            grossPnlUsd = breakdown.grossRemainingUsd + m.bankedUsd, feesUsd = breakdown.feesUsd, fundingUsd = breakdown.fundingUsd)
        log("[CLOSED NET] ${p.symbol}: gross ${String.format(Locale.US, "%+.4f", breakdown.grossRemainingUsd + m.bankedUsd)} USD, fees/charges ${String.format(Locale.US, "%.4f", breakdown.feesUsd)} USD, funding ${String.format(Locale.US, "%+.4f", breakdown.fundingUsd)} USD, net ${String.format(Locale.US, "%+.4f", total)} USD.")
        appContext?.let { TradePositionNotifier.demoClosed(it, m, exitPrice, total, reason, mode) }
        log("[REPORT] " + rep.notes.joinToString(" "))
        queueIfLost(p, total, m.strategyId, closedCycle?.session?.name ?: rep.entrySession)
        if (openPositions.isEmpty()) pickedPair = null
        persist()
    }

    private fun recordDayStyle(m: ManagedPosition, totalUsd: Double, mode: String) {
        val id = m.strategyId?.takeIf { DayStyle.owns(it) } ?: return
        val notional = m.initialCapitalUsd * m.leverage
        if (mode != TradingModeStore.DEMO || notional <= 0.0) return
        DayStyleStore.record(id.removePrefix(DayStyle.PREFIX), totalUsd / notional * 100.0)
    }

    /** Department results receive the already net-of-costs percentage from the close ledger. */
    private fun recordDepartment(m: ManagedPosition, totalUsd: Double, mode: String) {
        val (dept, tags) = DeptTradeCodec.parseStrategyId(m.strategyId) ?: return
        val notional = m.initialCapitalUsd * m.leverage
        if (mode != TradingModeStore.DEMO || notional <= 0.0) return
        val now = System.currentTimeMillis()
        TelegramBridge.alert("DEMO CLOSE: ${m.position.symbol} ${m.position.side} ${String.format(Locale.US, "%+.4f", totalUsd)} USDT net")
        DeptRecords.add(DeptTrade(now, dept, m.position.symbol, false, totalUsd / notional * 100.0, tags,
            DeptBacktester.sessionLabel(m.openedAtMs.takeIf { it > 0L } ?: now)))
    }

    /** Books one take-profit level (an equal share of the opening capital) and locks the stop in profit behind it. */
    private fun takeProfitLevel(m: ManagedPosition, level: Int, levels: Int, movePct: Double, live: Double): ManagedPosition {
        val p = m.position
        val part = (m.initialCapitalUsd / levels).coerceAtMost(p.allocatedCapitalUsd)
        val banked = part * (movePct / 100.0) * m.leverage
        AppGraph.riskGuardFor(TradingModeStore.DEMO).recordRealized(banked)
        TradingModeStore.recordDemoRealized(banked)
        val lock = TakeProfitLadder.lockStop(p.side, p.entryPrice, m.tpPercent, levels, level)
        val stop = if (p.side == "SHORT") minOf(p.stopLossPrice, lock) else maxOf(p.stopLossPrice, lock)
        log("[CLOSED • TP$level] ${p.symbol} ${p.side}: 1/$levels closed at $live, ${String.format(Locale.US, "%+.4f", banked)} USDT; stop locked in profit at $stop.")
        val rest = p.copy(allocatedCapitalUsd = p.allocatedCapitalUsd - part, stopLossPrice = stop,
            currentPrice = live, unrealizedPnlUsd = (p.allocatedCapitalUsd - part) * (movePct / 100.0) * m.leverage)
        return m.copy(position = rest, bankedUsd = m.bankedUsd + banked, partialTaken = true, tpLevel = level,
            trailing = m.trailing?.copy(stopPrice = if (p.side == "SHORT") minOf(m.trailing.stopPrice, stop) else maxOf(m.trailing.stopPrice, stop)))
    }

    private class Quote(val id: String, val price: Double?, val bars: List<MarketCandle>)

    /** Fetches every open position's quote concurrently, then applies exits one at a time. */
    private suspend fun managePositions(cfg: AutoConfig, mode: String) {
        val snapshot = openPositions
        if (snapshot.isEmpty()) return
        val quotes = coroutineScope {
            snapshot.map { m ->
                async {
                    val p = m.position
                    val price = MarketRepository.lastPrice(p.symbol, p.broker)
                    // Refresh ATR/structure on the timeframe the position was opened from.
                    val interval = if (m.dept == TradingDept.DAY || m.strategyId?.startsWith("FXBR:") == true || m.strategyId?.startsWith("GOLD:") == true || DayStyle.owns(m.strategyId)) "15m" else "5m"
                    val bars = if (price == null) emptyList() else MarketRepository.klines(p.symbol, p.broker, interval, 32)
                        .map { MarketCandle(it.t, it.o, it.h, it.l, it.c, it.v) }
                    Quote(p.id, price, bars)
                }
            }.awaitAll()
        }
        for (q in quotes) {
            // Re-read: the user may have closed it while quotes were loading.
            val m = openPositions.firstOrNull { it.position.id == q.id } ?: continue
            managePosition(m, q, cfg, mode)
        }
        if (mode == TradingModeStore.DEMO) appContext?.let { TradePositionNotifier.demoPortfolioMarked(it, openPositions) }
        persist()
    }

    private fun managePosition(m: ManagedPosition, quote: Quote, cfg: AutoConfig, mode: String) {
        val pos = m.position
        val live = quote.price?.takeIf { it.isFinite() && it > 0.0 }
        if (live == null) {
            if (staleLogged.add(pos.id)) {
                AgentActivityBus.operation(pos.symbol, "QUOTE STALE", "Waiting for the next broker quote; PnL and exit decisions are not simulated.")
                log("[MARKET DATA STALE] ${pos.symbol}: waiting for the next broker quote; PnL and exits are not simulated.")
            }
            return // Never fabricate a price move when the broker feed is unavailable.
        }
        staleLogged.remove(pos.id)
        LiquidationRisk.view(pos.side, pos.entryPrice, live, m.leverage)?.let { v ->
            if (LiquidationRisk.shouldAlert(pos.id, v.level)) {
                val text = "LIQUIDATION RISK (Demo): ${pos.symbol} ${pos.side} is ${(v.usedShare * 100).toInt()}% of the way to liquidation at ${LiquidationRisk.describe(v)}."
                log("[LIQUIDATION] $text")
                appContext?.let { TradePositionNotifier.riskAlert(it, pos.id, "DEMO LIQUIDATION RISK • ${pos.symbol}", text) }
                TelegramBridge.alert(text)
            }
        }
        val deltaPct = if (pos.entryPrice > 0.0) {
            val raw = (live / pos.entryPrice - 1.0) * 100.0
            if (pos.side == "SHORT") -raw else raw
        } else {
            0.0
        }
        val pnlUsd = pos.allocatedCapitalUsd * (deltaPct / 100.0) * m.leverage

        // Preserve the original risk so R does not shrink as the stop tightens.
        var trailing = m.trailing
        val nextTrail = if (!EntryStopPolicy.ATTACH_STOP_LOSS_AT_ENTRY) null else IntelligentTrailingStop.update(
            TrailingStopInput(pos.side, pos.entryPrice, live, pos.stopLossPrice, averageTrueRange(quote.bars), quote.bars),
            trailing
        )
        if (nextTrail != null) {
            trailing = nextTrail
            if (nextTrail.stopPrice != pos.stopLossPrice) {
                log("[TRAILING SL] " + pos.symbol + ": " + nextTrail.stage + "; stop " + pos.stopLossPrice + " -> " + nextTrail.stopPrice + "; peak=" + String.format(Locale.US, "%.2f", nextTrail.favorableR) + "R.")
                AgentActivityBus.operation(pos.symbol, "TRAILING STOP", nextTrail.stage + "; stop=" + nextTrail.stopPrice + "; peak=" + String.format(Locale.US, "%.2f", nextTrail.favorableR) + "R; stop only tightens.", pos.side)
            }
        }
        // One stop: the entry stop-loss trails (tightens only) and becomes a profit lock as price moves in favour.
        val currentStop = trailing?.stopPrice?.takeIf { t -> if (pos.side == "SHORT") t <= pos.stopLossPrice else t >= pos.stopLossPrice } ?: pos.stopLossPrice
        val hitTp = deltaPct >= NetProfitTpsl.takeProfitPct(m.tpPercent)
        val hitProfitStop = NetProfitTpsl.hit(pos.side, live, m.profitStopPrice)
        val hitSl = EntryStopPolicy.ATTACH_STOP_LOSS_AT_ENTRY && currentStop > 0.0 && (if (pos.side == "SHORT") live >= currentStop else live <= currentStop)
        val hitTrailingSl = hitSl && EntryStopPolicy.isProfitLock(pos.side, pos.entryPrice, currentStop)
        val hitTightenedSl = hitSl && !hitTrailingSl && (trailing?.stage ?: "INITIAL") != "INITIAL"
        val liquidated = !hitSl && PureStrategy.isLiquidated(deltaPct, m.leverage)
        // Only candles that opened after the entry can invalidate it.
        val invalid = EntryStopPolicy.ATTACH_STOP_LOSS_AT_ENTRY && (quote.bars.dropLast(1).lastOrNull()?.takeIf { it.openTime >= m.openedAtMs }
            ?.let { TakeProfitLadder.invalidated(pos.side, it.close, m.invalidationPrice) } ?: false)
        val maxHold = m.dept?.maxHoldMs ?: TakeProfitLadder.maxHoldMs(m.strategyId)
        val expired = maxHold != null && TakeProfitLadder.timeExitDue(m.openedAtMs, System.currentTimeMillis(), maxHold, deltaPct)

        if (hitTp || hitProfitStop || hitSl || liquidated || invalid || expired) {
            val reason = when {
                liquidated -> "LIQUIDATED"
                hitTp -> "TP HIT"
                hitProfitStop -> "PROFIT SL HIT"
                hitTrailingSl -> "TRAILING PROFIT SL HIT"
                hitTightenedSl -> "TRAILING SL HIT (reduced loss)"
                hitSl -> "STOP LOSS HIT"
                invalid -> "SETUP INVALIDATED"
                else -> "TIME EXIT IN PROFIT"
            }
            AgentActivityBus.operation(pos.symbol, "POSITION EXIT", "$reason; realized PnL ${String.format(Locale.US, "%+.4f", pnlUsd)} USDT.", pos.side)
            log("[CLOSED • $reason] ${pos.symbol} ${pos.side} | PnL: ${String.format(Locale.US, "%+.4f", pnlUsd)} USDT")
            close(m, pnlUsd, deltaPct, live, reason, mode, liquidated)
        } else {
            var next = m.copy(position = pos.copy(currentPrice = live, stopLossPrice = currentStop, unrealizedPnlUsd = pnlUsd), trailing = trailing)
            val pure = m.strategyId?.startsWith(PureStrategy.ID_PREFIX) == true
            if (mode == TradingModeStore.DEMO && !pure && TradingSettings.livePartials) {
                val levels = TradingSettings.takeProfitLevels
                val level = TakeProfitLadder.due(deltaPct, m.tpPercent, levels, m.tpLevel)
                if (level != null && m.initialCapitalUsd / levels >= MIN_PART_CAPITAL_USD) next = takeProfitLevel(next, level, levels, deltaPct, live)
            }
            next = next.copy(profitStopPrice = demoProfitStop(next, live))
            openPositions = openPositions.map { if (it.position.id == pos.id) next else it }
            appContext?.let { ctx -> OpenPositionPnl.demo(next, live)?.let { TradePositionNotifier.demoMarked(ctx, next, it) } }
        }
    }

    private fun demoProfitStop(m: ManagedPosition, live: Double): Double? {
        val p = m.position
        val lock = if (m.tpLevel > 0) TakeProfitLadder.lockStop(p.side, p.entryPrice, m.tpPercent, TradingSettings.takeProfitLevels, m.tpLevel) else null
        val stop = NetProfitTpsl.stop(p.side, p.entryPrice, live, m.profitStopPrice, m.wantedStopPrice, lock)
        if (stop != null && stop != m.profitStopPrice) {
            log("[PROFIT SL] ${p.symbol} ${p.side}: stop set at ${String.format(Locale.US, "%.5f", stop)}, on the net-profit side of the entry.")
        }
        return stop
    }

    /** The TP/SL editor for a Demo position. Null [tp] keeps the take-profit; null [stop] makes the stop automatic. */
    suspend fun setDemoTpsl(id: String, tp: Double?, stop: Double?): String? = scope.async {
        val target = openPositions.firstOrNull { it.position.id == id } ?: return@async "This position is no longer open."
        val mark = MarketRepository.lastPrice(target.position.symbol, target.position.broker)?.takeIf { it.isFinite() && it > 0.0 }
            ?: return@async "No current price for ${target.position.symbol}; nothing was changed."
        val m = openPositions.firstOrNull { it.position.id == id } ?: return@async "This position is no longer open."
        val p = m.position
        val heldTp = NetProfitTpsl.price(p.side, p.entryPrice, NetProfitTpsl.takeProfitPct(m.tpPercent))
        NetProfitTpsl.refusal(p.side, p.entryPrice, mark, tp, stop, heldTp)?.let { return@async it }
        var next = m.copy(
            position = if (tp == null) p else p.copy(takeProfitPrice = tp),
            tpPercent = if (tp == null) m.tpPercent else NetProfitTpsl.pct(p.side, p.entryPrice, tp),
            wantedStopPrice = stop
        )
        next = next.copy(profitStopPrice = demoProfitStop(next, mark))
        openPositions = openPositions.map { if (it.position.id == id) next else it }
        persist()
        null
    }.await()

    private fun averageTrueRange(bars: List<MarketCandle>): Double {
        if (bars.size < 2) return 0.0
        val ranges = bars.takeLast(15).zipWithNext().map { (a, b) ->
            maxOf(b.high - b.low, kotlin.math.abs(b.high - a.close), kotlin.math.abs(b.low - a.close))
        }.filter { it.isFinite() && it > 0.0 }
        return ranges.average().takeIf { it.isFinite() && it > 0.0 } ?: 0.0
    }

    private fun add(m: ManagedPosition, cycle: CycleReport?) {
        if (cycle != null) cycles[m.position.id] = cycle
        openPositions = openPositions + m
        appContext?.let { TradePositionNotifier.demoOpened(it, m) }
        pickedPair = PickedPair(m.position.symbol, m.position.broker, m.position.entryPrice)
        persist()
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
            val first = openPositions.firstOrNull()
            val snap = AutoTradeSnapshot(
                wasRunning = running,
                config = config,
                position = first?.position,
                tpPercent = first?.tpPercent,
                slPercent = first?.slPercent,
                strategyId = first?.strategyId,
                leverage = first?.leverage,
                trailingState = first?.trailing,
                positions = openPositions,
                usedSignals = usedSignals.toMap()
            )
            p.edit().putString(KEY_SNAPSHOT, snap.toJson()).apply()
        } catch (e: Exception) {
            // Persistence is best effort; trading must not stop because a snapshot could not be written.
        }
    }
}
