package com.scalper.bot.data

import com.scalper.bot.AppGraph
import com.scalper.bot.agents.CycleDecision
import com.scalper.bot.risk.OrderIntent
import com.scalper.bot.trading.ExchangePolicy
import com.scalper.bot.trading.ExecutionRouter
import com.scalper.bot.trading.TradingSettings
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
        if (requestedMode == TradingModeStore.DEMO) return OrderResult(true, "demo", "Demo order simulated locally; live market data remains enabled and no exchange order was sent.", null)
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
