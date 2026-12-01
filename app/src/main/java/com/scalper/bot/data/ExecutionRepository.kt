package com.scalper.bot.data

import com.scalper.bot.risk.OrderIntent
import org.json.JSONObject
import java.util.UUID

/** Demo orders are simulated locally on live market data. Live remains server-gated. */
object ExecutionRepository {
    suspend fun placeOrder(intent: OrderIntent, clientOrderId: String = UUID.randomUUID().toString(), requestedMode: String = TradingModeStore.current()): OrderResult {
        if (requestedMode == TradingModeStore.DEMO) return OrderResult(true, "demo", "Demo order simulated locally; live market data remains enabled and no exchange order was sent.", null)
        if (requestedMode != TradingModeStore.LIVE) return OrderResult(false, "none", "Unknown execution mode.", null)
        if (!BackendConfig.isConfigured) return OrderResult(false, "none", "Live execution requires a configured backend.", null)
        val token = AuthRepository.idToken() ?: return OrderResult(false, "none", "Sign in is required before live orders can be sent.", null)
        val body = JSONObject().put("clientOrderId", clientOrderId).put("requestedMode", TradingModeStore.LIVE)
            .put("symbol", intent.symbol).put("exchange", intent.broker.lowercase()).put("side", intent.side)
            .put("capitalUsd", intent.capitalUsd).put("leverage", intent.leverage).put("tpPercent", intent.tpPercent)
            .put("slPercent", intent.slPercent).toString()
        return try {
            val r = ApiClient.postJson("/api/orders", body, token)
            MarketParsers.parseOrderResult(r.body).let { if (r.code in 200..299) it else it.copy(accepted = false) }
        } catch (e: Exception) { OrderResult(false, "none", "Network error: ${e.message ?: "unreachable"}", null) }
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
