package com.scalper.bot.data

import android.content.Context
import java.util.concurrent.CopyOnWriteArrayList

/** Per-device execution preference. DEMO is the safe default and never submits an exchange order. */
object TradingModeStore {
    const val DEMO = "demo"
    const val LIVE = "live"
    @Volatile private var prefs: android.content.SharedPreferences? = null
    private val listeners = CopyOnWriteArrayList<(String, String) -> Unit>()

    fun init(context: Context) {
        if (prefs == null) synchronized(this) {
            if (prefs == null) prefs = context.applicationContext.getSharedPreferences("jp_sigma_execution", Context.MODE_PRIVATE)
        }
    }

    fun current(): String = prefs?.getString("mode", DEMO)?.takeIf { it == DEMO || it == LIVE } ?: DEMO

    /**
     * Called with (previous, new) whenever the account is switched between Demo and Live, so the trading loop and every
     * record can move to the new account at once instead of waiting for their next pass.
     */
    fun addModeListener(listener: (from: String, to: String) -> Unit) {
        listeners.add(listener)
    }

    /** Isolated paper-account equity; Live broker equity is never read or modified here. */
    fun demoBalanceUsd(): Double = (prefs?.getFloat("demo_balance_usd", 1000f) ?: 1000f).toDouble()

    @Synchronized
    fun recordDemoRealized(pnlUsd: Double) {
        require(pnlUsd.isFinite())
        val next = (demoBalanceUsd() + pnlUsd).coerceAtLeast(0.0)
        prefs?.edit()?.putFloat("demo_balance_usd", next.toFloat())?.apply()
    }

    /** Restores the paper account to its starting equity for a fresh test run. */
    @Synchronized
    fun resetDemoBalance() {
        prefs?.edit()?.putFloat("demo_balance_usd", 1000f)?.apply()
    }

    fun pendingLiveOrder(): String? = prefs?.getString("pending_live_order", null)

    fun setPendingLiveOrder(orderSummary: String) {
        require(orderSummary.isNotBlank())
        prefs?.edit()?.putString("pending_live_order", orderSummary)?.apply()
    }

    /** Clear only after the user has reconciled the order/position in the broker terminal. */
    fun clearPendingLiveOrder() {
        prefs?.edit()?.remove("pending_live_order")?.apply()
    }

    fun set(mode: String) {
        require(mode == DEMO || mode == LIVE) { "Unsupported execution mode" }
        val previous = current()
        prefs?.edit()?.putString("mode", mode)?.apply()
        if (previous != mode) {
            for (listener in listeners) {
                try { listener(previous, mode) } catch (_: Exception) { /* one failing listener must not block the switch or the others */ }
            }
        }
    }
}
