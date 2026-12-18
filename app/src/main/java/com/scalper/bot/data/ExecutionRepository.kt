package com.scalper.bot.data

import com.scalper.bot.history.DecisionAudit
import com.scalper.bot.history.AuditStage
import com.scalper.bot.history.AuditOutcome
import com.scalper.bot.trading.AgentControls
import com.scalper.bot.trading.Audit
import com.scalper.bot.trading.Governance
import com.scalper.bot.trading.mustRefuseGovernance
import com.scalper.bot.AppGraph
import com.scalper.bot.agents.CycleDecision
import com.scalper.bot.risk.OrderIntent
import com.scalper.bot.trading.ExchangePolicy
import com.scalper.bot.trading.GbpUsdStrategyLock
import com.scalper.bot.trading.ExecutionRouter
import com.scalper.bot.trading.AutoTradeController
import com.scalper.bot.trading.CurrencyExposure
import com.scalper.bot.trading.ForexAutoTradePolicy
import com.scalper.bot.trading.LiquidationRisk
import com.scalper.bot.trading.LiveMirrorPolicy
import com.scalper.bot.trading.OrderLedger
import com.scalper.bot.trading.RankingPolicy
import com.scalper.bot.trading.TradingSettings
import com.scalper.bot.trading.TradingUniverse
import com.scalper.bot.agents.AgentActivityBus
import com.scalper.bot.agents.SessionRuntime
import com.scalper.bot.trading.AgentVoteGate
import com.scalper.bot.trading.EntryPolicy
import com.scalper.bot.trading.callerEvidenceRefusal
import com.scalper.bot.trading.DeptApproval
import com.scalper.bot.trading.DeptApprovals
import com.scalper.bot.trading.EvidenceBallot
import com.scalper.bot.trading.FundingFilter
import com.scalper.bot.trading.OrderBallots
import kotlinx.coroutines.delay
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import java.util.UUID

/**
 * Existing crypto Demo orders retain their local fallback and crypto Live orders use [ExecutionRouter].
 * Bitget CFD Forex orders use [placeForexCfdOrder]: they require server-side market data, CFD account validation and
 * exchange-side TP/SL, so there is deliberately no device-side or synthetic-price fallback if the backend is unavailable.
 * Live remains server-gated on the backend route.
 * Only Bitget may be traded ([ExchangePolicy]); any other exchange is refused here, before Demo or Live handling.
 * Live FX retest orders must also be ranked best by the latest weekend research ([RankingPolicy]).
 * An order is only ever sent for the account that is selected when it is sent: one prepared for the other account is refused.
 * The one exception is the Demo mirror ([TradingSettings.mirrorDemoToLive]): a copy of an agent's accepted Demo order is also
 * sent to Live while Demo stays selected, through the same Live gates as any other Live agent order.
 */
object ExecutionRepository {
    private const val CFD_RECONCILE_ATTEMPTS = 3
    private const val CFD_RECONCILE_DELAY_MS = 4_000L
    /** Backend answers that mean "the service cannot take this order right now" rather than "the order is invalid". */
    private val BACKEND_UNAVAILABLE_CODES = setOf(401, 403, 404, 408, 429)

    /** Server refusals the phone must not override with a local Demo fill. */
    internal val BINDING_REFUSALS = setOf("automated_forex_instrument_required", "automated_session_not_allowed",
        "automated_session_mismatch", "automated_fx_market_closed", "forex_high_impact_event_block")

    /**
     * [clientOrderId] is kept for source compatibility; the durable order ledger issues the idempotency key that is
     * actually sent on live orders so the backend and the direct route always share one id.
     */
    /** Every order request from every agent, bot or manual button passes here and is audited with its result. */
    suspend fun placeOrder(
        intent: OrderIntent,
        clientOrderId: String = UUID.randomUUID().toString(),
        requestedMode: String = TradingModeStore.current(),
        botName: String = TradingSettings.botName,
        strategyId: String? = null,
        session: String? = null,
        sessionEvidence: JSONObject? = null,
        /** The automated trader asking. Null only for the owner's manual order, which agent switches do not limit. */
        agent: String? = null
    ): OrderResult {
        val flow = DecisionAudit.flowFor(intent.symbol) ?: DecisionAudit.newFlow(intent.symbol)
        DecisionAudit.bind(clientOrderId, flow)
        Audit.note(intent.symbol, strategyId ?: "Manual order", AuditOutcome.PASSED,
            "Order requested: ${intent.side}, ${intent.capitalUsd} USDT x${intent.leverage}, TP ${intent.tpPercent}% SL ${intent.slPercent}%", AuditStage.ORDER, requestedMode, flowId = flow)
        // A bot or agent order (Demo or Live) passes the forex, session and currency-exposure gates here, before any route.
        val automated = agent != null || strategyId != null
        val blocked = agent?.let { AgentControls.refusal(it, requestedMode) }
            ?: if (automated) automatedRefusal(intent, requestedMode, strategyId, true) else null
        // Read before the Demo gate consumes it, so the Live copy carries the same evidence.
        val ballot = OrderBallots.peek(intent.symbol)
        val result = if (blocked != null) OrderResult(false, "none", blocked, null)
            else dispatch(intent, clientOrderId, requestedMode, botName, strategyId, session, sessionEvidence, agent = agent)
        if (result.accepted && agent != null) AgentControls.opened(agent, requestedMode, intent.symbol, intent.side)
        Audit.order(intent.symbol, requestedMode, intent.side, strategyId, result.accepted, result.message, result.exchangeOrderId, flow)
        if (result.accepted && agent != null && mirrorWanted(requestedMode, agent)) {
            mirrorToLive(intent, agent, strategyId, botName, ballot, sessionEvidence)
        }
        return result
    }

    private fun automatedRefusal(intent: OrderIntent, mode: String, strategyId: String?, automated: Boolean): String? {
        // GBP/USD trades only the GBPUSD Multi-Timeframe Strategy; every other automated strategy is refused here.
        GbpUsdStrategyLock.automatedRefusal(intent.symbol, strategyId, automated)?.let { return it }
        ForexAutoTradePolicy.entryRefusal(intent.symbol)?.let { return it }
        LiquidationRisk.entryRefusal(intent.slPercent, intent.leverage)?.let { return it }
        val open = if (mode == TradingModeStore.LIVE) {
            OrderLedger.all().filter { it.mode == TradingModeStore.LIVE && it.active }.map { it.symbol to it.side }
        } else {
            AutoTradeController.openPositions.map { it.position.symbol to it.position.side }
        }
        return CurrencyExposure.refusal(open, intent.symbol, intent.side, TradingSettings.maxPerCurrency)
    }

    private val mirrorScope by lazy { CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate) }
    /** Mirrored orders go one at a time, so each one sees the exposure of the one before it. */
    private val mirrorLock = Mutex()

    private fun mirrorWanted(requestedMode: String, agent: String): Boolean = LiveMirrorPolicy.applies(
        TradingSettings.mirrorDemoToLive, requestedMode, TradingModeStore.current(), agent)

    /**
     * Sends the Live copy of an agent's accepted Demo order. It never delays or changes the Demo order: it is sent in the
     * background and its result is logged as [LIVE MIRROR]. Auto must still be on, Demo still selected and the switch still
     * on when it is sent.
     */
    fun mirrorToLive(
        intent: OrderIntent, agent: String, strategyId: String?, botName: String = TradingSettings.botName,
        ballot: EvidenceBallot? = null, sessionEvidence: JSONObject? = null
    ) {
        if (!mirrorWanted(TradingModeStore.DEMO, agent)) return
        mirrorScope.launch {
            mirrorLock.withLock {
                if (!AutoTradeController.isRunning || !mirrorWanted(TradingModeStore.DEMO, agent)) return@withLock
                try {
                    val live = intent.copy(capitalUsd = LiveMirrorPolicy.capital(intent.capitalUsd, AutoTradeController.config.capitalUsd))
                    val id = LiveMirrorPolicy.strategyId(strategyId, agent)
                    val refusal = AgentControls.refusal(agent, TradingModeStore.LIVE)
                        ?: AutoTradeController.liveMirrorRefusal(live, agent)
                        ?: FundingFilter.refusal(live.side, MarketRepository.ticker(live.symbol, live.broker)?.fundingRate)
                    val flow = DecisionAudit.flowFor(live.symbol) ?: DecisionAudit.newFlow(live.symbol)
                    val result = if (refusal != null) OrderResult(false, "none", refusal, null) else {
                        if (ballot != null) OrderBallots.put(live.symbol, ballot)
                        if (DeptApprovals.isDepartmentId(id)) SessionRuntime.current()?.let {
                            DeptApprovals.put(live.symbol, DeptApproval(id, live.side, it, System.currentTimeMillis()))
                        }
                        dispatch(live, UUID.randomUUID().toString(), TradingModeStore.LIVE, botName, id, null, sessionEvidence, mirrored = true)
                    }
                    if (result.accepted) AgentControls.opened(agent, TradingModeStore.LIVE, live.symbol, live.side)
                    Audit.order(live.symbol, TradingModeStore.LIVE, live.side, id, result.accepted, result.message, result.exchangeOrderId, flow)
                    reportMirror(live, agent, result)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    AutoTradeController.log("[LIVE MIRROR] ${intent.symbol} ${intent.side}: failed with ${e.message ?: e.javaClass.simpleName}. Check Bitget before assuming nothing was sent.")
                }
            }
        }
    }

    private fun reportMirror(intent: OrderIntent, agent: String, result: OrderResult) {
        val outcome = if (result.accepted) "accepted ${result.exchangeOrderId ?: "(ID unavailable)"}" else "not placed: ${result.message}"
        AutoTradeController.log("[LIVE MIRROR] $agent ${intent.symbol} ${intent.side} $outcome")
        AgentActivityBus.operation(intent.symbol, if (result.accepted) "LIVE MIRROR ACCEPTED" else "LIVE MIRROR REFUSED", "$agent: $outcome", intent.side)
    }

    /**
     * Dedicated Bitget CFD route. It deliberately shares the same local account, agent-control, governance and audit
     * gates as ordinary orders, but does not route CFD lots through the crypto Futures adapter.
     */
    suspend fun placeForexCfdOrder(
        intent: OrderIntent,
        clientOrderId: String = UUID.randomUUID().toString(),
        requestedMode: String = TradingModeStore.current(),
        botName: String = TradingSettings.botName,
        botId: String? = null,
        strategyId: String,
        session: String,
        sessionEvidence: JSONObject,
        agent: String,
        /** True only for the Live copy of a Demo order; see [mirrorToLive]. */
        mirrored: Boolean = false
    ): OrderResult {
        val flow = DecisionAudit.flowFor(intent.symbol) ?: DecisionAudit.newFlow(intent.symbol)
        DecisionAudit.bind(clientOrderId, flow)
        Audit.note(intent.symbol, strategyId, AuditOutcome.PASSED,
            "Forex CFD order requested: ${intent.side}, capital ${intent.capitalUsd}, TP ${intent.tpPercent}% SL ${intent.slPercent}%",
            AuditStage.ORDER, requestedMode, flowId = flow)
        val blocked = AgentControls.refusal(agent, requestedMode)
            ?: automatedRefusal(intent, requestedMode, strategyId, true)
        val mismatch = if (mirrored) null else accountMismatch(requestedMode, TradingModeStore.current())
        val ballot = OrderBallots.peek(intent.symbol)
        val verdict = if (blocked == null && mismatch == null && ExchangePolicy.allowed(intent.broker))
            Governance.review(intent, strategyId, requestedMode) else null
        if (verdict != null) Governance.audit(intent, strategyId, requestedMode, verdict)
        val voteRefusal = if (verdict != null) AgentVoteGate.review(intent, strategyId, requestedMode) else null
        val switched = if (mirrored) null else accountMismatch(requestedMode, TradingModeStore.current())
        val result = when {
            !ExchangePolicy.allowed(intent.broker) -> OrderResult(false, "none", ExchangePolicy.rejection(intent.broker), null)
            blocked != null -> OrderResult(false, "none", blocked, null)
            mismatch != null -> OrderResult(false, "none", mismatch, null)
            requestedMode !in setOf(TradingModeStore.DEMO, TradingModeStore.LIVE) -> OrderResult(false, "none", "Unknown execution mode.", null)
            verdict != null && mustRefuseGovernance(requestedMode, verdict.passed,
                !verdict.passed && EntryPolicy.bypass("Order governance")) ->
                OrderResult(false, "none", "Governance refused the Forex CFD order: ${verdict.reasons.joinToString(" | ")}", null)
            voteRefusal != null -> OrderResult(false, "none", voteRefusal, null)
            switched != null -> OrderResult(false, "none", switched, null)
            else -> {
                val token = AuthRepository.idToken()
                if (token == null) OrderResult(false, "bitget-cfd", "Sign in before submitting a Forex CFD order.", null)
                else try {
                    val payload = JSONObject().apply {
                        put("requestedMode", requestedMode)
                        put("clientOrderId", clientOrderId)
                        put("strategyId", strategyId)
                        put("symbol", intent.symbol)
                        put("side", intent.side.uppercase())
                        put("botId", botId ?: agent)
                        put("botName", botName)
                        put("agent", agent)
                        put("capitalUsd", intent.capitalUsd)
                        put("leverage", intent.leverage)
                        put("tpPercent", intent.tpPercent)
                        put("slPercent", intent.slPercent)
                        put("session", session)
                        put("sessionEvidence", sessionEvidence)
                    }.toString()
                    val response = ApiClient.postJson("/api/orders/forex-cfd", payload, token)
                    val body = JSONObject(response.body)
                    val accepted = response.code in 200..299 && body.optBoolean("ok", false)
                    val exchangeOrderId = body.optString("exchangeOrderId").takeIf { it.isNotBlank() && it != "null" }
                        ?: body.optString("exchangeRequestId").takeIf { it.isNotBlank() && it != "null" }
                    val entryPrice = body.optDouble("entryPrice").takeIf { it.isFinite() && it > 0.0 }
                    val sent = OrderResult(accepted, "bitget-cfd",
                        body.optString("message", body.optString("error", "Forex CFD order was not accepted.")),
                        exchangeOrderId, entryPrice)
                    if (!accepted && requestedMode == TradingModeStore.LIVE && body.optBoolean("ambiguous")) reconcileForexCfd(clientOrderId, token, sent)
                    else sent
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    val uncertain = OrderResult(false, "bitget-cfd",
                        "Forex CFD submission outcome is uncertain; no retry was sent. Reconcile Bitget order history before retrying. ${e.message ?: ""}",
                        null)
                    if (requestedMode == TradingModeStore.LIVE) reconcileForexCfd(clientOrderId, token, uncertain) else uncertain
                }
            }
        }
        if (result.accepted) AgentControls.opened(agent, requestedMode, intent.symbol, intent.side)
        Audit.order(intent.symbol, requestedMode, intent.side, strategyId, result.accepted, result.message, result.exchangeOrderId, flow)
        if (mirrored) reportMirror(intent, agent, result)
        else if (result.accepted && mirrorWanted(requestedMode, agent)) {
            mirrorScope.launch {
                mirrorLock.withLock {
                    if (!AutoTradeController.isRunning || !mirrorWanted(TradingModeStore.DEMO, agent)) return@withLock
                    try {
                        if (ballot != null) OrderBallots.put(intent.symbol, ballot)
                        placeForexCfdOrder(intent, UUID.randomUUID().toString(), TradingModeStore.LIVE, botName, botId, strategyId,
                            session, sessionEvidence, agent, mirrored = true)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        AutoTradeController.log("[LIVE MIRROR] ${intent.symbol} ${intent.side}: failed with ${e.message ?: e.javaClass.simpleName}. Check Bitget before assuming nothing was sent.")
                    }
                }
            }
        }
        return result
    }

    /**
     * Asks the server whether a Live Forex CFD order whose response was lost reached Bitget. Only reads; the order is never
     * sent again. When it still cannot be told, [uncertain] is returned unchanged.
     */
    private suspend fun reconcileForexCfd(clientOrderId: String, token: String, uncertain: OrderResult): OrderResult {
        repeat(CFD_RECONCILE_ATTEMPTS) {
            delay(CFD_RECONCILE_DELAY_MS)
            val answer = try {
                val response = ApiClient.get("/api/orders/forex-cfd-status?clientOrderId=$clientOrderId", token)
                if (response.code in 200..299) JSONObject(response.body) else null
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                null
            }
            when (answer?.optString("state")) {
                "accepted" -> return OrderResult(true, "bitget-cfd",
                    "Forex CFD order confirmed in Bitget order history after its response was lost; it was not sent again.",
                    answer.optString("exchangeOrderId").takeIf { it.isNotBlank() && it != "null" })
                "rejected" -> return OrderResult(false, "bitget-cfd",
                    "Forex CFD order is not in Bitget order history; no position was opened by it.", null)
            }
        }
        return uncertain
    }

    /**
     * Why an order prepared for [requestedMode] must not be sent now, or null. Every pass of every agent and bot analyses for
     * seconds before it orders; if the account was switched meanwhile, the order belongs to the old account and sends nothing.
     */
    internal fun accountMismatch(requestedMode: String, selected: String): String? =
        if ((requestedMode == TradingModeStore.DEMO || requestedMode == TradingModeStore.LIVE) && requestedMode != selected)
            "Order refused: it was prepared for the ${requestedMode.uppercase()} account but ${selected.uppercase()} is selected now. Nothing was sent."
        else null

    private suspend fun dispatch(
        intent: OrderIntent, clientOrderId: String, requestedMode: String, botName: String, strategyId: String?,
        session: String?, sessionEvidence: JSONObject?, mirrored: Boolean = false, agent: String? = null
    ): OrderResult {
        if (!ExchangePolicy.allowed(intent.broker)) return OrderResult(false, "none", ExchangePolicy.rejection(intent.broker), null)
        if (!mirrored) accountMismatch(requestedMode, TradingModeStore.current())?.let { return OrderResult(false, "none", it, null) }
        // Every strategy order passes the same approval gate: rejected registry, Critic check and evidence-family vote.
        val verdict = Governance.review(intent, strategyId, requestedMode)
        if (verdict != null) {
            Governance.audit(intent, strategyId, requestedMode, verdict)
            // The independent agents judge the same order from fresh market data. Governance above has already taken the ballot,
            // so waiting here cannot hand it to another order.
            val voteRefusal = AgentVoteGate.review(intent, strategyId, requestedMode)
            // OPEN records the failed checks in the audit and lets the order continue, Live included.
            val bypassed = !verdict.passed && EntryPolicy.bypass("Order governance")
            if (mustRefuseGovernance(requestedMode, verdict.passed, bypassed)) {
                return OrderResult(false, "none", "Governance refused the order: ${verdict.reasons.joinToString(" | ")}", null)
            }
            if (voteRefusal != null) return OrderResult(false, "none", voteRefusal, null)
            // Reading the market takes seconds; the account may have been switched meanwhile.
            if (!mirrored) accountMismatch(requestedMode, TradingModeStore.current())?.let { return OrderResult(false, "none", it, null) }
        }
        if (!TradingUniverse.allows(intent.symbol)) return OrderResult(false, "none", TradingUniverse.rejection(intent.symbol), null)
        if (requestedMode == TradingModeStore.DEMO) {
            // Agent Demo orders carry an explicit identity and server-resolved session just like their Live counterpart.
            val demoStrategy = strategyId ?: agent?.let { LiveMirrorPolicy.strategyId(null, it) }
            val demoSession = session ?: if (agent != null || strategyId != null) SessionRuntime.current()?.name else null
            return placeDemo(intent, clientOrderId, botName, demoStrategy, demoSession, sessionEvidence, agent)
        }
        if (requestedMode != TradingModeStore.LIVE) return OrderResult(false, "none", "Unknown execution mode.", null)
        // Owner decision: the weekend ranking no longer restricts Live orders.
        // A manual order never gets a strategy id (it would be judged as a bot order); an agent order always has one.
        val liveStrategy = strategyId ?: agent?.let { strategyFor(intent) ?: LiveMirrorPolicy.strategyId(null, it) }
        return ExecutionRouter.executeLive(intent, clientOrderId, botName, liveStrategy, sessionEvidence)
    }

    /** Why a Demo order is malformed, or null when it can be simulated. The same basics the server checks. */
    internal fun demoRefusal(intent: OrderIntent): String? = when {
        !intent.capitalUsd.isFinite() || intent.capitalUsd <= 0.0 -> "Demo order refused: capital must be a positive number."
        intent.leverage < 1 -> "Demo order refused: leverage must be at least 1."
        !intent.tpPercent.isFinite() || intent.tpPercent <= 0.0 -> "Demo order refused: take-profit must be a positive percentage."
        !intent.slPercent.isFinite() || intent.slPercent <= 0.0 -> "Demo order refused: a structural stop-loss is required."
        else -> null
    }

    /** A paper fill made on this phone. The entry price is left empty so the caller uses the fresh live quote it already holds. */
    private fun localDemo(clientOrderId: String, why: String): OrderResult =
        OrderResult(true, "demo", "Demo order simulated on this phone at the live Bitget price ($why). No exchange order was sent.", "local-demo-$clientOrderId", null)

    private suspend fun placeDemo(intent: OrderIntent, clientOrderId: String, botName: String, strategyId: String?,
        session: String?, sessionEvidence: JSONObject?, agent: String?): OrderResult {
        demoRefusal(intent)?.let { return OrderResult(false, "demo", it, null) }
        val automated = agent != null || strategyId != null
        if (strategyId == "FOREX:MTF_BREAK_RETEST" && sessionEvidence?.optString("setupType") != "forex_mtf_break_retest") {
            return OrderResult(false, "demo", "Forex MTF Demo orders require explicit H4/H1/M5 breakout-retest evidence.", null)
        }
        if (automated && sessionEvidence?.optString("setupType") == "forex_mtf_break_retest") {
            callerEvidenceRefusal(sessionEvidence, intent.side, System.currentTimeMillis())?.let {
                return OrderResult(false, "demo", it, null)
            }
        }
        if (!BackendConfig.isConfigured) return if (automated)
            OrderResult(false, "demo", "Automated Demo requires the server market-execution simulator; no local fill was fabricated.", null)
        else localDemo(clientOrderId, "the Demo backend is not configured")
        val token = AuthRepository.idToken() ?: return if (automated)
            OrderResult(false, "demo", "Sign in to the server before automated Demo execution; no local fill was fabricated.", null)
        else localDemo(clientOrderId, "not signed in, so the server could not record it")
        val payload = JSONObject().apply {
            put("requestedMode", "demo")
            put("clientOrderId", clientOrderId)
            put("symbol", intent.symbol)
            put("exchange", "bitget")
            put("side", intent.side.uppercase())
            put("capitalUsd", intent.capitalUsd)
            put("leverage", intent.leverage)
            put("tpPercent", intent.tpPercent)
            put("slPercent", intent.slPercent)
            put("agentExecution", agent != null || strategyId != null)
            if (strategyId != null) put("strategyId", strategyId)
            put("strategyApproval", "observed_not_required")
            put("strategyValidation", "observational_only")
            // The server reads a bot name as a bot order, so a manual order sends none.
            if (agent != null || strategyId != null) put("botName", botName)
            if (session != null) put("session", session)
            if (sessionEvidence != null) put("sessionEvidence", sessionEvidence)
        }.toString()
        return try {
            val response = ApiClient.postJson("/api/orders", payload, token)
            val policyRefusal = response.code == 403 && runCatching { JSONObject(response.body).optString("error") }
                .getOrDefault("") in BINDING_REFUSALS
            if (!policyRefusal && (response.code >= 500 || response.code in BACKEND_UNAVAILABLE_CODES)) {
                if (automated) OrderResult(false, "demo", "Demo server unavailable (HTTP ${response.code}); no local fill was fabricated.", null)
                else localDemo(clientOrderId, "the Demo backend answered HTTP ${response.code}")
            } else {
                val body = JSONObject(response.body)
                val accepted = response.code in 200..299 && body.optBoolean("ok", false)
                val message = body.optString("message", body.optString("error", "Demo execution failed."))
                OrderResult(accepted, "demo", message, body.optString("simulatedOrderId").takeIf { it.isNotBlank() && it != "null" }, body.optDouble("entryPrice").takeIf { it.isFinite() && it > 0.0 })
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (automated) OrderResult(false, "demo", "Demo server unreachable; no local fill was fabricated.", null)
            else localDemo(clientOrderId, "the Demo backend is unreachable")
        }
    }

    /**
     * The agent cycle that approved this order ran immediately before it. Recording its strategy id on the Live order
     * is what lets the closed trade be attributed to a strategy, so the Critic can rewrite that strategy's rules if the
     * trade loses. Only a matching, approved cycle is used; otherwise the strategy stays unrecorded.
     */
    private fun strategyFor(intent: OrderIntent): String? = try {
        val report = AppGraph.hub.lastReport
        val id = report?.chosen?.spec?.id
        if (report != null && id != null && report.decision == CycleDecision.TRADE &&
            report.intent?.symbol == intent.symbol && report.side.equals(intent.side, ignoreCase = true)) id else null
    } catch (_: Exception) {
        null
    }

    @Volatile private var cachedMode: Pair<String, Long>? = null
    suspend fun backendMode(): String? {
        if (!BackendConfig.isConfigured) return null
        val now = System.currentTimeMillis()
        cachedMode?.let { if (now - it.second < 60_000) return it.first }
        return try {
            val r = ApiClient.get("/api/health")
            if (r.code != 200) null else JSONObject(r.body).optString("tradingMode").takeIf { it.isNotEmpty() }?.also { cachedMode = it to now }
        } catch (e: Exception) { null }
    }
}
