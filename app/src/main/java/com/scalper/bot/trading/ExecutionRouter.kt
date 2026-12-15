package com.scalper.bot.trading

import com.scalper.bot.history.DecisionAudit
import com.scalper.bot.history.AuditOutcome
import android.content.Context
import com.scalper.bot.AppGraph
import com.scalper.bot.agents.AgentActivityBus
import com.scalper.bot.agents.CycleReport
import com.scalper.bot.agents.AgentCycleRunner
import com.scalper.bot.agents.SessionRuntime
import com.scalper.bot.council.CouncilStore
import com.scalper.bot.data.ApiClient
import com.scalper.bot.data.AuthRepository
import com.scalper.bot.data.BackendConfig
import com.scalper.bot.data.InstrumentRepository
import com.scalper.bot.data.MarketParsers
import com.scalper.bot.data.MarketRepository
import com.scalper.bot.data.OrderResult
import com.scalper.bot.data.TradingModeStore
import com.scalper.bot.data.VaultFormat
import com.scalper.bot.data.VenueCredentials
import com.scalper.bot.risk.OrderIntent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/** How one attempt to send an order through the backend ended. */
/** Refresh exchange positions before a new Live entry when the periodic reconciliation is aging out. */
internal fun shouldReconcileBeforeLiveEntry(openPositions: Int, lastReconcileAt: Long?, nowMs: Long, maxAgeMs: Long = 45_000L): Boolean =
    openPositions > 0 && (lastReconcileAt == null || nowMs < lastReconcileAt || nowMs - lastReconcileAt > maxAgeMs)

sealed interface BackendAttempt {
    /** The backend itself answered (accepted or refused). Never fall back after this. */
    data class Done(val result: OrderResult, val serverFailure: Boolean, val egressBlocked: Boolean = false) : BackendAttempt
    /** The order provably did not reach the exchange; falling back to the direct route is safe. */
    data class NotSent(val reason: String, val backendFault: Boolean = true) : BackendAttempt
    /** The order may have been placed. Falling back could open a second position, so it must be reconciled instead. */
    data class Ambiguous(val reason: String) : BackendAttempt
}

/**
 * Maps a raw backend HTTP answer to a routing decision. Our backend always answers JSON containing "ok"; anything else
 * (an HTML gateway page, an empty body) is infrastructure failing, not a trading decision.
 */
internal fun classifyBackendResponse(code: Int, body: String): BackendAttempt {
    val j = try { JSONObject(body) } catch (_: Exception) { null }
    if (j != null && j.has("ok")) {
        val error = j.optString("error")
        // These responses are generated before the order-create request is sent, so a direct retry is safe.
        val definitelyNotSent = setOf(
            "bitget_credentials_not_configured", "no_price_for_sizing", "bitget_ticker_unavailable",
            "bitget_contract_unavailable_or_not_trading",
            "bitget_contract_leverage_limit_exceeded", "bitget_contract_size_rules_invalid",
            "bitget_order_size_outside_contract_limits", "bitget_contract_price_rules_invalid"
        )
        if (error in definitelyNotSent ||
            error.startsWith("bitget_leverage_rejected:")) {
            return BackendAttempt.NotSent("Backend confirmed the order was not submitted: $error")
        }
        if (error == "bitget_egress_blocked") {
            return BackendAttempt.Done(
                OrderResult(false, "none", "Bitget is refusing the backend's network, so no live order was sent. Turn on Device execution (status bar) to send orders from this phone.", null),
                serverFailure = false, egressBlocked = true
            )
        }
        if (error == "bitget_positions_unavailable" ||
            error == "portfolio_positions_unavailable") {
            return BackendAttempt.Done(
                OrderResult(false, "none", "The backend could not verify current exchange exposure; no live order was sent.", null),
                serverFailure = false
            )
        }
        if (error == "exchange_unreachable" || code == 504 || code == 524) {
            return BackendAttempt.Ambiguous("The backend could not confirm the exchange response; the order may have been placed.")
        }
        // A 5xx JSON response is not automatically proof that no exchange side-effect occurred.
        if (code >= 500) {
            return BackendAttempt.Ambiguous("Backend returned HTTP $code after the order request; the order outcome is uncertain.")
        }
        val parsed = MarketParsers.parseOrderResult(body)
        val accepted = code in 200..299 && parsed.accepted
        return BackendAttempt.Done(parsed.copy(accepted = accepted), serverFailure = false)
    }
    return when {
        code == 401 -> BackendAttempt.Done(OrderResult(false, "none", "The backend rejected the sign-in token. Sign in again.", null), false)
        code == 429 -> BackendAttempt.Done(OrderResult(false, "none", "Backend rate limit reached; direct fallback is not allowed to bypass the throttle.", null), false)
        code == 504 || code == 524 || code >= 500 ->
            BackendAttempt.Ambiguous("Backend infrastructure returned HTTP $code without a definitive order result; the order may have been placed.")
        else -> BackendAttempt.Done(OrderResult(false, "none", "Unexpected backend response (HTTP $code).", null), false)
    }
}

/**
 * The device route replaces the backend only when the user opted in and the backend itself says Bitget is refusing it.
 * A backend that is merely unreachable from this phone does not qualify: it could still be trading.
 */
internal fun useDeviceRoute(
    enabled: Boolean, exchange: String, hasKeys: Boolean, egressBlocked: Boolean,
    liveUserAuthorized: Boolean = false
): Boolean = enabled && exchange == "bitget" && hasKeys && egressBlocked && liveUserAuthorized

/**
 * Department signals exist only in the app, so their orders use the device route whether or not the server is blocked.
 * The server must still be reachable and report Live, which keeps its Live switch able to stop them.
 */
internal fun useDepartmentDeviceRoute(
    enabled: Boolean, exchange: String, hasKeys: Boolean, backendUsable: Boolean,
    backendMode: String?, liveUserAuthorized: Boolean = false
): Boolean = enabled && exchange == "bitget" && hasKeys && backendUsable && backendMode == "live" && liveUserAuthorized

/** Device execution only trusts a recent authorization probe for the same Firebase account. */
internal fun isCallerAuthorizationCurrent(
    authorized: Boolean, authorizedUid: String?, currentUid: String?, lastCheckAt: Long?,
    nowMs: Long, maxAgeMs: Long = 30_000L
): Boolean = authorized && authorizedUid != null && authorizedUid == currentUid &&
    lastCheckAt != null && nowMs >= lastCheckAt && nowMs - lastCheckAt <= maxAgeMs

/**
 * Non-department automated orders must pass through the backend's D1 approval and Critic checks first.
 * Device fallback is allowed only after that preflight explicitly reports Bitget egress blocked.
 * Department signals are app-owned, while manual orders have no strategy approval record to preflight.
 */
internal fun shouldUseDirectDeviceRoute(strategyId: String?, departmentOrder: Boolean, deviceReady: Boolean): Boolean =
    deviceReady && (departmentOrder || strategyId == null)

/**
 * A Forex/MTF caller carries its own directional evidence instead of a 15m agent-cycle report.
 * Validate that evidence at the device boundary too, because Device execution bypasses Pages Functions.
 */
internal fun callerEvidenceRefusal(evidence: JSONObject?, side: String, nowMs: Long): String? {
    if (evidence == null) return null
    val requested = side.lowercase()
    val isMtf = evidence.optString("setupType") == "forex_mtf_break_retest"
    val observedAt = evidence.optLong("observedAtMs", 0L)
    if (observedAt <= 0L || nowMs - observedAt !in 0L..60_000L) return "The caller's market evidence is missing or older than 60 seconds."
    val fields = if (isMtf) listOf("h4Bias", "h1Bias", "intelligenceDirection") else listOf("bias", "h4Bias", "h1Bias", "m15Bias", "m5Bias", "intelligenceDirection")
    for (field in fields) {
        val direction = evidence.optString(field).lowercase()
        if (direction in setOf("long", "short") && direction != requested) return "The requested $side conflicts with $field=$direction."
    }
    val m5RejectsSide = evidence.optString("m5RejectionDirection").equals(side, ignoreCase = true) &&
        evidence.optBoolean("m5Retest") && evidence.optBoolean("m5Rejection")
    val m5Bias = evidence.optString("m5Bias").lowercase()
    if (isMtf) {
        if (!evidence.optString("h4Bias").equals(side, true) || !evidence.optString("h1Bias").equals(side, true)) {
            return "The Forex MTF setup requires H4 and H1 to confirm the requested side."
        }
        if (!evidence.optBoolean("h1CloseBreakout") || !m5RejectsSide) {
            return "The H1 close breakout and M5 retest rejection must confirm the requested side."
        }
        if (!evidence.optBoolean("marketDataFresh") ||
            !evidence.optDouble("spreadBps", Double.NaN).isFinite() ||
            !evidence.optDouble("expectedSlippageBps", Double.NaN).isFinite()) {
            return "Fresh two-sided order-book data, spread and size-aware slippage are required."
        }
        if (evidence.optDouble("spreadBps", Double.POSITIVE_INFINITY) > 12.0 ||
            evidence.optDouble("expectedSlippageBps", Double.POSITIVE_INFINITY) > 8.0) {
            return "The measured spread or expected book-walk slippage exceeds the entry limit."
        }
    }
    if (isMtf && m5Bias in setOf("long", "short") && m5Bias != requested && !m5RejectsSide) {
        return "The requested $side conflicts with M5 direction and no matching retest rejection is confirmed."
    }
    val trend = evidence.optJSONObject("trendAnalysis")
    if (trend != null) {
        val overall = trend.optString("direction").lowercase()
        if (!isMtf && overall in setOf("long", "short") && overall != requested) return "The requested $side conflicts with the multi-timeframe trend ($overall)."
        val frames = trend.optJSONArray("timeframes")
        if (frames != null) for (i in 0 until frames.length()) {
            val frame = frames.optJSONObject(i) ?: continue
            if (isMtf && frame.optString("timeframe").equals("M5", true) && m5RejectsSide) continue
            val direction = frame.optString("direction").lowercase()
            if (direction in setOf("long", "short") && direction != requested) return "The requested $side conflicts with ${frame.optString("timeframe", "a timeframe")}=$direction."
        }
    }
    if (evidence.has("intelligenceScore") && evidence.optDouble("intelligenceScore", 0.0) <= 0.0) return "Intelligence scored this setup zero; wait for a valid directional setup."
    if (evidence.has("intelligenceApproved") && !evidence.optBoolean("intelligenceApproved", false)) return "Intelligence explicitly did not approve this setup."
    return null
}

data class RouteStatus(
    val lastRoute: String = "none",
    val lastDetail: String = "No live orders yet",
    val lastAt: Long? = null,
    val directReady: Boolean = false,
    val reconcileAgeMs: Long? = null,
    val unresolved: Int = 0,
    val openLive: Int = 0,
    val directOrders: Int = 0,
    val unsyncedDirect: Int = 0
)

/**
 * Sends live orders through the backend while it is healthy and switches to signed direct Bitget execution when it
 * is not. The same client order id travels on both routes. Every order passes the independent [SafetyGate] and a durable
 * [OrderLedger] first. A request whose outcome is unknown is never resubmitted; it is reconciled by client order id.
 * A background loop reconciles positions and orders, re-checks safety and syncs direct trades back after a reconnect.
 */
object ExecutionRouter {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private const val MAKER_WAIT_MS = 4_000L
    private val direct = DirectExchange(makerWaitMs = { if (TradingSettings.makerFirst) MAKER_WAIT_MS else 0L })
    private val maintenance = Mutex()
    private val closeSentAt = java.util.concurrent.ConcurrentHashMap<String, Long>()
    private val _status = MutableStateFlow(RouteStatus())
    val status: StateFlow<RouteStatus> = _status.asStateFlow()
    private val _livePositions = MutableStateFlow<Map<String, ExchangePosition>>(emptyMap())
    /** The exchange's own size and entry price for each open Live order, by client order id. Refreshed on reconciliation. */
    val livePositions: StateFlow<Map<String, ExchangePosition>> = _livePositions.asStateFlow()

    @Volatile private var started = false
    @Volatile private var lastReconcileAt: Long? = null
    @Volatile private var lastReconcileTry = 0L
    @Volatile private var orderFailures = 0
    @Volatile private var anyDirectReady = false
    @Volatile private var lastRoute = "none"
    @Volatile private var lastDetail = "No live orders yet"
    @Volatile private var lastAt: Long? = null

    fun start(context: Context) {
        if (started) return
        started = true
        val app = context.applicationContext
        TradingSettings.init(app)
        PairStore.init()
        OrderLedger.init(app)
        InstrumentRepository.init(app)
        SafetyGate.restore()
        BackendHealthMonitor.attachNetwork(app)
        BackendHealthMonitor.onReconnect = { scope.launch { tick(full = true) } }
        BackendHealthMonitor.start(scope)
        TelegramBridge.start(app)
        scope.launch {
            while (isActive) {
                try { tick(full = false) } catch (e: CancellationException) { throw e } catch (_: Exception) { /* next tick retries */ }
                delay(10_000L)
            }
        }
    }

    private fun fail(message: String) = OrderResult(false, "none", message, null)

    /** How long the exchange is given to show the preset stop before it is placed separately. */
    private const val STOP_CONFIRM_MS = 8_000L
    private const val PROTECTION_GRACE_MS = 45_000L
    private const val MAX_STOP_FAILURES = 3

    private fun note(route: String, detail: String) {
        lastRoute = route; lastDetail = detail.take(160); lastAt = System.currentTimeMillis()
        publish()
    }

    private suspend fun credentialsFor(exchange: String): VenueCredentials? =
        withContext(Dispatchers.IO) { AppGraph.secureStore?.credentials(exchange) }

    private suspend fun directReady(exchange: String): Boolean =
        TradingSettings.directFallback && withContext(Dispatchers.IO) { AppGraph.secureStore?.has(exchange) == true }

    private fun context(intent: OrderIntent?, backendUsable: Boolean, directReady: Boolean): SafetyContext {
        val live = OrderLedger.openLive()
        val now = System.currentTimeMillis()
        return SafetyContext(
            intent = intent, mode = TradingModeStore.LIVE, config = TradingSettings.risk,
            openPositions = live.size, openNotionalUsd = live.sumOf { it.notionalUsd },
            symbolNotionalUsd = if (intent == null) 0.0 else live.filter { it.symbol == intent.symbol }.sumOf { it.notionalUsd },
            dataAgeMs = 0L, backendUsable = backendUsable, directReady = directReady,
            unresolvedOrders = OrderLedger.unresolved().size, // A fresh fill is given time to be confirmed by the exchange before it counts against the account.
            unprotectedPositions = live.count { !it.protectionVerified && now - it.createdAt > PROTECTION_GRACE_MS },
            reconcileAgeMs = lastReconcileAt?.let { now - it }, hasLivePositions = live.isNotEmpty(),
            consecutiveOrderFailures = orderFailures
        )
    }

    private fun resolve(entry: LedgerEntry, state: OrderState, route: String, id: String?, note: String, price: Double?) {
        OrderLedger.update(entry.clientOrderId) {
            it.copy(state = state, route = route, exchangeOrderId = id ?: it.exchangeOrderId, entryPrice = price ?: it.entryPrice, note = note.take(200), protectionVerified = false)
        }
        if (entry.state != state) {
            val stage = when (state) {
                OrderState.CONFIRMED -> "LIVE ORDER CONFIRMED"
                OrderState.REJECTED -> "LIVE ORDER REJECTED"
                OrderState.AMBIGUOUS -> "LIVE ORDER AMBIGUOUS"
                OrderState.CLOSED -> "LIVE ORDER CLOSED"
                OrderState.PENDING -> "LIVE ORDER PENDING"
                OrderState.SENT -> "LIVE ORDER SENT"
            }
            AgentActivityBus.operation(entry.symbol, stage, "$stage via $route; $note", entry.side)
            if (state == OrderState.CONFIRMED || state == OrderState.AMBIGUOUS || state == OrderState.CLOSED) {
                TelegramBridge.alert("$stage: ${entry.symbol} ${entry.side} (${entry.leverage}x, ${"%.2f".format(entry.capitalUsd)} USDT) via $route")
            }
        }
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Order placement
    // ---------------------------------------------------------------------------------------------------------------

    @Suppress("UNUSED_PARAMETER")
    suspend fun executeLive(requested: OrderIntent, requestedClientId: String? = null, botName: String = "", strategyId: String? = null, callerEvidence: JSONObject? = null): OrderResult {
        // This is the final device-side execution boundary. Device execution bypasses Pages Functions,
        // so it must independently enforce the same forex-only and London/New York policy as the server.
        ForexAutoTradePolicy.refusal(requested.symbol, strategyId, SessionRuntime.current()?.name, System.currentTimeMillis())?.let {
            return fail(it)
        }
        if (LiveAutoPolicy.weekendClosed(System.currentTimeMillis())) return fail(LiveAutoPolicy.WEEKEND_REASON)
        // Refresh exchange positions before a new entry if the background reconciliation is aging out.
        // If the exchange cannot be read, the existing safety gate still fails closed.
        val reconcileNow = System.currentTimeMillis()
        if (shouldReconcileBeforeLiveEntry(OrderLedger.openLive().size, lastReconcileAt, reconcileNow)) tick(full = true)
        // Session council rulings apply to automated Live orders only, and can only refuse or shrink them.
        // Owner decision: council rulings no longer refuse Live orders.
        val intent = if (strategyId == null) requested else requested.copy(capitalUsd = CouncilStore.liveCapital(strategyId, requested.symbol, requested.capitalUsd))
        if (intent.capitalUsd < requested.capitalUsd) Audit.note(requested.symbol, "Trade council", AuditOutcome.PASSED,
            "Council ruling reduced Live capital from ${requested.capitalUsd} to ${intent.capitalUsd} USDT", mode = TradingModeStore.LIVE, flowId = DecisionAudit.flowFor(requested.symbol))
        val ex = intent.broker.trim().lowercase()
        if (ex != "bitget") {
            return fail("${intent.broker} live execution is not available: only Bitget can be traded live.")
        }
        val price = MarketRepository.lastPrice(intent.symbol, ex) ?: return fail("No live price for ${intent.symbol}; order not sent.")
        if (strategyId == "FOREX:MTF_BREAK_RETEST" && callerEvidence?.optString("setupType") != "forex_mtf_break_retest") {
            return fail("Forex MTF Live orders require explicit H4/H1/M5 breakout-retest evidence.")
        }
        callerEvidenceRefusal(callerEvidence, intent.side, System.currentTimeMillis())?.let {
            Audit.note(intent.symbol, "Caller directional evidence", AuditOutcome.REJECTED, it, mode = TradingModeStore.LIVE, flowId = DecisionAudit.flowFor(intent.symbol))
            return fail(it)
        }
        var approvedReport: CycleReport? = null
        // Department orders carry their own signal approval; they are not products of the 15m strategy cycle.
        val deptOrder = DeptApprovals.isDepartmentId(strategyId)
        val deptApproval = if (deptOrder) DeptApprovals.take(intent.symbol) else null
        val deptRefusal: String? = if (deptOrder) DeptApprovals.refusal(deptApproval, strategyId, intent.side, SessionRuntime.current(), System.currentTimeMillis()) else null
        if (deptOrder && deptRefusal != null) {
            Audit.note(intent.symbol, "Department approval", AuditOutcome.REJECTED, deptRefusal, mode = TradingModeStore.LIVE, flowId = DecisionAudit.flowFor(intent.symbol))
            return fail("Department signal approval failed: $deptRefusal")
        }
        if (strategyId?.startsWith("FXBR:") == true && !RetestPolicy.LIVE_ORDERS) return fail(RetestPolicy.LIVE_REFUSAL)
        val retestApproval = if (strategyId?.startsWith("FXBR:") == true) RetestSessionApprovals.take(intent.symbol) else null
        if (strategyId?.startsWith("FXBR:") == true && (retestApproval == null || !retestApproval.gate.allowed || retestApproval.session != SessionRuntime.current())) {
            val reason = "Missing, refused or wrong-session retest approval for this exact symbol and side."
            Audit.note(intent.symbol, "Retest session evidence", AuditOutcome.REJECTED, reason, mode = TradingModeStore.LIVE, flowId = DecisionAudit.flowFor(intent.symbol))
            return fail(reason)
        }
        // A caller with its own evidence (the Forex multi-timeframe agent) is not a product of the 15m strategy cycle.
        if (strategyId != null && !deptOrder && !strategyId.startsWith("FXBR:") && callerEvidence == null) {
            var report = AppGraph.hub.lastReport
            val current = SessionRuntime.current()
            val alreadyApproved = report?.decision == com.scalper.bot.agents.CycleDecision.TRADE &&
                report.intent?.symbol == intent.symbol && report.side == intent.side &&
                report.sessionGate?.allowed == true && report.session == current && report.strategyVersion == strategyId &&
                System.currentTimeMillis() - report.atMs in 0..30_000L
            if (!alreadyApproved) {
                report = AgentCycleRunner.run(intent.symbol, ex, intent.capitalUsd, intent.leverage, strategyId, interval = "15m")
            }
            if (report == null || report.strategyVersion != strategyId || report.decision != com.scalper.bot.agents.CycleDecision.TRADE || report.intent?.symbol != intent.symbol ||
                report.side != intent.side || report.sessionGate?.allowed != true || report.session != current) {
                val reason = "The strategy cycle did not approve this exact symbol, side, strategy version and session."
                Audit.note(intent.symbol, "Session strategy cycle", AuditOutcome.REJECTED, reason, mode = TradingModeStore.LIVE, flowId = DecisionAudit.flowFor(intent.symbol))
                return fail(reason)
            }
            if (report != null) {
                AppGraph.hub.lastReport = report
                approvedReport = report
            }
        }
        val health = BackendHealthMonitor.health.value
        val hasKeys = withContext(Dispatchers.IO) { AppGraph.secureStore?.has(ex) == true }
        val callerAuthorized = isCallerAuthorizationCurrent(
            health.liveUserAuthorized, health.liveAuthorizedUid, AuthRepository.currentUserId,
            health.lastCheckAt, System.currentTimeMillis()
        )
        val deviceReady = if (deptOrder) useDepartmentDeviceRoute(TradingSettings.deviceExecution, ex, hasKeys, health.usable, health.backendMode, callerAuthorized)
            else useDeviceRoute(TradingSettings.deviceExecution, ex, hasKeys, health.egressBlocked, callerAuthorized)
        // Even when /api/health reports Bitget egress blocked, automated non-department orders must still
        // reach /api/orders so server-side D1 approval, Critic, evidence and session checks run before fallback.
        val device = shouldUseDirectDeviceRoute(strategyId, deptOrder, deviceReady)
        if (deptOrder && !device) {
            return fail("Department orders are sent from this phone because the server cannot validate department signals. Turn on Device execution, save Bitget keys, and make sure the server is reachable with Live switched on.")
        }
        val backendUsable = !device && BackendConfig.isConfigured && health.usable
        val verdict = SafetyGate.evaluate(context(intent, backendUsable, device || directReady(ex)))
        if (!verdict.allowed) return fail("Blocked by the safety gate: ${verdict.reasons.joinToString("; ")}")

        val entry = when (val begin = OrderLedger.begin(
            intent.symbol, ex, intent.side, intent.capitalUsd, intent.leverage, intent.tpPercent, intent.slPercent,
            TradingModeStore.LIVE, botName, strategyId,
            entrySession = approvedReport?.session?.name ?: retestApproval?.session?.name ?: deptApproval?.session?.name ?: SessionRuntime.current()?.name,
            strategyVersion = approvedReport?.strategyVersion ?: retestApproval?.strategyVersion ?: strategyId,
            holdoutFingerprint = approvedReport?.holdoutFingerprint ?: retestApproval?.holdoutFingerprint
        )) {
            is BeginResult.Allowed -> OrderLedger.update(begin.entry.clientOrderId) { it.copy(invalidationPrice = intent.invalidationPrice) } ?: begin.entry
            is BeginResult.Duplicate -> return fail(begin.reason)
        }

        var backendNote = ""
        if (device) {
            backendNote = if (deptOrder) "Department order: device execution is on." else "Bitget is refusing the server; device execution is on."
        } else if (backendUsable) {
            val requestUid = AuthRepository.currentUserId
            when (val attempt = tryBackend(entry, intent, ex, strategyId, retestApproval, callerEvidence)) {
                is BackendAttempt.Done -> {
                    // The block comes and goes, so health may not have shown it yet. The server states nothing was sent.
                    // The authenticated order endpoint only emits this refusal after its own UID authorization passed.
                    // Re-check the signed-in UID so an account switch during the request cannot reuse that authorization.
                    if (attempt.egressBlocked && requestUid != null && requestUid == AuthRepository.currentUserId &&
                        useDeviceRoute(TradingSettings.deviceExecution, ex, hasKeys, true, liveUserAuthorized = true)) {
                        BackendHealthMonitor.kick()
                        return runDirect(entry, intent, ex, price, "Bitget refused the server; device execution is on.", device = true)
                    }
                    return finishBackend(entry, attempt, price, ex)
                }
                is BackendAttempt.Ambiguous -> {
                    resolve(entry, OrderState.AMBIGUOUS, "backend", null, attempt.reason, price)
                    BackendHealthMonitor.reportFailure(attempt.reason)
                    orderFailures++
                    note("backend", "Outcome unknown: ${attempt.reason}")
                    return fail("${attempt.reason} The order was NOT resubmitted. It will be reconciled automatically when the backend answers; trading is paused until then.")
                }
                is BackendAttempt.NotSent -> {
                    if (attempt.backendFault) BackendHealthMonitor.reportFailure(attempt.reason)
                    backendNote = attempt.reason
                }
            }
        } else {
            backendNote = if (!BackendConfig.isConfigured) "Backend is not configured." else "Backend is offline (${BackendHealthMonitor.health.value.detail})."
        }
        if (strategyId != null && !device) {
            val msg = "Automated live orders require the backend online for server-side session validation; direct fallback is blocked."
            resolve(entry, OrderState.REJECTED, "backend", null, msg, null)
            return fail(msg)
        }
        return runDirect(entry, intent, ex, price, backendNote, device)
    }

    private suspend fun tryBackend(entry: LedgerEntry, intent: OrderIntent, ex: String, strategyId: String?, retestApproval: RetestSessionApproval? = null, callerEvidence: JSONObject? = null): BackendAttempt {
        val token = AuthRepository.idToken() ?: return BackendAttempt.NotSent("Not signed in to the backend.", backendFault = false)
        // Only a cycle for this symbol and side may describe the order; an unrelated one would mislabel it.
        val report = if (retestApproval == null && callerEvidence == null)
            AppGraph.hub.lastReport?.takeIf { it.intent?.symbol == intent.symbol && it.side == intent.side } else null
        val x = (retestApproval?.gate?.evidence ?: report?.sessionGate?.evidence)?.forSide(intent.side)
        val direction = intent.side.lowercase()
        fun family(name: String, confirmed: Boolean, group: String) =
            JSONObject().put("confirmed", confirmed).put("signals", org.json.JSONArray().put(JSONObject().put("name", name).put("correlationGroup", group).put("direction", direction)))
        val mtf = callerEvidence?.takeIf { it.optString("setupType") == "forex_mtf_break_retest" }
        val evidenceFamilies = if (mtf != null) {
            val h4Aligned = mtf.optString("h4Bias").equals(intent.side, true)
            val h1Aligned = mtf.optString("h1Bias").equals(intent.side, true)
            val retestAligned = mtf.optBoolean("m5Retest") && mtf.optBoolean("m5Rejection") &&
                mtf.optString("m5RejectionDirection").equals(intent.side, true)
            val breakout = mtf.optBoolean("h1CloseBreakout")
            val imbalance = mtf.optDouble("orderBookImbalancePct", Double.NaN)
            val flowAligned = imbalance.isFinite() && if (intent.side.equals("LONG", true)) imbalance >= 5.0 else imbalance <= -5.0
            val executionMeasured = mtf.optDouble("spreadBps", Double.NaN).isFinite() &&
                mtf.optDouble("expectedSlippageBps", Double.NaN).isFinite() && mtf.optBoolean("marketDataFresh")
            JSONObject()
                .put("market_structure", family("H4/H1 directional structure", h4Aligned && h1Aligned, "mtf_structure"))
                .put("liquidity_behaviour", family("M5 retest and directional rejection", retestAligned, "mtf_retest"))
                .put("momentum_volume", family("H1 close-confirmed breakout", breakout, "mtf_breakout"))
                .put("order_flow", family("quote-weighted order-book imbalance", flowAligned, "mtf_orderbook"))
                .put("execution_conditions", family("measured spread and size-aware book walk", executionMeasured, "mtf_execution"))
                .put("risk_market_regime", family("local safety and session gate", SessionRuntime.current() != null, "mtf_risk"))
        } else {
            JSONObject()
                .put("market_structure", family("15m structure and bias", x?.bias != null, "structure"))
                .put("liquidity_behaviour", family("liquidity sweep and reclaim", x?.sweep == true && x.reclaim, "liquidity"))
                .put("momentum_volume", family("displacement and FVG", x?.displacement == true && x.fvg, "momentum"))
                .put("order_flow", family("CVD and tape aggression", x?.cvdConfirmed == true && x.tapeAggressionConfirmed, "orderflow"))
                .put("execution_conditions", family("spread and slippage", x?.spreadBps != null && x.expectedSlippageBps != null, "execution"))
                .put("risk_market_regime", family("session risk and regime", retestApproval?.gate?.allowed == true || report?.sessionGate?.allowed == true, "risk"))
        }
        val sessionEvidence = JSONObject()
        if (x != null) {
            sessionEvidence.put("structure15m", x.bias != null).put("bias", x.bias ?: JSONObject.NULL).put("direction", intent.side.lowercase())
            sessionEvidence.put("liquiditySweep", x.sweep).put("reclaim", x.reclaim).put("displacement", x.displacement)
            sessionEvidence.put("fvgConfirmed", x.fvg).put("retestConfirmed", x.retest)
            sessionEvidence.put("rangeRegime", x.rangeRegime).put("vwapMeanReversion", x.vwapMeanReversion)
            sessionEvidence.put("liquidityRejection", x.liquidityRejection).put("cvdConfirmed", x.cvdConfirmed)
            sessionEvidence.put("tapeAggressionConfirmed", x.tapeAggressionConfirmed)
            sessionEvidence.put("spreadBps", x.spreadBps ?: JSONObject.NULL).put("expectedSlippageBps", x.expectedSlippageBps ?: JSONObject.NULL)
            sessionEvidence.put("marketDataFresh", x.marketDataFresh).put("observedAtMs", retestApproval?.observedAtMs ?: report?.atMs ?: System.currentTimeMillis())
            sessionEvidence.put("setupDirection", x.setupDirection ?: JSONObject.NULL)
            sessionEvidence.put("clearMarketFit", x.rangeRegime || x.liquidityRejection)
            sessionEvidence.put("bosConfirmed", x.bosConfirmed).put("vwapPrice", x.vwapPrice ?: JSONObject.NULL)
            sessionEvidence.put("vwapDistancePct", x.vwapDistancePct ?: JSONObject.NULL)
            sessionEvidence.put("fvgLower", x.fvgLower ?: JSONObject.NULL).put("fvgUpper", x.fvgUpper ?: JSONObject.NULL)
        }
        callerEvidence?.let { extra -> extra.keys().forEach { sessionEvidence.put(it, extra.get(it)) } }
        val body = JSONObject().put("clientOrderId", entry.clientOrderId).put("requestedMode", TradingModeStore.LIVE)
            .put("symbol", intent.symbol).put("exchange", ex).put("side", intent.side)
            .put("capitalUsd", intent.capitalUsd).put("leverage", intent.leverage).put("tpPercent", intent.tpPercent)
            .put("slPercent", intent.slPercent).put("agentExecution", strategyId != null)
            .put("strategyId", report?.strategyVersion ?: strategyId ?: JSONObject.NULL)
            .put("botId", strategyId ?: JSONObject.NULL)
            .put("session", retestApproval?.session?.name ?: SessionRuntime.current()?.name ?: JSONObject.NULL)
            .put("strategyVersion", retestApproval?.strategyVersion ?: report?.strategyVersion ?: JSONObject.NULL)
            .put("holdoutFingerprint", retestApproval?.holdoutFingerprint ?: report?.holdoutFingerprint ?: JSONObject.NULL)
            .put("strategyApproval", if (retestApproval?.session == com.scalper.bot.agents.TradingSession.ASIA || report?.session == com.scalper.bot.agents.TradingSession.ASIA) "paper_approved" else "live_approved")
            .put("sessionEvidence", sessionEvidence).put("evidenceFamilies", evidenceFamilies)
            .put("setupType", callerEvidence?.optString("setupType")?.takeIf { it.isNotBlank() }
                ?: if (report?.chosen?.spec?.family == "meanrev") "reversal" else "trend_continuation")
            .toString()
        OrderLedger.update(entry.clientOrderId) { it.copy(state = OrderState.SENT, route = "backend") }
        return try {
            val r = ApiClient.postJson("/api/orders", body, token)
            classifyBackendResponse(r.code, r.body)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (DirectExchange.definitelyNotSent(e)) BackendAttempt.NotSent("Backend unreachable: ${DirectExchange.describe(e)}")
            else BackendAttempt.Ambiguous("Backend request failed after sending (${DirectExchange.describe(e)}).")
        }
    }

    private suspend fun finishBackend(entry: LedgerEntry, a: BackendAttempt.Done, price: Double, ex: String): OrderResult {
        if (a.result.accepted) {
            orderFailures = 0
            resolve(entry, OrderState.CONFIRMED, "backend", a.result.exchangeOrderId, a.result.message, price)
            persistLifecycle(entry, closed = false)
            note("backend", "${VaultFormat.displayName(ex)} ${entry.symbol} ${entry.side} accepted via backend")
        } else {
            if (a.serverFailure) orderFailures++
            resolve(entry, OrderState.REJECTED, "backend", null, a.result.message, null)
            note("backend", "Rejected: ${a.result.message}")
        }
        return a.result
    }

    private suspend fun runDirect(entry: LedgerEntry, intent: OrderIntent, ex: String, price: Double, backendNote: String, device: Boolean = false): OrderResult {
        val venue = VaultFormat.displayName(ex)
        if (entry.strategyId != null && !device) {
            val message = "Automated live orders require backend session, strategy and risk validation; direct-exchange fallback is not permitted for agent orders."
            resolve(entry, OrderState.REJECTED, "direct-$ex", null, message, null)
            note("direct-$ex", message)
            return fail(message)
        }
        suspend fun reject(msg: String, countFailure: Boolean = false): OrderResult {
            if (countFailure) orderFailures++
            resolve(entry, OrderState.REJECTED, "direct-$ex", null, msg, null)
            note("direct-$ex", msg)
            return fail(msg)
        }
        if (!device && !TradingSettings.directFallback) return reject("$backendNote Direct fallback is switched off, so the order was not sent.")
        val creds = credentialsFor(ex)
            ?: return reject("$backendNote No $venue API keys are saved on this device (Assets > API vault), so there is no direct route.")
        val inst = InstrumentRepository.resolve(ex, intent.symbol)
            ?: return reject("$backendNote ${intent.symbol} contract rules are unavailable, so the order cannot be sized safely.")
        val verdict = AppGraph.riskGuardFor(TradingModeStore.LIVE).evaluate(intent)
        if (!verdict.allowed) return reject("Direct route blocked by the risk guard: ${verdict.reasons.joinToString(" ")}")

        // Automated device orders are checked against the real account, not only against this phone's ledger.
        if (device && entry.strategyId != null) {
            val held = try { direct.positions(ex, creds) } catch (c: CancellationException) { throw c } catch (_: Exception) { null }
            val notional = OrderMath.riskCappedNotional(intent.capitalUsd, intent.leverage, intent.slPercent, TradingSettings.risk.maxSingleOrderNotionalUsd)
            DeviceExposure.refusal(held, intent.symbol, notional, TradingSettings.risk, entry.strategyId.startsWith("FXBR:"))
                ?.let { return reject("$backendNote $it") }
        }

        OrderLedger.update(entry.clientOrderId) { it.copy(state = OrderState.SENT, route = "direct-$ex") }
        // On the device route the server's per-trade risk sizing is applied here instead.
        val cap = if (device) OrderMath.riskCappedNotional(intent.capitalUsd, intent.leverage, intent.slPercent, TradingSettings.risk.maxSingleOrderNotionalUsd) else null
        val order = DirectOrder(entry.clientOrderId, intent.symbol, intent.side, intent.capitalUsd, intent.leverage, intent.tpPercent, intent.slPercent, cap)
        val out = direct.place(ex, creds, order, inst, price)
        return when (out.status) {
            DirectStatus.ACCEPTED -> {
                orderFailures = 0
                resolve(entry, OrderState.CONFIRMED, "direct-$ex", out.exchangeOrderId, out.message, price)
                if (cap != null) OrderLedger.get(entry.clientOrderId)?.let { persistLifecycle(it, closed = false) }
                note("direct-$ex", "${intent.symbol} ${intent.side} accepted via direct $venue ($backendNote)")
                scope.launch { try { syncDirectOrders() } catch (e: CancellationException) { throw e } catch (_: Exception) { } }
                OrderResult(true, "live", if (device) "$venue order accepted from this device." else "$venue order accepted through the direct route because the backend was unavailable.", out.exchangeOrderId)
            }
            DirectStatus.AMBIGUOUS -> {
                orderFailures++
                resolve(entry, OrderState.AMBIGUOUS, "direct-$ex", null, out.message, price)
                note("direct-$ex", out.message)
                fail("${out.message} The order was NOT resubmitted; trading is paused until it is reconciled.")
            }
            DirectStatus.NOT_SENT -> reject("$backendNote ${out.message}", countFailure = true)
            DirectStatus.REJECTED -> reject(out.message, countFailure = !out.message.startsWith("Capital") && !out.message.startsWith("Order size") && !out.message.startsWith("Notional"))
        }
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Maintenance: reconcile, sync, safety

    /** Persist one exchange order lifecycle under its original entry session, even when it closes in another session. */
    private suspend fun persistLifecycle(entry: LedgerEntry, closed: Boolean) {
        val session = entry.entrySession ?: return
        if (session !in setOf("NEW_YORK", "LONDON", "ASIA") || entry.strategyId == null) return
        val token = AuthRepository.idToken() ?: return
        val trade = JSONObject()
            .put("tradeId", entry.clientOrderId)
            .put("entrySession", session)
            .put("entryTime", java.time.Instant.ofEpochMilli(entry.createdAt).toString())
            .put("exitSession", if (closed) SessionRuntime.current()?.name ?: "OUTSIDE_SESSION" else JSONObject.NULL)
            .put("exitTime", if (closed) java.time.Instant.now().toString() else JSONObject.NULL)
            .put("strategyId", entry.strategyId)
            .put("strategyVersion", entry.strategyVersion ?: entry.strategyId)
            .put("holdoutFingerprint", entry.holdoutFingerprint ?: JSONObject.NULL)
            .put("context", JSONObject().put("symbol", entry.symbol).put("exchange", entry.exchange)
                .put("side", entry.side).put("capitalUsd", entry.capitalUsd).put("leverage", entry.leverage)
                .put("entryPrice", entry.entryPrice ?: JSONObject.NULL).put("exchangeOrderId", entry.exchangeOrderId ?: JSONObject.NULL)
                .put("note", entry.note).put("exitPnl", "not_available_from_position_snapshot"))
        try {
            ApiClient.postJson("/api/critic", JSONObject().put("action", "lifecycle").put("session", session).put("trade", trade).toString(), token)
        } catch (c: CancellationException) { throw c } catch (_: Exception) { /* local order ledger remains available for retry/reconciliation */ }
    }

    // ---------------------------------------------------------------------------------------------------------------

    private suspend fun tick(full: Boolean) = maintenance.withLock {
        val now = System.currentTimeMillis()
        if (full || now - lastReconcileTry >= 10_000L) {
            lastReconcileTry = now
            reconcile()
            syncDirectOrders()
        }
        anyDirectReady = directReady("bitget")
        val usable = BackendConfig.isConfigured && BackendHealthMonitor.health.value.usable
        SafetyGate.evaluate(context(null, usable, anyDirectReady))
        publish()
    }

    private fun publish() {
        val live = OrderLedger.all().filter { it.mode == TradingModeStore.LIVE }
        _status.value = RouteStatus(
            lastRoute, lastDetail, lastAt, anyDirectReady, lastReconcileAt?.let { System.currentTimeMillis() - it },
            live.count { it.unresolved }, live.count { it.state == OrderState.CONFIRMED },
            live.count { it.route.startsWith("direct") && it.active }, OrderLedger.unsynced().size
        )
    }

    private fun strOrNull(j: JSONObject, key: String): String? = if (j.isNull(key) || !j.has(key)) null else j.optString(key).takeIf { it.isNotEmpty() }

    private suspend fun backendLookup(ex: String, e: LedgerEntry, token: String): OrderLookup = try {
        val r = ApiClient.get("/api/orders/status?exchange=$ex&symbol=${e.symbol}&clientOrderId=${e.clientOrderId}", token)
        val j = if (r.code == 200) JSONObject(r.body) else null
        when {
            j == null || !j.optBoolean("ok", false) -> OrderLookup.Unknown
            j.optBoolean("found", false) -> OrderLookup.Found(j.optString("status"), strOrNull(j, "exchangeOrderId"), if (j.isNull("avgPrice")) null else j.optDouble("avgPrice").takeIf { it > 0.0 })
            else -> OrderLookup.NotFound
        }
    } catch (c: CancellationException) { throw c } catch (_: Exception) { OrderLookup.Unknown }

    private suspend fun fetchPositions(ex: String, isDirect: Boolean, creds: VenueCredentials?, token: String?): List<ExchangePosition>? = try {
        if (isDirect) direct.positions(ex, creds!!)
        else {
            val r = ApiClient.get("/api/positions?exchange=$ex", token)
            if (r.code == 200) ExchangePositions.fromBackend(r.body) else null
        }
    } catch (c: CancellationException) { throw c } catch (_: Exception) { null }

    /**
     * Brings the ledger in line with the exchange: resolves orders of unknown outcome by client id, confirms that open
     * positions still carry exchange-side SL/TP, and closes ledger entries whose position is gone. Each route is checked
     * against the account that route traded on (backend account vs the device's own keys).
     */
    private suspend fun reconcile() {
        val now = System.currentTimeMillis()
        // An intent that never left the device (process died between begin and send) cannot have opened anything.
        OrderLedger.all().filter { it.mode == TradingModeStore.LIVE && it.state == OrderState.PENDING && it.route == "pending" && now - it.createdAt > 60_000L }
            .forEach { OrderLedger.update(it.clientOrderId) { e -> e.copy(state = OrderState.REJECTED, note = "Never sent (app restarted before submission)") } }

        val active = OrderLedger.all().filter { it.mode == TradingModeStore.LIVE && it.active }
        _livePositions.value = _livePositions.value.filterKeys { id -> active.any { it.clientOrderId == id } }
        if (active.isEmpty()) { lastReconcileAt = now; return }
        var allOk = true
        for ((key, list) in active.groupBy { it.exchange to it.route.startsWith("direct") }) {
            val (ex, isDirect) = key
            val creds = if (isDirect) credentialsFor(ex) else null
            val token = if (!isDirect) AuthRepository.idToken() else null
            val reachable = if (isDirect) creds != null else (token != null && BackendConfig.isConfigured && BackendHealthMonitor.health.value.usable)
            if (!reachable) { allOk = false; continue }

            for (e in list.filter { it.unresolved && it.route != "pending" }) {
                val lookup = if (isDirect) direct.lookupOrder(ex, creds!!, e.symbol, e.clientOrderId) else backendLookup(ex, e, token!!)
                when (lookup) {
                    is OrderLookup.Found -> {
                        val s = lookup.status.lowercase()
                        if (s.contains("cancel") || s.contains("reject") || s == "deactivated") {
                            resolve(e, OrderState.REJECTED, e.route, lookup.exchangeOrderId, "Exchange reports $s", null)
                        } else {
                            resolve(e, OrderState.CONFIRMED, e.route, lookup.exchangeOrderId, "Confirmed by reconciliation (${lookup.status})", lookup.avgPrice)
                        }
                    }
                    OrderLookup.NotFound ->
                        if (now - e.createdAt > 60_000L) resolve(e, OrderState.REJECTED, e.route, null, "Exchange has no record of this order", null)
                    OrderLookup.Unknown -> allOk = false
                }
            }

            val positions = fetchPositions(ex, isDirect, creds, token)
            if (positions == null) { allOk = false; continue }
            for (e in list.mapNotNull { OrderLedger.get(it.clientOrderId) }.filter { it.state == OrderState.CONFIRMED }) {
                val p = positions.firstOrNull { it.symbol == e.symbol && it.side == e.side }
                if (p != null) {
                    _livePositions.value = _livePositions.value + (e.clientOrderId to p)
                    LiquidationRisk.view(e.side, p.entryPrice.takeIf { it > 0.0 } ?: e.entryPrice ?: 0.0, p.notionalUsd / p.size.coerceAtLeast(1e-12), e.leverage, p.liquidationPrice)?.let { v ->
                        if (LiquidationRisk.shouldAlert(e.clientOrderId, v.level)) {
                            TelegramBridge.alert("LIQUIDATION RISK (Live): ${e.symbol} ${e.side} is ${(v.usedShare * 100).toInt()}% of the way to liquidation at ${LiquidationRisk.describe(v)}.")
                        }
                    }
                    managePositionOnExchange(e, p, now, isDirect, creds, token)
                } else if (now - e.createdAt > 15_000L) {
                    val closed = OrderLedger.update(e.clientOrderId) { it.copy(state = OrderState.CLOSED, note = "Position no longer open on the exchange (TP/SL or manual close). Realised PnL is not recorded here.") }
                    if (closed != null) persistLifecycle(closed, closed = true)
                    TelegramBridge.alert("LIVE POSITION CLOSED: ${e.symbol} ${e.side} is no longer open on the exchange.")
                    AgentActivityBus.operation(e.symbol, "LIVE POSITION CLOSED", "Exchange no longer reports this position; likely exchange TP/SL or manual close. Realized PnL is not inferred.", e.side)
                }
            }
        }
        if (allOk) lastReconcileAt = now
    }


    /**
     * One reconciliation pass over a confirmed Live position, in order: make sure the exchange holds a stop-loss, then
     * invalidation and maximum-holding-time exits, then the take-profit ladder, then the profit-only trailing stop.
     * Only a position whose stop the exchange has reported or accepted is marked protected.
     */
    private suspend fun managePositionOnExchange(e: LedgerEntry, p: ExchangePosition, now: Long, isDirect: Boolean, creds: VenueCredentials?, token: String?) {
        OrderLedger.update(e.clientOrderId) {
            it.copy(entryPrice = p.entryPrice.takeIf { px -> px > 0.0 } ?: it.entryPrice, initialSize = it.initialSize ?: p.size.takeIf { s -> s > 0.0 })
        }
        if (!EntryStopPolicy.ATTACH_STOP_LOSS_AT_ENTRY) {
            // Take-profit only by design: nothing to place or repair, and no position is closed for lacking a stop.
            if (!e.protectionVerified || e.stopFailures > 0) {
                OrderLedger.update(e.clientOrderId) { it.copy(protectionVerified = true, stopFailures = 0, note = "No loss-side stop by design; a net-profit stop follows once the price allows") }
            }
        } else if (p.stopLoss != null) {
            if (!e.protectionVerified || e.stopFailures > 0) {
                OrderLedger.update(e.clientOrderId) { it.copy(protectionVerified = true, stopFailures = 0, note = "Protected: exchange holds a stop-loss at ${p.stopLoss}") }
            }
        } else if (now - e.createdAt > STOP_CONFIRM_MS) {
            ensureStop(OrderLedger.get(e.clientOrderId) ?: e, p, isDirect, creds, token)
            return
        } else return
        val current = OrderLedger.get(e.clientOrderId) ?: return
        if (exitIfDue(current, p, now, isDirect, creds, token)) return
        if (p.entryPrice > 0.0 && !managePartial(current, p, isDirect, creds, token)) updateLiveTrailingStop(current, p, isDirect, creds, token)
        if (!EntryStopPolicy.ATTACH_STOP_LOSS_AT_ENTRY) manageProfitTpsl(OrderLedger.get(e.clientOrderId) ?: return, p, isDirect, creds, token)
    }

    /**
     * Keeps a net-profit take-profit on the exchange and, once the price is far enough, a net-profit stop. Returns what
     * could not be done, or null. Nothing is recorded as set unless the exchange accepted it.
     */
    private suspend fun manageProfitTpsl(entry: LedgerEntry, position: ExchangePosition, isDirect: Boolean, creds: VenueCredentials?, token: String?): String? {
        if (entry.exchange != "bitget" || entry.partialState == "closing") return null
        val entryPx = position.entryPrice.takeIf { it > 0.0 } ?: return "the entry price is not known"
        val instrument = InstrumentRepository.resolve(entry.exchange, entry.symbol) ?: return "instrument rules unavailable"
        val mark = MarketRepository.lastPrice(entry.symbol, entry.exchange) ?: return "no current price"
        val side = entry.side
        var failure: String? = null

        val target = NetProfitTpsl.takeProfitToPlace(side, entryPx, mark, position.takeProfit, entry.tpPrice, entry.wantedTpPrice, entry.tpPercent)
        if (target != null) {
            val rounded = OrderMath.roundToTick(target, instrument.tickSize)
            val (ok, detail) = sendTpsl(entry, "pos_profit", OrderMath.format(rounded, instrument.tickSize), isDirect, creds, token)
            if (ok) {
                OrderLedger.update(entry.clientOrderId) { it.copy(tpPrice = rounded) }
                AgentActivityBus.operation(entry.symbol, "TAKE-PROFIT SET", "Bitget accepted a take-profit at $rounded.", side)
            } else failure = "take-profit not set ($detail)"
        }

        // Automatic mode compares against the tighter of the two, so a stop tightened at Bitget is never loosened.
        val held = if (entry.wantedStopPrice != null) entry.trailingStopPrice ?: position.stopLoss
            else listOfNotNull(entry.trailingStopPrice, position.stopLoss).maxByOrNull { NetProfitTpsl.pct(side, entryPx, it) }
        val lock = if (entry.tpLevel > 0) TakeProfitLadder.lockStop(side, entryPx, entry.tpPercent, TradingSettings.takeProfitLevels, entry.tpLevel) else null
        val stop = NetProfitTpsl.stop(side, entryPx, mark, held, entry.wantedStopPrice, lock)
        if (stop != null && NetProfitTpsl.pct(side, entryPx, stop) > TakeProfitLadder.ROUND_TRIP_PCT) {
            val rounded = OrderMath.roundToTick(stop, instrument.tickSize)
            val behindMark = if (side == "SHORT") rounded > mark else rounded < mark
            if (behindMark && (held == null || !NetProfitTpsl.near(held, rounded))) {
                val (ok, detail) = sendTpsl(entry, "pos_loss", OrderMath.format(rounded, instrument.tickSize), isDirect, creds, token)
                if (ok) {
                    OrderLedger.update(entry.clientOrderId) { it.copy(trailingStopPrice = rounded, note = "Net-profit stop on Bitget at $rounded") }
                    AgentActivityBus.operation(entry.symbol, "PROFIT STOP SET", "Bitget accepted a stop at $rounded, on the net-profit side of the entry.", side)
                    TelegramBridge.alert("${entry.symbol} $side: net-profit stop set at $rounded.")
                } else failure = "stop not set ($detail)"
            }
        }
        failure?.let { why ->
            val note = "TP/SL: $why".take(200)
            if (OrderLedger.get(entry.clientOrderId)?.note != note) {
                OrderLedger.update(entry.clientOrderId) { it.copy(note = note) }
                AgentActivityBus.operation(entry.symbol, "TP/SL FAILED", why, side)
            }
        }
        return failure
    }

    private suspend fun sendTpsl(entry: LedgerEntry, planType: String, price: String, isDirect: Boolean, creds: VenueCredentials?, token: String?): Pair<Boolean, String> {
        if (isDirect) {
            if (creds == null) return false to "no device API keys"
            val r = direct.setPositionTpsl(creds, entry.symbol, entry.side, planType, price)
            return (r.status == DirectStatus.ACCEPTED) to r.message
        }
        if (token == null) return false to "not signed in"
        return try {
            val body = JSONObject().put("exchange", entry.exchange).put("symbol", entry.symbol).put("side", entry.side)
                .put("planType", planType).put("triggerPrice", price).toString()
            val r = ApiClient.postJson("/api/positions/set-tpsl", body, token)
            val j = try { JSONObject(r.body) } catch (_: Exception) { null }
            (r.code in 200..299 && j?.optBoolean("ok", false) == true) to j?.optString("error").orEmpty().ifEmpty { "HTTP ${r.code}" }
        } catch (c: CancellationException) { throw c } catch (e: Exception) { false to DirectExchange.describe(e) }
    }

    /**
     * The TP/SL editor for a Live position. Null [tp] keeps the take-profit; null [stop] makes the stop automatic.
     * The choice covers every order Bitget holds in the same position.
     */
    suspend fun setLiveTpsl(clientOrderId: String, tp: Double?, stop: Double?): ManualClose =
        scope.async { maintenance.withLock { setLiveTpslLocked(clientOrderId, tp, stop) } }.await()

    private suspend fun setLiveTpslLocked(clientOrderId: String, tp: Double?, stop: Double?): ManualClose {
        val entry = OrderLedger.get(clientOrderId)
        ManualClosePolicy.refusal(entry, null, System.currentTimeMillis())?.let { return ManualClose(false, it) }
        val open = entry!!
        val isDirect = open.route.startsWith("direct")
        val creds = if (isDirect) credentialsFor(open.exchange) else null
        val token = if (!isDirect) AuthRepository.idToken() else null
        val position = fetchPositions(open.exchange, isDirect, creds, token)
            ?.firstOrNull { it.symbol == open.symbol && it.side == open.side }
            ?: return ManualClose(false, "Bitget's position could not be read; nothing was changed.")
        val instrument = InstrumentRepository.resolve(open.exchange, open.symbol) ?: return ManualClose(false, "Instrument rules unavailable; nothing was changed.")
        val mark = MarketRepository.lastPrice(open.symbol, open.exchange) ?: return ManualClose(false, "No current price; nothing was changed.")
        val newTp = tp?.let { OrderMath.roundToTick(it, instrument.tickSize) }
        val newStop = stop?.let { OrderMath.roundToTick(it, instrument.tickSize) }
        NetProfitTpsl.refusal(open.side, position.entryPrice, mark, newTp, newStop, position.takeProfit ?: open.tpPrice)
            ?.let { return ManualClose(false, it) }
        val siblings = OrderLedger.openLive().filter {
            it.symbol == open.symbol && it.side == open.side && it.route.startsWith("direct") == isDirect
        }
        siblings.forEach { s ->
            OrderLedger.update(s.clientOrderId) {
                it.copy(
                    wantedTpPrice = newTp ?: it.wantedTpPrice, wantedStopPrice = newStop,
                    tpPercent = if (newTp == null) it.tpPercent else NetProfitTpsl.pct(open.side, position.entryPrice, newTp)
                )
            }
        }
        val failure = manageProfitTpsl(OrderLedger.get(clientOrderId) ?: open, position, isDirect, creds, token)
        val done = OrderLedger.get(clientOrderId) ?: open
        // The exchange holds one TP and one stop per position, so the other orders in it share what was accepted.
        siblings.filter { it.clientOrderId != clientOrderId }.forEach { s ->
            OrderLedger.update(s.clientOrderId) { it.copy(tpPrice = done.tpPrice, trailingStopPrice = done.trailingStopPrice) }
        }
        if (failure != null) return ManualClose(false, "Saved, but Bitget did not take it: $failure. The app will try again.")
        val waiting = newStop != null && done.trailingStopPrice?.let { NetProfitTpsl.near(it, newStop) } != true
        return ManualClose(true, if (waiting) "Saved. The stop goes to Bitget once the price passes it, while the app is running." else "TP/SL updated.")
    }

    /** Places the missing structural stop. If the exchange refuses it repeatedly, the unprotected position is closed. */
    private suspend fun ensureStop(entry: LedgerEntry, position: ExchangePosition, isDirect: Boolean, creds: VenueCredentials?, token: String?) {
        if (!EntryStopPolicy.ATTACH_STOP_LOSS_AT_ENTRY) return
        val instrument = InstrumentRepository.resolve(entry.exchange, entry.symbol) ?: return
        val entryPx = position.entryPrice.takeIf { it > 0.0 } ?: entry.entryPrice ?: return
        val raw = EntryStopPolicy.referenceStop(entry.side, entryPx, entry.slPercent) ?: return
        val stop = OrderMath.roundToTick(raw, instrument.tickSize)
        if (moveStop(entry, position, stop, isDirect, creds, token, protective = true)) {
            OrderLedger.update(entry.clientOrderId) { it.copy(protectionVerified = true, stopFailures = 0, note = "Protected: stop-loss placed at $stop") }
            AgentActivityBus.operation(entry.symbol, "STOP-LOSS PLACED", "Exchange accepted a protective stop at $stop.", entry.side)
            return
        }
        val failures = entry.stopFailures + 1
        OrderLedger.update(entry.clientOrderId) { it.copy(protectionVerified = false, stopFailures = failures, note = "NOT PROTECTED: stop-loss was not accepted ($failures)") }
        TelegramBridge.alert("UNPROTECTED POSITION: ${entry.symbol} ${entry.side} has no exchange stop-loss (attempt $failures).")
        if (failures >= MAX_STOP_FAILURES) closeAll(entry, position, "no stop-loss could be placed", isDirect, creds, token)
    }

    /** Invalidation (closed 15m candle back through the setup level) and maximum holding time (only when in profit). */
    private suspend fun exitIfDue(entry: LedgerEntry, position: ExchangePosition, now: Long, isDirect: Boolean, creds: VenueCredentials?, token: String?): Boolean {
        if (entry.partialState == "pending" || entry.partialState == "closing") return false
        // A close through the setup level is a discretionary stop-loss, so it is off together with the exchange stop.
        val level = if (EntryStopPolicy.ATTACH_STOP_LOSS_AT_ENTRY) entry.invalidationPrice else null
        if (level != null) {
            val bar = MarketRepository.klines(entry.symbol, entry.exchange, "15m", 4)
                .lastOrNull { it.t + 15 * 60_000L <= now && it.t >= entry.createdAt }
            if (bar != null && TakeProfitLadder.invalidated(entry.side, bar.c, level)) {
                return closeAll(entry, position, "setup invalidated (15m close ${bar.c} through $level)", isDirect, creds, token)
            }
        }
        val maxHold = TakeProfitLadder.maxHoldMs(entry.strategyId) ?: return false
        val mark = MarketRepository.lastPrice(entry.symbol, entry.exchange) ?: return false
        val entryPx = position.entryPrice.takeIf { it > 0.0 } ?: return false
        val movePct = (if (entry.side == "SHORT") -1.0 else 1.0) * (mark / entryPx - 1.0) * 100.0
        if (!TakeProfitLadder.timeExitDue(entry.createdAt, now, maxHold, movePct)) return false
        return closeAll(entry, position, "maximum holding time reached in profit", isDirect, creds, token)
    }

    /**
     * The Close trade button: reads the size the exchange holds right now and market-closes it, reduce-only, on the
     * account that opened it. It is not blocked by the safety gate or the Auto switch, since it only reduces risk.
     * Runs in the router's own scope, so leaving the screen cannot cancel a close halfway.
     */
    suspend fun closeLiveManually(clientOrderId: String): ManualClose {
        val result = scope.async { maintenance.withLock { closeLiveLocked(clientOrderId) } }.await()
        if (result.accepted) scope.launch { delay(2_000L); tick(full = true) }
        return result
    }

    private suspend fun closeLiveLocked(clientOrderId: String): ManualClose {
        val entry = OrderLedger.get(clientOrderId)
        ManualClosePolicy.refusal(entry, closeSentAt[clientOrderId], System.currentTimeMillis())?.let { return ManualClose(false, it) }
        val open = entry!!
        // The position lives on the account that opened it, so the other route is never used as a fallback.
        val isDirect = open.route.startsWith("direct")
        val creds = if (isDirect) credentialsFor(open.exchange) else null
        val token = if (!isDirect) AuthRepository.idToken() else null
        if (isDirect && creds == null) return ManualClose(false, "Close not sent: this position was opened with the phone's Bitget keys and they are not available.")
        if (!isDirect && (token == null || !BackendConfig.isConfigured)) return ManualClose(false, "Close not sent: sign in so the server that opened this position can close it.")
        val positions = fetchPositions(open.exchange, isDirect, creds, token)
            ?: return ManualClose(false, "Close not sent: Bitget's open positions could not be read. Try again, or close it on Bitget.")
        val position = positions.firstOrNull { it.symbol == open.symbol && it.side == open.side }
        if (position == null) {
            scope.launch { tick(full = true) }
            return ManualClose(false, "Bitget no longer reports this position; nothing was sent.")
        }
        val (status, detail) = sendFullClose(open, position, "closed manually", isDirect, creds, token, retried = false)
        return when (status) {
            DirectStatus.ACCEPTED -> ManualClose(true, "Bitget accepted the close. The position leaves this page once Bitget no longer reports it.")
            DirectStatus.AMBIGUOUS -> ManualClose(false, "Close outcome unknown ($detail). Check the position on Bitget before trying again.")
            DirectStatus.REJECTED -> ManualClose(false, "Close refused ($detail). The position is still open.")
            DirectStatus.NOT_SENT -> ManualClose(false, "Close not sent ($detail). The position is still open.")
        }
    }

    /** Market-closes the whole remaining position. Sent at most once while its outcome is unknown. */
    private suspend fun closeAll(entry: LedgerEntry, position: ExchangePosition, why: String, isDirect: Boolean, creds: VenueCredentials?, token: String?): Boolean =
        sendFullClose(entry, position, why, isDirect, creds, token, retried = true).first != DirectStatus.NOT_SENT

    /** [retried] says whether reconciliation will try again by itself after a failure. */
    private suspend fun sendFullClose(
        entry: LedgerEntry, position: ExchangePosition, why: String, isDirect: Boolean, creds: VenueCredentials?, token: String?, retried: Boolean
    ): Pair<DirectStatus, String> {
        if (entry.exchange != "bitget") return DirectStatus.NOT_SENT to "only Bitget positions can be closed"
        val instrument = InstrumentRepository.resolve(entry.exchange, entry.symbol)
            ?: return DirectStatus.NOT_SENT to "instrument rules unavailable"
        val size = OrderMath.format(position.size, instrument.qtyStep)
        val before = entry.partialState
        OrderLedger.update(entry.clientOrderId) { it.copy(partialState = "closing") }
        val clientOid = "x${System.currentTimeMillis() % 100_000}-" + entry.clientOrderId.take(36)
        closeSentAt[entry.clientOrderId] = System.currentTimeMillis()
        val (status, detail) = sendClose(entry, size, clientOid, true, isDirect, creds, token)
        if (status == DirectStatus.REJECTED || status == DirectStatus.NOT_SENT) closeSentAt.remove(entry.clientOrderId)
        val note = when (status) {
            DirectStatus.ACCEPTED -> "Position closed: $why."
            DirectStatus.AMBIGUOUS -> "Close outcome unknown ($detail); check the position. Reason: $why."
            else -> "Close failed ($detail)" + (if (retried) "; will retry" else "; the position is still open") + ". Reason: $why."
        }
        if (status == DirectStatus.REJECTED || status == DirectStatus.NOT_SENT) OrderLedger.update(entry.clientOrderId) { it.copy(partialState = before) }
        OrderLedger.update(entry.clientOrderId) { it.copy(note = note.take(200)) }
        AgentActivityBus.operation(entry.symbol, "LIVE EXIT", note, entry.side)
        TelegramBridge.alert("${entry.symbol} ${entry.side}: $note")
        return status to detail
    }

    private suspend fun sendClose(
        entry: LedgerEntry, size: String, clientOid: String, full: Boolean, isDirect: Boolean, creds: VenueCredentials?, token: String?
    ): Pair<DirectStatus, String> {
        if (isDirect) {
            if (creds == null) return DirectStatus.NOT_SENT to "no device API keys"
            val r = direct.closePartial(creds, entry.symbol, entry.side, size, clientOid)
            return r.status to r.message
        }
        if (token == null) return DirectStatus.NOT_SENT to "not signed in"
        return try {
            val body = JSONObject().put("exchange", entry.exchange).put("symbol", entry.symbol).put("side", entry.side)
                .put("size", size).put("clientOrderId", clientOid).put("full", full).toString()
            val r = ApiClient.postJson("/api/positions/partial-close", body, token)
            val j = try { JSONObject(r.body) } catch (_: Exception) { null }
            val status = when {
                j != null && j.optBoolean("ok", false) -> DirectStatus.ACCEPTED
                j != null && r.code in 400..499 -> DirectStatus.REJECTED
                else -> DirectStatus.AMBIGUOUS
            }
            status to j?.optString("error").orEmpty().ifEmpty { "HTTP ${r.code}" }
        } catch (c: CancellationException) { throw c } catch (e: Exception) {
            (if (DirectExchange.definitelyNotSent(e)) DirectStatus.NOT_SENT else DirectStatus.AMBIGUOUS) to DirectExchange.describe(e)
        }
    }

    /**
     * Runs on the router's background reconciliation cadence for every confirmed live position.
     * High-water and tightened stop are persisted in OrderLedger; exchange remains the authoritative stop executor.
     */
    private suspend fun updateLiveTrailingStop(
        entry: LedgerEntry,
        position: ExchangePosition,
        isDirect: Boolean,
        creds: VenueCredentials?,
        token: String?
    ) {
        if (!EntryStopPolicy.ATTACH_STOP_LOSS_AT_ENTRY) return
        val mark = MarketRepository.lastPrice(entry.symbol, entry.exchange) ?: return
        val bars = MarketRepository.klines(entry.symbol, entry.exchange, "5m", 32)
            .map { MarketCandle(it.t, it.o, it.h, it.l, it.c, it.v) }
        if (bars.size < 16) return
        val ranges = bars.takeLast(15).zipWithNext().map { (a, b) ->
            maxOf(b.high - b.low, kotlin.math.abs(b.high - a.close), kotlin.math.abs(b.low - a.close))
        }.filter { it.isFinite() && it > 0.0 }
        val atr = ranges.average().takeIf { it.isFinite() && it > 0.0 } ?: return
        val initialRisk = (entry.entryPrice ?: position.entryPrice) * entry.slPercent / 100.0
        if (initialRisk <= 0.0) return
        val oldBest = entry.trailingBestPrice ?: mark
        val entryPx = entry.entryPrice ?: position.entryPrice
        // The entry stop is the trailing profit stop-loss: it starts at the structural distance and only ever tightens.
        val referenceStop = EntryStopPolicy.referenceStop(entry.side, entryPx, entry.slPercent) ?: return
        val oldStop = entry.trailingStopPrice ?: position.stopLoss ?: referenceStop
        val previous = TrailingStopState(
            stopPrice = oldStop,
            bestPrice = oldBest,
            activated = entry.trailingActivated,
            breakEvenLocked = entry.trailingBreakEvenLocked,
            stage = if (entry.trailingActivated) "ATR_STRUCTURE_TRAILING" else "INITIAL",
            favorableR = 0.0,
            initialRiskDistance = initialRisk
        )
        val next = IntelligentTrailingStop.update(
            TrailingStopInput(entry.side, entryPx, mark, position.stopLoss ?: oldStop, atr, bars),
            previous
        ) ?: return
        val long = entry.side == "LONG"
        val instrument = InstrumentRepository.resolve(entry.exchange, entry.symbol) ?: return
        val tickUnits = next.stopPrice / instrument.tickSize
        val roundedStop = (if (long) kotlin.math.ceil(tickUnits) else kotlin.math.floor(tickUnits)) * instrument.tickSize
        if (!roundedStop.isFinite() || roundedStop <= 0.0 || (long && roundedStop >= mark) || (!long && roundedStop <= mark)) return
        // Without an exchange stop the first one placed must already lock profit (the protective path restores a missing
        // structural stop separately); an existing stop may be tightened anywhere behind the mark.
        val placeable = position.stopLoss != null || entry.trailingStopPrice != null || EntryStopPolicy.isProfitLock(entry.side, entryPx, roundedStop)
        val effectiveExchangeStop = if (long) maxOf(position.stopLoss ?: 0.0, entry.trailingStopPrice ?: 0.0)
            else minOf(position.stopLoss ?: Double.POSITIVE_INFINITY, entry.trailingStopPrice ?: Double.POSITIVE_INFINITY)
        val tightensExchangeStop = if (long) roundedStop > effectiveExchangeStop else roundedStop < effectiveExchangeStop
        val bestImproved = if (long) next.bestPrice > oldBest else next.bestPrice < oldBest
        if (!tightensExchangeStop || !placeable) {
            if (bestImproved || next.breakEvenLocked != entry.trailingBreakEvenLocked || next.activated != entry.trailingActivated) {
                OrderLedger.update(entry.clientOrderId) { it.copy(trailingBestPrice = next.bestPrice, trailingStopPrice = entry.trailingStopPrice, trailingActivated = next.activated, trailingBreakEvenLocked = next.breakEvenLocked) }
            }
            return
        }
        val updated = moveStop(entry, position, roundedStop, isDirect, creds, token)
        if (updated) {
            OrderLedger.update(entry.clientOrderId) {
                it.copy(trailingBestPrice = next.bestPrice, trailingStopPrice = roundedStop, trailingActivated = next.activated, trailingBreakEvenLocked = next.breakEvenLocked,
                    note = (if (EntryStopPolicy.isProfitLock(entry.side, entryPx, roundedStop)) "Trailing profit SL locked profit at " else "Trailing SL tightened (risk reduced) to ") + roundedStop)
            }
            AgentActivityBus.operation(entry.symbol, "LIVE TRAILING STOP", next.stage + "; exchange-side stop tightened to " + next.stopPrice +
                "; favorable excursion=" + String.format(java.util.Locale.US, "%.2f", next.favorableR) + "R.", entry.side)
        } else {
            // Do not mark the stop as updated locally when the exchange rejected or could not confirm the amendment.
            AgentActivityBus.operation(entry.symbol, "TRAILING UPDATE FAILED", "Exchange-side stop amendment was not confirmed; previous exchange stop remains authoritative.", entry.side)
        }
    }

    /** Moves the exchange-side stop on whichever account carries the position. True only when the exchange confirmed it. */
    private suspend fun moveStop(
        entry: LedgerEntry, position: ExchangePosition, stopPrice: Double, isDirect: Boolean, creds: VenueCredentials?, token: String?,
        protective: Boolean = false
    ): Boolean {
        if (!EntryStopPolicy.ATTACH_STOP_LOSS_AT_ENTRY) return false
        if (isDirect) return creds != null && direct.amendStopLoss(entry.exchange, creds, position, stopPrice)
        if (token == null) return false
        return try {
            val body = JSONObject().put("exchange", entry.exchange).put("symbol", entry.symbol)
                .put("side", entry.side).put("stopLoss", stopPrice).put("protective", protective).toString()
            val response = ApiClient.postJson("/api/positions/trailing-stop", body, token)
            response.code in 200..299 && JSONObject(response.body).optBoolean("ok", false)
        } catch (c: CancellationException) { throw c } catch (_: Exception) { false }
    }

    private fun setPartial(entry: LedgerEntry, state: String?, note: String) {
        OrderLedger.update(entry.clientOrderId) { it.copy(partialState = state, note = note.take(200)) }
        AgentActivityBus.operation(entry.symbol, "LIVE PARTIAL EXIT", note, entry.side)
        TelegramBridge.alert("${entry.symbol} ${entry.side}: $note")
    }

    /**
     * Take-profit ladder: closes one equal share at each of TP1..TPn-1, then locks profit with the stop. The exchange
     * take-profit closes what is left at the last level. Each close is sent at most once.
     * Returns true when it acted, so the trailing stop waits for the next pass and a fresh position reading.
     */
    private suspend fun managePartial(entry: LedgerEntry, position: ExchangePosition, isDirect: Boolean, creds: VenueCredentials?, token: String?): Boolean {
        if (entry.exchange != "bitget") return false
        val instrument = InstrumentRepository.resolve(entry.exchange, entry.symbol) ?: return false
        val levels = TradingSettings.takeProfitLevels
        if (entry.partialState == "stop") {
            if (!EntryStopPolicy.ATTACH_STOP_LOSS_AT_ENTRY) {
                setPartial(entry, "done", "TP${entry.tpLevel}: take-profit level booked; no stop is placed (stop-losses are off).")
                return true
            }
            val raw = TakeProfitLadder.lockStop(entry.side, position.entryPrice, entry.tpPercent, levels.coerceAtLeast(2), entry.tpLevel)
            val stop = OrderMath.roundToTick(raw, instrument.tickSize)
            val held = position.stopLoss
            val already = held != null && if (entry.side == "LONG") held >= stop else held <= stop
            if (already || moveStop(entry, position, stop, isDirect, creds, token)) {
                setPartial(entry, "done", "TP${entry.tpLevel}: stop locked in profit at $stop.")
                return true
            }
            return false
        }
        if ((entry.partialState != null && entry.partialState != "done") || !TradingSettings.livePartials) return false
        val mark = MarketRepository.lastPrice(entry.symbol, entry.exchange) ?: return false
        val movePct = (if (entry.side == "SHORT") -1.0 else 1.0) * (mark / position.entryPrice - 1.0) * 100.0
        val level = TakeProfitLadder.due(movePct, entry.tpPercent, levels, entry.tpLevel) ?: return false
        val qty = TakeProfitLadder.quantity(entry.initialSize ?: position.size, position.size, levels, instrument.qtyStep, instrument.minQty) ?: return false
        val size = OrderMath.format(qty, instrument.qtyStep)
        val clientOid = "p$level-" + entry.clientOrderId.take(36)
        // Recorded before sending, so a crash or lost answer can never send a second close.
        OrderLedger.update(entry.clientOrderId) { it.copy(partialState = "pending") }
        val (outcome, detail) = sendClose(entry, size, clientOid, false, isDirect, creds, token)
        when (outcome) {
            DirectStatus.ACCEPTED -> {
                OrderLedger.update(entry.clientOrderId) { it.copy(tpLevel = level) }
                setPartial(entry, "stop", "TP$level of $levels: $size closed.")
            }
            DirectStatus.REJECTED -> setPartial(entry, "failed", "TP$level close refused ($detail); the rest keeps its stop and target.")
            DirectStatus.NOT_SENT -> OrderLedger.update(entry.clientOrderId) { it.copy(partialState = entry.partialState) }
            DirectStatus.AMBIGUOUS -> setPartial(entry, "pending", "TP$level close outcome unknown ($detail); it will not be re-sent. Check the position size.")
        }
        return outcome != DirectStatus.NOT_SENT
    }

    /** Reports orders executed directly (while the backend was down) to /api/ledger/sync so the audit trail stays complete. */
    private suspend fun syncDirectOrders() {
        val pending = OrderLedger.unsynced()
        if (pending.isEmpty() || !BackendConfig.isConfigured || !BackendHealthMonitor.health.value.usable) return
        val token = AuthRepository.idToken() ?: return
        for (chunk in pending.chunked(50)) {
            val arr = JSONArray()
            chunk.forEach { e ->
                arr.put(JSONObject().put("clientOrderId", e.clientOrderId).put("exchange", e.exchange).put("symbol", e.symbol).put("side", e.side)
                    .put("capitalUsd", e.capitalUsd).put("leverage", e.leverage).put("tpPercent", e.tpPercent).put("slPercent", e.slPercent)
                    .put("exchangeOrderId", e.exchangeOrderId ?: JSONObject.NULL).put("route", e.route).put("status", "accepted"))
            }
            try {
                val r = ApiClient.postJson("/api/ledger/sync", JSONObject().put("orders", arr).toString(), token)
                if (r.code in 200..299 && JSONObject(r.body).optBoolean("ok", false)) {
                    chunk.forEach { e -> OrderLedger.update(e.clientOrderId) { it.copy(synced = true) } }
                }
            } catch (c: CancellationException) { throw c } catch (_: Exception) { /* retried on the next tick */ }
        }
    }
}
