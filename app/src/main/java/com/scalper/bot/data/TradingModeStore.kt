package com.scalper.bot.data

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** Live-only execution mode. Legacy simulated-account preferences are purged during startup. */
object TradingModeStore {
    const val LIVE = "live"
    const val DEMO = "demo"
    private const val ASSESSMENT_MODE_KEY = "assessment_mode"
    private const val LEGACY_MODE_KEY = "mode"
    private const val LEGACY_SIM_WALLET_KEY = "demo_wallet_v2"
    private const val LEGACY_SIM_BALANCE_KEY = "demo_balance_usd"
    private const val LEGACY_MIRROR_KEY = "mirror_demo_to_live"

    @Volatile private var prefs: android.content.SharedPreferences? = null
    private val _assessmentMode = MutableStateFlow(LIVE)
    val assessmentModeState: StateFlow<String> = _assessmentMode.asStateFlow()

    fun init(context: Context) {
        if (prefs == null) synchronized(this) {
            if (prefs == null) {
                prefs = context.applicationContext.getSharedPreferences("jp_sigma_execution", Context.MODE_PRIVATE)
                _assessmentMode.value = prefs?.getString(ASSESSMENT_MODE_KEY, LIVE)?.takeIf { it == LIVE || it == DEMO } ?: LIVE
            }
        }
    }

    /** The execution selector is display-only. Execution engines must never read this value to start or stop trading. */
    fun assessmentMode(): String = prefs?.getString(ASSESSMENT_MODE_KEY, LIVE)?.takeIf { it == LIVE || it == DEMO } ?: LIVE

    @Synchronized
    fun setAssessmentMode(mode: String) {
        require(mode == LIVE || mode == DEMO)
        prefs?.edit()?.putString(ASSESSMENT_MODE_KEY, mode)?.apply()
        _assessmentMode.value = mode
    }

    /** Actual execution ownership remains Live; Demo runs as a parallel shadow environment. */
    fun current(): String = LIVE

    /** Removes every persisted simulated-account setting and local simulated position is cleared by the trading controller. */
    @Synchronized
    fun purgeLegacySimulationState(): Boolean {
        val p = prefs ?: return false
        val hadLegacyState = p.contains(LEGACY_SIM_WALLET_KEY) || p.contains(LEGACY_SIM_BALANCE_KEY) || p.getString(LEGACY_MODE_KEY, null) != LIVE
        p.edit()
            .putString(LEGACY_MODE_KEY, LIVE)
            .remove(LEGACY_SIM_WALLET_KEY)
            .remove(LEGACY_SIM_BALANCE_KEY)
            .remove(LEGACY_MIRROR_KEY)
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
