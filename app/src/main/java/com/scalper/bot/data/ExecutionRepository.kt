package com.scalper.bot.data

import com.scalper.bot.history.DecisionAudit
import com.scalper.bot.history.AuditStage
import com.scalper.bot.history.AuditOutcome
import com.scalper.bot.risk.OrderIntent
import com.scalper.bot.trading.AgentControls
import com.scalper.bot.trading.Audit
import com.scalper.bot.trading.ExchangePolicy
import com.scalper.bot.trading.ExecutionRouter
import com.scalper.bot.trading.TradingSettings
import com.scalper.bot.trading.TradingUniverse
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import org.json.JSONObject
import java.util.UUID

/**
 * Live-only exchange execution facade. Every accepted result represents an exchange order;
 * this repository never fabricates fills, creates local trading positions, or mirrors orders.
 */
object ExecutionRepository {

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
            automated && (strategyId != "FOREX:MTF_BREAK_RETEST" || intent.symbol.uppercase() != "GBPUSDUSDT") ->
                "Only GBPUSD Multi-Timeframe Strategy may create GBPUSDUSDT entries."
            !automated -> "Manual entries are disabled; new positions must originate from GBPUSD Multi-Timeframe Strategy."
            else -> null
        }

        val result = if (blocked != null) {
            OrderResult(false, "none", blocked, null)
        } else {
            dispatch(intent, clientOrderId, botName, strategyId, session, sessionEvidence, agent)
        }
        if (result.accepted && agent != null) AgentControls.opened(agent, TradingModeStore.LIVE, intent.symbol, intent.side)
        Audit.order(intent.symbol, TradingModeStore.LIVE, intent.side, strategyId, result.accepted, result.message, result.exchangeOrderId, flow)
        return result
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
    ): OrderResult = OrderResult(
        false, "none",
        "The legacy Forex CFD route is disabled. GBPUSDUSDT entries must originate from GBPUSD Multi-Timeframe Strategy.",
        null
    )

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
        if (strategyId != "FOREX:MTF_BREAK_RETEST" || intent.symbol.uppercase() != "GBPUSDUSDT") {
            return OrderResult(false, "none", "Only GBPUSD Multi-Timeframe Strategy may create new entries.", null)
        }
        if (!TradingUniverse.allows(intent.symbol)) return OrderResult(false, "none", TradingUniverse.rejection(intent.symbol), null)
        val liveStrategy = strategyId
        val evidence = sessionEvidence?.let { JSONObject(it.toString()).put("session", session ?: JSONObject.NULL) }
            ?: session?.let { JSONObject().put("session", it) }
        return ExecutionRouter.executeLive(intent, clientOrderId, botName, liveStrategy, evidence)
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
