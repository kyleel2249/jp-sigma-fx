package com.scalper.bot.data

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import org.json.JSONObject

data class DemoAssessmentSnapshot(
    val available: Boolean = false,
    val balanceUsdt: Double? = null,
    val initialBalanceUsdt: Double? = null,
    val openPositions: Int = 0,
    val closedTrades: Int = 0,
    val recentOrders: Int = 0,
    val recentFills: Int = 0,
    val updatedAt: Long? = null,
    val problem: String = "Demo ledger has not synced yet."
)

/** Read-only Demo assessment polling. It has no exchange credentials and never controls either execution engine. */
object DemoAssessmentStore {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val _snapshot = MutableStateFlow(DemoAssessmentSnapshot())
    val snapshot: StateFlow<DemoAssessmentSnapshot> = _snapshot.asStateFlow()
    @Volatile private var started = false

    @Synchronized
    fun start() {
        if (started) return
        started = true
        scope.launch {
            while (isActive) {
                refreshNow()
                delay(10_000L)
            }
        }
    }

    suspend fun refreshNow() {
        if (!BackendConfig.isConfigured) {
            _snapshot.value = DemoAssessmentSnapshot(problem = "Backend is not configured.")
            return
        }
        try {
            val response = ApiClient.get("/api/demo/state")
            val root = JSONObject(response.body)
            if (response.code != 200 || !root.optBoolean("ok")) {
                _snapshot.value = _snapshot.value.copy(available = false, problem = root.optString("error", "Demo ledger unavailable."))
                return
            }
            val wallet = root.optJSONObject("wallet")
            _snapshot.value = DemoAssessmentSnapshot(
                available = true,
                balanceUsdt = wallet?.optDouble("balance_usdt")?.takeIf { it.isFinite() },
                initialBalanceUsdt = wallet?.optDouble("initial_balance_usdt")?.takeIf { it.isFinite() },
                openPositions = root.optJSONArray("positions")?.length() ?: 0,
                closedTrades = root.optJSONArray("trades")?.length() ?: 0,
                recentOrders = root.optJSONArray("orders")?.length() ?: 0,
                recentFills = root.optJSONArray("fills")?.length() ?: 0,
                updatedAt = wallet?.optLong("updated_at")?.takeIf { it > 0L },
                problem = if (wallet == null) "Demo is ready; its virtual wallet will be created on the first simulated order." else ""
            )
        } catch (e: Exception) {
            _snapshot.value = _snapshot.value.copy(available = false, problem = "Demo snapshot unavailable: ${e.javaClass.simpleName}")
        }
    }
}