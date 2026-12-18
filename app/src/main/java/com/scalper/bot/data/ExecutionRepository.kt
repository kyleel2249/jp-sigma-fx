package com.scalper.bot.data

import com.scalper.bot.AppGraph
import com.scalper.bot.agents.CycleDecision
import com.scalper.bot.history.DecisionAudit
import com.scalper.bot.history.AuditStage
import com.scalper.bot.history.AuditOutcome
import com.scalper.bot.risk.OrderIntent
import com.scalper.bot.trading.AgentControls
import com.scalper.bot.trading.AgentVoteGate
import com.scalper.bot.trading.OrderLedger
import com.scalper.bot.trading.Audit
import com.scalper.bot.trading.CurrencyExposure
import com.scalper.bot.trading.ExchangePolicy
import com.scalper.bot.trading.ExecutionRouter
import com.scalper.bot.trading.ForexAutoTradePolicy
import com.scalper.bot.trading.GbpUsdStrategyLock
import com.scalper.bot.trading.Governance
import com.scalper.bot.trading.LiquidationRisk
import com.scalper.bot.trading.TradingSettings
import com.scalper.bot.trading.TradingUniverse
import com.scalper.bot.trading.mustRefuseGovernance
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import org.json.JSONObject
import java.util.UUID

/**
 * Live-only exchange execution facade. Every accepted result represents an exchange order;
 * this repository never fabricates fills, creates local trading positions, or mirrors orders.
 */
object ExecutionRepository {
    private const val CFD_RECONCILE_ATTEMPTS = 3
    private const val CFD_RECONCILE_DELAY_MS = 4_000L

    suspend fun placeOrder(
        intent: OrderIntent,
        clientOrderId: String = UUID.randomUUID().toString(),
        requestedMode: String = TradingModeStore.LIVE,
        botName: String = TradingSettings.botName,
        strategyId: String? = null,
        session: String? = null,
        sessionEvidence: JSONObject? = null,
        /** The automated trader asking. Null only for the owner's manual order. */
        agent: String? = null
    ): OrderResult {
        val flow = DecisionAudit.flowFor(intent.symbol) ?: DecisionAudit.newFlow(intent.symbol)
        DecisionAudit.bind(clientOrderId, flow)
        Audit.note(intent.symbol, strategyId ?: "Manual order", AuditOutcome.PASSED,
            "Live order requested: ${intent.side}, ${intent.capitalUsd} USDT x${intent.leverage}, TP ${intent.tpPercent}%",
            AuditStage.ORDER, requestedMode, flowId = flow)

        val automated = agent != null || strategyId != null
        val blocked = when {
            requestedMode != TradingModeStore.LIVE -> "Live is the only supported execution mode."
            TradingModeStore.current() != TradingModeStore.LIVE -> "Live execution mode is unavailable."
            agent != null -> AgentControls.refusal(agent, TradingModeStore.LIVE)
            else -> null
        } ?: if (automated) automatedRefusal(intent, strategyId, true) else null

        val result = if (blocked != null) {
            OrderResult(false, "none", blocked, null)
        } else {
            dispatch(intent, clientOrderId, botName, strategyId, session, sessionEvidence, agent)
        }
        if (result.accepted && agent != null) AgentControls.opened(agent, TradingModeStore.LIVE, intent.symbol, intent.side)
        Audit.order(intent.symbol, TradingModeStore.LIVE, intent.side, strategyId, result.accepted, result.message, result.exchangeOrderId, flow)
        return result
    }

    private fun automatedRefusal(intent: OrderIntent, strategyId: String?, automated: Boolean): String? {
        GbpUsdStrategyLock.automatedRefusal(intent.symbol, strategyId, automated)?.let { return it }
        ForexAutoTradePolicy.entryRefusal(intent.symbol)?.let { return it }
        LiquidationRisk.entryRefusal(intent.slPercent, intent.leverage)?.let { return it }
        val open = OrderLedger.all()
            .filter { it.mode == TradingModeStore.LIVE && it.active }
            .map { it.symbol to it.side }
        return CurrencyExposure.refusal(open, intent.symbol, intent.side, TradingSettings.maxPerCurrency)
    }

    /** Dedicated Bitget CFD route; only Live requests are accepted. */
    suspend fun placeForexCfdOrder(
        intent: OrderIntent,
        clientOrderId: String = UUID.randomUUID().toString(),
        requestedMode: String = TradingModeStore.LIVE,
        botName: String = TradingSettings.botName,
        botId: String? = null,
        strategyId: String,
        session: String,
        sessionEvidence: JSONObject,
        agent: String
    ): OrderResult {
        val flow = DecisionAudit.flowFor(intent.symbol) ?: DecisionAudit.newFlow(intent.symbol)
        DecisionAudit.bind(clientOrderId, flow)
        Audit.note(intent.symbol, strategyId, AuditOutcome.PASSED,
            "Live Forex CFD order requested: ${intent.side}, capital ${intent.capitalUsd}, TP ${intent.tpPercent}%",
            AuditStage.ORDER, requestedMode, flowId = flow)

        val blocked = when {
            requestedMode != TradingModeStore.LIVE -> "Live is the only supported execution mode."
            TradingModeStore.current() != TradingModeStore.LIVE -> "Live execution mode is unavailable."
            !ExchangePolicy.allowed(intent.broker) -> ExchangePolicy.rejection(intent.broker)
            else -> AgentControls.refusal(agent, TradingModeStore.LIVE)
                ?: automatedRefusal(intent, strategyId, true)
        }
        val verdict = if (blocked == null) Governance.review(intent, strategyId, TradingModeStore.LIVE) else null
        if (verdict != null) Governance.audit(intent, strategyId, TradingModeStore.LIVE, verdict)
        val voteRefusal = if (verdict != null) AgentVoteGate.review(intent, strategyId, TradingModeStore.LIVE) else null

        val result = when {
            blocked != null -> OrderResult(false, "none", blocked, null)
            verdict != null && mustRefuseGovernance(TradingModeStore.LIVE, verdict.passed,
                !verdict.passed && com.scalper.bot.trading.EntryPolicy.bypass("Order governance")) ->
                OrderResult(false, "none", "Governance refused the Forex CFD order: ${verdict.reasons.joinToString(" | ")}", null)
            voteRefusal != null -> OrderResult(false, "none", voteRefusal, null)
            else -> {
                val token = AuthRepository.idToken()
                if (token == null) OrderResult(false, "bitget-cfd", "Sign in before submitting a Live Forex CFD order.", null)
                else try {
                    val payload = JSONObject().apply {
                        put("requestedMode", TradingModeStore.LIVE)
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
                    if (!accepted && body.optBoolean("ambiguous")) reconcileForexCfd(clientOrderId, token, sent) else sent
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    val uncertain = OrderResult(false, "bitget-cfd",
                        "Forex CFD submission outcome is uncertain; no retry was sent. Reconcile Bitget order history before retrying. ${e.message ?: ""}",
                        null)
                    reconcileForexCfd(clientOrderId, token, uncertain)
                }
            }
        }
        if (result.accepted) AgentControls.opened(agent, TradingModeStore.LIVE, intent.symbol, intent.side)
        Audit.order(intent.symbol, TradingModeStore.LIVE, intent.side, strategyId, result.accepted, result.message, result.exchangeOrderId, flow)
        return result
    }

    /** Read-only reconciliation for a Live CFD order with an ambiguous response; never resubmits the order. */
    private suspend fun reconcileForexCfd(clientOrderId: String, token: String, uncertain: OrderResult): OrderResult {
        repeat(CFD_RECONCILE_ATTEMPTS) {
            delay(CFD_RECONCILE_DELAY_MS)
            val answer = try {
                val response = ApiClient.get("/api/orders/forex-cfd-status?clientOrderId=$clientOrderId", token)
                if (response.code in 200..299) JSONObject(response.body) else null
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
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

    internal fun accountMismatch(requestedMode: String, selected: String): String? =
        if (requestedMode != TradingModeStore.LIVE || selected != TradingModeStore.LIVE)
            "Order refused: Live is the only supported execution mode. Nothing was sent."
        else null

    private suspend fun dispatch(
        intent: OrderIntent,
        clientOrderId: String,
        botName: String,
        strategyId: String?,
        session: String?,
        sessionEvidence: JSONObject?,
        agent: String?
    ): OrderResult {
        if (!ExchangePolicy.allowed(intent.broker)) return OrderResult(false, "none", ExchangePolicy.rejection(intent.broker), null)
        accountMismatch(TradingModeStore.LIVE, TradingModeStore.current())?.let { return OrderResult(false, "none", it, null) }
        val verdict = Governance.review(intent, strategyId, TradingModeStore.LIVE)
        if (verdict != null) {
            Governance.audit(intent, strategyId, TradingModeStore.LIVE, verdict)
            val voteRefusal = AgentVoteGate.review(intent, strategyId, TradingModeStore.LIVE)
            val bypassed = !verdict.passed && com.scalper.bot.trading.EntryPolicy.bypass("Order governance")
            if (mustRefuseGovernance(TradingModeStore.LIVE, verdict.passed, bypassed)) {
                return OrderResult(false, "none", "Governance refused the order: ${verdict.reasons.joinToString(" | ")}", null)
            }
            if (voteRefusal != null) return OrderResult(false, "none", voteRefusal, null)
            accountMismatch(TradingModeStore.LIVE, TradingModeStore.current())?.let { return OrderResult(false, "none", it, null) }
        }
        if (!TradingUniverse.allows(intent.symbol)) return OrderResult(false, "none", TradingUniverse.rejection(intent.symbol), null)
        val liveStrategy = strategyId ?: agent?.let { strategyFor(intent) }
        val evidence = sessionEvidence?.let { JSONObject(it.toString()).put("session", session ?: JSONObject.NULL) }
            ?: session?.let { JSONObject().put("session", it) }
        return ExecutionRouter.executeLive(intent, clientOrderId, botName, liveStrategy, evidence)
    }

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
            val response = ApiClient.get("/api/health")
            if (response.code != 200) null else JSONObject(response.body).optString("tradingMode")
                .takeIf { it.isNotEmpty() }?.also { cachedMode = it to now }
        } catch (_: Exception) {
            null
        }
    }
}
