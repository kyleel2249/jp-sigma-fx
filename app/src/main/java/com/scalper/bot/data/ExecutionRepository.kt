package com.scalper.bot.data

import com.scalper.bot.AppGraph
import com.scalper.bot.agents.CycleDecision
import com.scalper.bot.risk.OrderIntent
import com.scalper.bot.trading.ExchangePolicy
import com.scalper.bot.trading.ExecutionRouter
import com.scalper.bot.trading.TradingSettings
import com.scalper.bot.trading.TradingUniverse
import org.json.JSONObject
import java.util.UUID

/**
 * Demo orders are simulated locally on live market data. Live orders go through [ExecutionRouter]: backend first, with a
 * safe direct Bitget fallback when the backend is unavailable. Live remains server-gated on the backend route.
 * Only Bitget may be traded ([ExchangePolicy]); any other exchange is refused here, before Demo or Live handling.
 */
object ExecutionRepository {
    /**
     * [clientOrderId] is kept for source compatibility; the durable order ledger issues the idempotency key that is
     * actually sent on live orders so the backend and the direct route always share one id.
     */
    suspend fun placeOrder(
        intent: OrderIntent,
        clientOrderId: String = UUID.randomUUID().toString(),
        requestedMode: String = TradingModeStore.current(),
        botName: String = TradingSettings.botName,
        strategyId: String? = null
    ): OrderResult {
        if (!ExchangePolicy.allowed(intent.broker)) return OrderResult(false, "none", ExchangePolicy.rejection(intent.broker), null)
        if (!TradingUniverse.allows(intent.symbol)) return OrderResult(false, "none", TradingUniverse.rejection(intent.symbol), null)
        if (requestedMode == TradingModeStore.DEMO) {
            if (!BackendConfig.isConfigured) return OrderResult(false, "demo", "Demo backend is not configured; no simulated order was created.", null)
            val token = AuthRepository.idToken()
                ?: return OrderResult(false, "demo", "Sign in to create a server-recorded Demo order.", null)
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
                put("agentExecution", strategyId != null)
                if (strategyId != null) put("strategyId", strategyId)
                put("strategyApproval", "observed_not_required")
                put("strategyValidation", "observational_only")
                put("botName", botName)
            }.toString()
            return try {
                val response = ApiClient.postJson("/api/orders", payload, token)
                val body = JSONObject(response.body)
                val accepted = response.code in 200..299 && body.optBoolean("ok", false)
                val message = body.optString("message", body.optString("error", "Demo execution failed."))
                OrderResult(accepted, "demo", message, body.optString("simulatedOrderId").takeIf { it.isNotBlank() && it != "null" }, body.optDouble("entryPrice").takeIf { it.isFinite() && it > 0.0 })
            } catch (e: Exception) {
                OrderResult(false, "demo", "Demo backend unavailable; no local-only fill was fabricated.", null)
            }
        }
        if (requestedMode != TradingModeStore.LIVE) return OrderResult(false, "none", "Unknown execution mode.", null)
        return ExecutionRouter.executeLive(intent, clientOrderId, botName, strategyId ?: strategyFor(intent))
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
