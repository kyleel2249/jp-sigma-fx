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
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicInteger

data class DemoPositionSummary(val positionId: String, val symbol: String, val side: String, val quantity: Double, val entryPrice: Double, val notionalUsd: Double, val takeProfitPrice: Double?, val strategyId: String = "",
    /** Valuation from the Demo ledger; null without a fresh quote. */
    val markPrice: Double? = null, val grossUsd: Double? = null, val netUsd: Double? = null, val marginUsd: Double? = null,
    val leverage: Double? = null, val openFeeUsd: Double? = null, val closeFeeUsd: Double? = null, val slippageUsd: Double? = null,
    val liquidationPrice: Double? = null, val breakEvenPrice: Double? = null)
data class DemoTradeSummary(val symbol: String, val side: String, val entryPrice: Double, val exitPrice: Double, val realisedPnlUsdt: Double, val closedAt: Long)

data class DemoOrderSummary(val clientOrderId: String, val symbol: String, val side: String, val status: String, val fillPrice: Double, val quantity: Double, val notionalUsd: Double, val createdAt: Long)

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
    val historyCleared: Boolean = false,
    val problem: String = "Demo ledger has not synced yet.",
    /** When simulated orders filled and positions closed, for session reporting. */
    val fillTimes: List<Long> = emptyList(),
    val orders: List<DemoOrderSummary> = emptyList(),
    /** True once the ledger has answered, so an unknown count is not shown as zero. */
    val synced: Boolean = false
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
    /** Bumped by every change the user makes, so a poll that started before the change cannot put old rows back. */
    private val generation = AtomicInteger()
    private val _closing = MutableStateFlow<Set<String>>(emptySet())
    /** Position ids whose close is on its way. */
    val closing: StateFlow<Set<String>> = _closing.asStateFlow()
    private val _closeProblem = MutableStateFlow<String?>(null)
    val closeProblem: StateFlow<String?> = _closeProblem.asStateFlow()

    /** Closes one position. Runs in the store's own scope, so leaving the screen does not cancel it. */
    fun close(positionId: String) = sendClose(setOf(positionId)) {
        val response = ApiClient.postJson("/api/demo/positions/close", JSONObject().put("positionId", positionId).toString())
        if (response.code == 200 || response.code == 404) setOf(positionId) to null
        else emptySet<String>() to "The position was not closed (HTTP ${response.code})."
    }

    /** Closes every open position with one request. */
    fun closeAll() = sendClose(_snapshot.value.positions.map { it.positionId }.toSet()) {
        val response = ApiClient.postJson("/api/demo/positions/close-all", "{}")
        val root = runCatching { JSONObject(response.body) }.getOrNull()
        if (response.code != 200 || root?.optBoolean("ok") != true) emptySet<String>() to "Nothing was confirmed closed (HTTP ${response.code})."
        else {
            val done = root.optJSONArray("closed")
            val failed = root.optJSONArray("failed")?.length() ?: 0
            (0 until (done?.length() ?: 0)).map { done!!.optString(it) }.toSet() to
                (if (failed > 0) "$failed position(s) could not be closed: no current price. Try again." else null)
        }
    }

    private fun sendClose(ids: Set<String>, send: suspend () -> Pair<Set<String>, String?>) {
        var mine = emptySet<String>()
        _closing.update { busy -> mine = ids - busy; busy + mine }
        if (mine.isEmpty()) return
        _closeProblem.value = null
        scope.launch {
            try {
                val (done, problem) = send()
                generation.incrementAndGet()
                // Rows the server confirmed leave the screen at once; the full refresh follows.
                _snapshot.update { s -> s.copy(positions = s.positions.filterNot { it.positionId in done }).let { it.copy(openPositions = it.positions.size) } }
                _closeProblem.value = problem
            } catch (c: CancellationException) {
                throw c
            } catch (e: Exception) {
                _closeProblem.value = "No answer from the Demo ledger. The list will show whether it closed."
            } finally {
                _closing.update { it - mine }
            }
            refreshNow()
        }
    }

    /** Hides past trades, orders and fills ([restore] brings them back). Returns null on success. */
    suspend fun resetHistory(restore: Boolean): String? {
        if (!BackendConfig.isConfigured) return "Backend is not configured."
        return try {
            val response = ApiClient.postJson("/api/demo/history", JSONObject().put("action", if (restore) "restore" else "clear").toString())
            if (response.code == 200) {
                generation.incrementAndGet()
                refreshNow()
                null
            } else "The history was not changed (HTTP ${response.code})."
        } catch (c: CancellationException) {
            throw c
        } catch (e: Exception) {
            "No answer from the Demo ledger (${e.javaClass.simpleName})."
        }
    }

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
                generation.incrementAndGet()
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
        val startedAt = generation.get()
        try {
            val response = ApiClient.get("/api/demo/state")
            if (startedAt != generation.get()) return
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
                synced = true,
                orders = buildList {
                    val rows = root.optJSONArray("orders") ?: return@buildList
                    for (i in 0 until rows.length()) {
                        val o = rows.optJSONObject(i) ?: continue
                        add(DemoOrderSummary(o.optString("client_order_id"), o.optString("symbol"), o.optString("side"), o.optString("status"),
                            o.optDouble("fill_price"), o.optDouble("quantity"), o.optDouble("notional_usd"), o.optLong("created_at")))
                    }
                },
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
                        fun num(key: String) = if (p.isNull(key)) null else p.optDouble(key).takeIf { it.isFinite() }
                        add(DemoPositionSummary(p.optString("position_id"), p.optString("symbol"), p.optString("side"), p.optDouble("quantity"), p.optDouble("entry_price"), p.optDouble("notional_usd"), p.optDouble("take_profit_price").takeIf { it > 0.0 }, p.optString("strategy_id"),
                            num("mark_price"), num("gross_pnl_usdt"), num("net_pnl_usdt"), num("margin_usdt"), num("leverage"),
                            num("fee_open_usdt"), num("fee_close_est_usdt"), num("slippage_est_usdt"), num("liquidation_price_est"), num("breakeven_price")))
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
                historyCleared = root.optLong("historyClearedAt") > 0L,
                problem = ""
            )
        } catch (e: Exception) {
            _snapshot.value = _snapshot.value.copy(available = false, problem = "Demo snapshot unavailable: ${e.javaClass.simpleName}")
        }
    }
}