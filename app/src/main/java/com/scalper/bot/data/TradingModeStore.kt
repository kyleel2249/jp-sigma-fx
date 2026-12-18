package com.scalper.bot.data

import android.content.Context

/** Live-only execution mode. Legacy simulated-account preferences are purged during startup. */
object TradingModeStore {
    const val LIVE = "live"
    private const val LEGACY_MODE_KEY = "mode"

    @Volatile private var prefs: android.content.SharedPreferences? = null

    fun init(context: Context) {
        if (prefs == null) synchronized(this) {
            if (prefs == null) prefs = context.applicationContext.getSharedPreferences("jp_sigma_execution", Context.MODE_PRIVATE)
        }
    }

    fun current(): String = LIVE

    /** Removes every persisted simulated-account setting and local simulated position is cleared by the trading controller. */
    @Synchronized
    fun purgeLegacySimulationState(): Boolean {
        val p = prefs ?: return false
        val hadLegacyState = p.getString(LEGACY_MODE_KEY, null) != LIVE
        p.edit()
            .putString(LEGACY_MODE_KEY, LIVE)
            .commit()
        return hadLegacyState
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

}
