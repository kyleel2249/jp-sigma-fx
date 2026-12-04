package com.scalper.bot.trading

import android.content.Context
import com.scalper.bot.AppGraph
import com.scalper.bot.agents.AgentActivityBus
import com.scalper.bot.agents.CycleReport
import com.scalper.bot.agents.AgentCycleRunner
import com.scalper.bot.agents.SessionRuntime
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
sealed interface BackendAttempt {
    /** The backend itself answered (accepted or refused). Never fall back after this. */
    data class Done(val result: OrderResult, val serverFailure: Boolean) : BackendAttempt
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
            "bybit_credentials_not_configured", "bitget_credentials_not_configured",
            "bybit_base_url_not_configured", "invalid_bybit_base_url", "untrusted_bybit_base_url",
            "no_price_for_sizing", "bybit_ticker_unavailable", "bitget_ticker_unavailable",
            "bybit_contract_unavailable_or_not_trading", "bybit_contract_size_rules_invalid",
            "bybit_contract_leverage_limit_exceeded", "bybit_order_size_outside_contract_limits",
            "bybit_tp_sl_below_tick_resolution", "bitget_contract_unavailable_or_not_trading",
            "bitget_contract_leverage_limit_exceeded", "bitget_contract_size_rules_invalid",
            "bitget_order_size_outside_contract_limits", "bitget_contract_price_rules_invalid"
        )
        if (error in definitelyNotSent || error.startsWith("bybit_leverage_rejected:") ||
            error.startsWith("bitget_leverage_rejected:")) {
            return BackendAttempt.NotSent("Backend confirmed the order was not submitted: $error")
        }
        if (error == "bybit_positions_unavailable" || error == "bitget_positions_unavailable" ||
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
 * Sends live orders through the backend while it is healthy and switches to signed direct Bybit/Bitget execution when it
 * is not. The same client order id travels on both routes. Every order passes the independent [SafetyGate] and a durable
 * [OrderLedger] first. A request whose outcome is unknown is never resubmitted; it is reconciled by client order id.
 * A background loop reconciles positions and orders, re-checks safety and syncs direct trades back after a reconnect.
 */
object ExecutionRouter {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private const val MAKER_WAIT_MS = 4_000L
    private val direct = DirectExchange(makerWaitMs = { if (TradingSettings.makerFirst) MAKER_WAIT_MS else 0L })
    private val maintenance = Mutex()
    private val _status = MutableStateFlow(RouteStatus())
    val status: StateFlow<RouteStatus> = _status.asStateFlow()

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
            unresolvedOrders = OrderLedger.unresolved().size, unprotectedPositions = live.count { !it.protectionVerified },
            reconcileAgeMs = lastReconcileAt?.let { now - it }, hasLivePositions = live.isNotEmpty(),
            consecutiveOrderFailures = orderFailures
        )
    }

    private fun resolve(entry: LedgerEntry, state: OrderState, route: String, id: String?, note: String, price: Double?, protectedNow: Boolean = false) {
        OrderLedger.update(entry.clientOrderId) {
            it.copy(state = state, route = route, exchangeOrderId = id ?: it.exchangeOrderId, entryPrice = price ?: it.entryPrice, note = note.take(200), protectionVerified = protectedNow)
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
    suspend fun executeLive(intent: OrderIntent, requestedClientId: String? = null, botName: String = "", strategyId: String? = null): OrderResult {
        val ex = intent.broker.trim().lowercase()
        if (ex != "bybit" && ex != "bitget") {
            return fail("${intent.broker} live execution is not available: only Bybit and Bitget can be traded live.")
        }
        val price = MarketRepository.lastPrice(intent.symbol, ex) ?: return fail("No live price for ${intent.symbol}; order not sent.")
        var approvedReport: CycleReport? = null
        val goldApproval = if (strategyId?.startsWith("GOLD:") == true) GoldSessionApprovals.take(intent.symbol) else null
        if (strategyId?.startsWith("GOLD:") == true && (goldApproval == null || !goldApproval.gate.allowed || goldApproval.session != SessionRuntime.current())) {
            return fail("Gold agent order rejected: no fresh session-approved Gold evidence is attached.")
        }
        if (strategyId != null && !strategyId.startsWith("GOLD:")) {
            var report = AppGraph.hub.lastReport
            val current = SessionRuntime.current()
            val alreadyApproved = report?.decision == com.scalper.bot.agents.CycleDecision.TRADE &&
                report.intent?.symbol == intent.symbol && report.side == intent.side &&
                report.sessionGate?.allowed == true && report.session == current && report.strategyVersion == strategyId &&
                System.currentTimeMillis() - report.atMs in 0..30_000L
            if (!alreadyApproved) {
                report = AgentCycleRunner.run(intent.symbol, ex, intent.capitalUsd, intent.leverage, strategyId, interval = "15m")
            }
            if (report?.strategyVersion != strategyId) {
                return fail("Automated order rejected: the approved 15m agent strategy version does not match the strategy attached to this order.")
            }
            if (report?.decision != com.scalper.bot.agents.CycleDecision.TRADE || report.intent?.symbol != intent.symbol ||
                report.side != intent.side || report.sessionGate?.allowed != true || report.session != current) {
                return fail("Automated live order blocked: the central session strategy cycle did not approve this exact symbol, side and session.")
            }
            if (report.session == com.scalper.bot.agents.TradingSession.ASIA) return fail("Asia session is paper-only.")
            AppGraph.hub.lastReport = report
            approvedReport = report
        }
        val backendUsable = BackendConfig.isConfigured && BackendHealthMonitor.health.value.usable
        val verdict = SafetyGate.evaluate(context(intent, backendUsable, directReady(ex)))
        if (!verdict.allowed) return fail("Blocked by the safety gate: ${verdict.reasons.joinToString("; ")}")

        val entry = when (val begin = OrderLedger.begin(
            intent.symbol, ex, intent.side, intent.capitalUsd, intent.leverage, intent.tpPercent, intent.slPercent,
            TradingModeStore.LIVE, botName, strategyId,
            entrySession = approvedReport?.session?.name ?: goldApproval?.session?.name,
            strategyVersion = approvedReport?.strategyVersion ?: goldApproval?.strategyVersion ?: strategyId,
            holdoutFingerprint = approvedReport?.holdoutFingerprint ?: goldApproval?.holdoutFingerprint
        )) {
            is BeginResult.Allowed -> begin.entry
            is BeginResult.Duplicate -> return fail(begin.reason)
        }

        var backendNote = ""
        if (backendUsable) {
            when (val attempt = tryBackend(entry, intent, ex, strategyId, goldApproval)) {
                is BackendAttempt.Done -> return finishBackend(entry, attempt, price, ex)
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
        if (strategyId != null) {
            val msg = "Automated live orders require the backend online for server-side session validation; direct fallback is blocked."
            resolve(entry, OrderState.REJECTED, "backend", null, msg, null)
            return fail(msg)
        }
        return runDirect(entry, intent, ex, price, backendNote)
    }

    private suspend fun tryBackend(entry: LedgerEntry, intent: OrderIntent, ex: String, strategyId: String?, goldApproval: GoldSessionApproval? = null): BackendAttempt {
        val token = AuthRepository.idToken() ?: return BackendAttempt.NotSent("Not signed in to the backend.", backendFault = false)
        val report = if (goldApproval == null) AppGraph.hub.lastReport else null
        val x = goldApproval?.gate?.evidence ?: report?.sessionGate?.evidence
        val direction = intent.side.lowercase()
        fun family(name: String, confirmed: Boolean, group: String) =
            JSONObject().put("confirmed", confirmed).put("signals", org.json.JSONArray().put(JSONObject().put("name", name).put("correlationGroup", group).put("direction", direction)))
        val evidenceFamilies = JSONObject()
            .put("market_structure", family("15m structure and bias", x?.bias != null, "structure"))
            .put("liquidity_behaviour", family("liquidity sweep and reclaim", x?.sweep == true && x.reclaim, "liquidity"))
            .put("momentum_volume", family("displacement and FVG", x?.displacement == true && x.fvg, "momentum"))
            .put("order_flow", family("CVD and tape aggression", x?.cvdConfirmed == true && x.tapeAggressionConfirmed, "orderflow"))
            .put("execution_conditions", family("spread and slippage", x?.spreadBps != null && x.expectedSlippageBps != null, "execution"))
            .put("risk_market_regime", family("session risk and regime", goldApproval?.gate?.allowed == true || report?.sessionGate?.allowed == true, "risk"))
        val sessionEvidence = JSONObject()
        if (x != null) {
            sessionEvidence.put("structure15m", x.bias != null).put("bias", x.bias ?: JSONObject.NULL).put("direction", intent.side.lowercase())
            sessionEvidence.put("liquiditySweep", x.sweep).put("reclaim", x.reclaim).put("displacement", x.displacement)
            sessionEvidence.put("fvgConfirmed", x.fvg).put("retestConfirmed", x.retest)
            sessionEvidence.put("rangeRegime", x.rangeRegime).put("vwapMeanReversion", x.vwapMeanReversion)
            sessionEvidence.put("liquidityRejection", x.liquidityRejection).put("cvdConfirmed", x.cvdConfirmed)
            sessionEvidence.put("tapeAggressionConfirmed", x.tapeAggressionConfirmed)
            sessionEvidence.put("spreadBps", x.spreadBps ?: JSONObject.NULL).put("expectedSlippageBps", x.expectedSlippageBps ?: JSONObject.NULL)
            sessionEvidence.put("marketDataFresh", x.marketDataFresh).put("observedAtMs", goldApproval?.observedAtMs ?: report?.atMs ?: System.currentTimeMillis())
            sessionEvidence.put("clearMarketFit", x.rangeRegime || x.liquidityRejection)
            sessionEvidence.put("bosConfirmed", x.bosConfirmed).put("vwapPrice", x.vwapPrice ?: JSONObject.NULL)
            sessionEvidence.put("vwapDistancePct", x.vwapDistancePct ?: JSONObject.NULL)
            sessionEvidence.put("fvgLower", x.fvgLower ?: JSONObject.NULL).put("fvgUpper", x.fvgUpper ?: JSONObject.NULL)
        }
        val body = JSONObject().put("clientOrderId", entry.clientOrderId).put("requestedMode", TradingModeStore.LIVE)
            .put("symbol", intent.symbol).put("exchange", ex).put("side", intent.side)
            .put("capitalUsd", intent.capitalUsd).put("leverage", intent.leverage).put("tpPercent", intent.tpPercent)
            .put("slPercent", intent.slPercent).put("agentExecution", strategyId != null)
            .put("strategyId", report?.strategyVersion ?: strategyId ?: JSONObject.NULL)
            .put("botId", strategyId ?: JSONObject.NULL)
            .put("session", goldApproval?.session?.name ?: report?.session?.name ?: JSONObject.NULL)
            .put("strategyVersion", goldApproval?.strategyVersion ?: report?.strategyVersion ?: JSONObject.NULL)
            .put("holdoutFingerprint", goldApproval?.holdoutFingerprint ?: report?.holdoutFingerprint ?: JSONObject.NULL)
            .put("strategyApproval", if (goldApproval?.session == com.scalper.bot.agents.TradingSession.ASIA || report?.session == com.scalper.bot.agents.TradingSession.ASIA || TradingModeStore.current() != TradingModeStore.LIVE) "paper_approved" else "live_approved")
            .put("sessionEvidence", sessionEvidence).put("evidenceFamilies", evidenceFamilies)
            .put("setupType", if (report?.chosen?.spec?.family == "meanrev") "reversal" else "trend_continuation")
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
            resolve(entry, OrderState.CONFIRMED, "backend", a.result.exchangeOrderId, a.result.message, price, protectedNow = true)
            persistLifecycle(entry, closed = false)
            note("backend", "${VaultFormat.displayName(ex)} ${entry.symbol} ${entry.side} accepted via backend")
        } else {
            if (a.serverFailure) orderFailures++
            resolve(entry, OrderState.REJECTED, "backend", null, a.result.message, null)
            note("backend", "Rejected: ${a.result.message}")
        }
        return a.result
    }

    private suspend fun runDirect(entry: LedgerEntry, intent: OrderIntent, ex: String, price: Double, backendNote: String): OrderResult {
        val venue = VaultFormat.displayName(ex)
        if (entry.strategyId != null) {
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
        if (!TradingSettings.directFallback) return reject("$backendNote Direct fallback is switched off, so the order was not sent.")
        val creds = credentialsFor(ex)
            ?: return reject("$backendNote No $venue API keys are saved on this device (Assets > API vault), so there is no direct route.")
        val inst = InstrumentRepository.resolve(ex, intent.symbol)
            ?: return reject("$backendNote ${intent.symbol} contract rules are unavailable, so the order cannot be sized safely.")
        val verdict = AppGraph.riskGuardFor(TradingModeStore.LIVE).evaluate(intent)
        if (!verdict.allowed) return reject("Direct route blocked by the risk guard: ${verdict.reasons.joinToString(" ")}")

        OrderLedger.update(entry.clientOrderId) { it.copy(state = OrderState.SENT, route = "direct-$ex") }
        val order = DirectOrder(entry.clientOrderId, intent.symbol, intent.side, intent.capitalUsd, intent.leverage, intent.tpPercent, intent.slPercent)
        val out = direct.place(ex, creds, order, inst, price)
        return when (out.status) {
            DirectStatus.ACCEPTED -> {
                orderFailures = 0
                resolve(entry, OrderState.CONFIRMED, "direct-$ex", out.exchangeOrderId, out.message, price, protectedNow = true)
                note("direct-$ex", "${intent.symbol} ${intent.side} accepted via direct $venue ($backendNote)")
                scope.launch { try { syncDirectOrders() } catch (e: CancellationException) { throw e } catch (_: Exception) { } }
                OrderResult(true, "live", "$venue order accepted through the direct route because the backend was unavailable.", out.exchangeOrderId)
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
        anyDirectReady = directReady("bybit") || directReady("bitget")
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
                            resolve(e, OrderState.CONFIRMED, e.route, lookup.exchangeOrderId, "Confirmed by reconciliation (${lookup.status})", lookup.avgPrice, protectedNow = true)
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
                val p = positions.firstOrNull { it.symbol == e.symbol }
                if (p != null) {
                    // Give a fresh fill a moment before judging its protection.
                    val settled = now - e.createdAt > 20_000L
                    OrderLedger.update(e.clientOrderId) {
                        it.copy(
                            protectionVerified = if (settled) p.isProtected else it.protectionVerified,
                            entryPrice = p.entryPrice.takeIf { px -> px > 0.0 } ?: it.entryPrice,
                            note = if (settled && !p.isProtected) "Open position has no exchange-side take-profit or trailing stop" else it.note
                        )
                    }
                    // No stop-loss exists at entry; the partial exit or trailing engine places the first stop once it can lock profit.
                    if (p.isProtected && p.entryPrice > 0.0) {
                        val current = OrderLedger.get(e.clientOrderId) ?: e
                        if (!managePartial(current, p, isDirect, creds, token)) updateLiveTrailingStop(current, p, isDirect, creds, token)
                    }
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
        // Positions open without a stop-loss: until a profit-lock stop exists, the planned structural stop is only the
        // R reference for the trailing engine and is never sent to the exchange.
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
        // Only a profit-locking stop is ever placed; anything at or behind the entry stays unplaced.
        val placeable = EntryStopPolicy.isProfitLock(entry.side, entryPx, roundedStop)
        val effectiveExchangeStop = if (long) maxOf(position.stopLoss ?: 0.0, entry.trailingStopPrice ?: 0.0)
            else minOf(position.stopLoss ?: Double.POSITIVE_INFINITY, entry.trailingStopPrice ?: Double.POSITIVE_INFINITY)
        val tightensExchangeStop = if (long) roundedStop > effectiveExchangeStop else roundedStop < effectiveExchangeStop
        val bestImproved = if (long) next.bestPrice > oldBest else next.bestPrice < oldBest
        if (!tightensExchangeStop || !placeable) {
            if (bestImproved || next.breakEvenLocked != entry.trailingBreakEvenLocked || next.activated != entry.trailingActivated) {
                OrderLedger.update(entry.clientOrderId) { it.copy(trailingBestPrice = next.bestPrice, trailingStopPrice = effectiveExchangeStop.takeIf { v -> v.isFinite() && v > 0.0 }, trailingActivated = next.activated, trailingBreakEvenLocked = next.breakEvenLocked) }
            }
            return
        }
        val updated = moveStop(entry, position, roundedStop, isDirect, creds, token)
        if (updated) {
            OrderLedger.update(entry.clientOrderId) {
                it.copy(trailingBestPrice = next.bestPrice, trailingStopPrice = roundedStop, trailingActivated = next.activated, trailingBreakEvenLocked = next.breakEvenLocked,
                    note = (if (position.stopLoss == null && entry.trailingStopPrice == null) "Profit-lock trailing SL placed at " else "Exchange trailing SL updated to ") + roundedStop)
            }
            AgentActivityBus.operation(entry.symbol, "LIVE TRAILING STOP", next.stage + "; exchange-side stop tightened to " + next.stopPrice +
                "; favorable excursion=" + String.format(java.util.Locale.US, "%.2f", next.favorableR) + "R.", entry.side)
        } else {
            // Do not mark the stop as updated locally when the exchange rejected or could not confirm the amendment.
            AgentActivityBus.operation(entry.symbol, "TRAILING UPDATE FAILED", "Exchange-side stop amendment was not confirmed; previous exchange stop remains authoritative.", entry.side)
        }
    }

    /** Moves the exchange-side stop on whichever account carries the position. True only when the exchange confirmed it. */
    private suspend fun moveStop(entry: LedgerEntry, position: ExchangePosition, stopPrice: Double, isDirect: Boolean, creds: VenueCredentials?, token: String?): Boolean {
        if (isDirect) return creds != null && direct.amendStopLoss(entry.exchange, creds, position, stopPrice)
        if (token == null) return false
        return try {
            val body = JSONObject().put("exchange", entry.exchange).put("symbol", entry.symbol)
                .put("side", entry.side).put("stopLoss", stopPrice).toString()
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
     * Closes half of a Live position at 1R, then moves its stop past the entry. The close is sent at most once per order.
     * Returns true when it acted, so the trailing stop waits for the next pass and a fresh position reading.
     */
    private suspend fun managePartial(entry: LedgerEntry, position: ExchangePosition, isDirect: Boolean, creds: VenueCredentials?, token: String?): Boolean {
        if (entry.exchange != "bitget") return false
        val instrument = InstrumentRepository.resolve(entry.exchange, entry.symbol) ?: return false
        if (entry.partialState == "stop") {
            val stop = LivePartial.breakevenStop(entry.side, position.entryPrice, instrument.tickSize)
            val held = position.stopLoss
            val already = held != null && if (entry.side == "LONG") held >= stop else held <= stop
            if (already || moveStop(entry, position, stop, isDirect, creds, token)) {
                setPartial(entry, "done", "Stop moved past entry to $stop after the partial exit.")
                return true
            }
            return false
        }
        if (entry.partialState != null || !TradingSettings.livePartials) return false
        val mark = MarketRepository.lastPrice(entry.symbol, entry.exchange) ?: return false
        val qty = LivePartial.quantity(entry.side, position.entryPrice, mark, entry.slPercent, position.size, instrument.qtyStep, instrument.minQty) ?: return false
        val size = OrderMath.format(qty, instrument.qtyStep)
        val clientOid = "p-" + entry.clientOrderId.take(36)
        // Recorded before sending, so a crash or lost answer can never send a second close.
        OrderLedger.update(entry.clientOrderId) { it.copy(partialState = "pending") }
        val outcome: DirectStatus
        val detail: String
        if (isDirect) {
            if (creds == null) { OrderLedger.update(entry.clientOrderId) { it.copy(partialState = null) }; return false }
            val r = direct.closePartial(creds, entry.symbol, entry.side, size, clientOid)
            outcome = r.status; detail = r.message
        } else {
            if (token == null) { OrderLedger.update(entry.clientOrderId) { it.copy(partialState = null) }; return false }
            var status = DirectStatus.AMBIGUOUS
            var text = "No answer from the backend."
            try {
                val body = JSONObject().put("exchange", entry.exchange).put("symbol", entry.symbol).put("side", entry.side)
                    .put("size", size).put("clientOrderId", clientOid).toString()
                val r = ApiClient.postJson("/api/positions/partial-close", body, token)
                val j = try { JSONObject(r.body) } catch (_: Exception) { null }
                status = when {
                    j != null && j.optBoolean("ok", false) -> DirectStatus.ACCEPTED
                    j != null && r.code in 400..499 -> DirectStatus.REJECTED
                    else -> DirectStatus.AMBIGUOUS
                }
                text = j?.optString("error").orEmpty().ifEmpty { "HTTP ${r.code}" }
            } catch (c: CancellationException) { throw c } catch (e: Exception) {
                if (DirectExchange.definitelyNotSent(e)) status = DirectStatus.NOT_SENT
                text = DirectExchange.describe(e)
            }
            outcome = status; detail = text
        }
        when (outcome) {
            DirectStatus.ACCEPTED -> setPartial(entry, "stop", "Half ($size) closed at 1R.")
            DirectStatus.REJECTED -> setPartial(entry, "failed", "Partial exit refused ($detail); the full position keeps its stop and target.")
            DirectStatus.NOT_SENT -> OrderLedger.update(entry.clientOrderId) { it.copy(partialState = null) }
            DirectStatus.AMBIGUOUS -> setPartial(entry, "pending", "Partial exit outcome unknown ($detail); it will not be re-sent. Check the position size.")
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
