package com.scalper.bot.data

import com.scalper.bot.risk.OrderIntent
import com.scalper.bot.trading.ExecutionRouter
import com.scalper.bot.trading.TradingSettings
import org.json.JSONObject
import java.util.UUID

/**
 * Demo orders are simulated locally on live market data. Live orders go through [ExecutionRouter]: backend first, with a
 * safe direct Bybit/Bitget fallback when the backend is unavailable. Live remains server-gated on the backend route.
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
        if (requestedMode == TradingModeStore.DEMO) return OrderResult(true, "demo", "Demo order simulated locally; live market data remains enabled and no exchange order was sent.", null)
        if (requestedMode != TradingModeStore.LIVE) return OrderResult(false, "none", "Unknown execution mode.", null)
        return ExecutionRouter.executeLive(intent, clientOrderId, botName, strategyId)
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
