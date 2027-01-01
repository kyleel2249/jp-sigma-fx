package com.scalper.bot.data

import kotlinx.coroutines.CancellationException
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

data class DemoPositionSummary(val positionId: String, val symbol: String, val side: String, val quantity: Double, val entryPrice: Double, val notionalUsd: Double, val takeProfitPrice: Double?, val strategyId: String = "")
data class DemoTradeSummary(val symbol: String, val side: String, val entryPrice: Double, val exitPrice: Double, val realisedPnlUsdt: Double, val closedAt: Long)

data class DemoAssessmentSnapshot(
    val available: Boolean = false,
    val balanceUsdt: Double? = null,
    val equityUsdt: Double? = null,
    val availableUsdt: Double? = null,
    val reservedMarginUsdt: Double? = null,
    val unrealisedPnlUsdt: Double? = null,
    val initialBalanceUsdt: Double? = null,
    val openPositions: Int = 0,
    val closedTrades: Int = 0,
    val recentOrders: Int = 0,
    val recentFills: Int = 0,
    val positions: List<DemoPositionSummary> = emptyList(),
    val trades: List<DemoTradeSummary> = emptyList(),
    val updatedAt: Long? = null,
    val problem: String = "Demo ledger has not synced yet.",
    /** When simulated orders filled and positions closed, for session reporting. */
    val fillTimes: List<Long> = emptyList()
)

/**
 * Demo assessment polling, plus manual edits of the virtual wallet. It has no exchange credentials, never controls
 * either execution engine and cannot change anything on Live.
 */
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

    /** Edits or resets the virtual wallet. Returns null on success, otherwise a message to show the user. */
    suspend fun changeWallet(edit: DemoWalletEdit, amountUsdt: Double?): String? {
        if (!BackendConfig.isConfigured) return "Backend is not configured."
        return try {
            val body = JSONObject().put("action", edit.action)
            if (amountUsdt != null) body.put("amountUsdt", amountUsdt)
            val response = ApiClient.postJson("/api/demo/wallet", body.toString())
            val root = runCatching { JSONObject(response.body) }.getOrNull()
            if (response.code == 200 && root?.optBoolean("ok") == true) {
                refreshNow()
                null
            } else {
                DemoWalletInput.failure(root?.optString("error").orEmpty(), response.code, root?.optDouble("minimumUsdt") ?: Double.NaN)
            }
        } catch (c: CancellationException) {
            throw c
        } catch (e: Exception) {
            "No answer from the Demo ledger (${e.javaClass.simpleName}). Refresh to see whether the change was saved."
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
            val account = root.optJSONObject("account")
            fun amount(key: String): Double? = account?.optDouble(key)?.takeIf { it.isFinite() }
            _snapshot.value = DemoAssessmentSnapshot(
                available = true,
                balanceUsdt = amount("balanceUsdt") ?: wallet?.optDouble("balance_usdt")?.takeIf { it.isFinite() },
                equityUsdt = amount("equityUsdt"),
                availableUsdt = amount("availableUsdt"),
                reservedMarginUsdt = amount("reservedMarginUsdt"),
                unrealisedPnlUsdt = amount("unrealisedPnlUsdt"),
                initialBalanceUsdt = amount("startingBalanceUsdt") ?: wallet?.optDouble("initial_balance_usdt")?.takeIf { it.isFinite() },
                openPositions = root.optJSONArray("positions")?.length() ?: 0,
                closedTrades = root.optJSONArray("trades")?.length() ?: 0,
                recentOrders = root.optJSONArray("orders")?.length() ?: 0,
                recentFills = root.optJSONArray("fills")?.length() ?: 0,
                positions = buildList {
                    val rows = root.optJSONArray("positions") ?: return@buildList
                    for (i in 0 until rows.length()) {
                        val p = rows.optJSONObject(i) ?: continue
                        add(DemoPositionSummary(p.optString("position_id"), p.optString("symbol"), p.optString("side"), p.optDouble("quantity"), p.optDouble("entry_price"), p.optDouble("notional_usd"), p.optDouble("take_profit_price").takeIf { it > 0.0 }, p.optString("strategy_id")))
                    }
                },
                trades = buildList {
                    val rows = root.optJSONArray("trades") ?: return@buildList
                    for (i in 0 until rows.length()) {
                        val p = rows.optJSONObject(i) ?: continue
                        add(DemoTradeSummary(p.optString("symbol"), p.optString("side"), p.optDouble("entry_price"), p.optDouble("exit_price"), p.optDouble("realised_pnl_usdt"), p.optLong("closed_at")))
                    }
                },
                fillTimes = listOf("orders" to "created_at", "trades" to "closed_at").flatMap { (table, column) ->
                    val rows = root.optJSONArray(table)
                    (0 until (rows?.length() ?: 0)).mapNotNull { rows?.optJSONObject(it)?.optLong(column)?.takeIf { at -> at > 0L } }
                },
                updatedAt = wallet?.optLong("updated_at")?.takeIf { it > 0L },
                problem = ""
            )
        } catch (e: Exception) {
            _snapshot.value = _snapshot.value.copy(available = false, problem = "Demo snapshot unavailable: ${e.javaClass.simpleName}")
        }
    }
}