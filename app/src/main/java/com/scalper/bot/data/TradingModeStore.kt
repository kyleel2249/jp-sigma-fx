package com.scalper.bot.data

import android.content.Context
import com.scalper.bot.history.EventType
import com.scalper.bot.history.JournalEvent
import com.scalper.bot.history.ModeTimeline
import com.scalper.bot.history.TradeHistory
import java.util.concurrent.CopyOnWriteArrayList

/** Live-only execution mode. Legacy simulated-account preferences are purged during startup. */
object TradingModeStore {
    const val LIVE = "live"
    const val DISABLED = "disabled"
    private const val LEGACY_MODE_KEY = "mode"
    private const val LEGACY_WALLET_KEY = "demo_wallet_v2"
    private const val LEGACY_BALANCE_KEY = "demo_balance_usd"
    private const val LEGACY_MIRROR_KEY = "mirror_demo_to_live"

    @Volatile private var prefs: android.content.SharedPreferences? = null
    private val listeners = CopyOnWriteArrayList<(String, String) -> Unit>()

    fun init(context: Context) {
        if (prefs == null) synchronized(this) {
            if (prefs == null) prefs = context.applicationContext.getSharedPreferences("jp_sigma_execution", Context.MODE_PRIVATE)
        }
    }

    fun current(): String = LIVE

    /** Removes every persisted simulated-account setting and local simulated position is cleared by the trading controller. */
    @Synchronized
    fun consumeDemoCutover(): Boolean {
        val p = prefs ?: return false
        val hadLegacyState = p.contains(LEGACY_WALLET_KEY) || p.contains(LEGACY_BALANCE_KEY) || p.getString(LEGACY_MODE_KEY, null) != LIVE
        p.edit()
            .putString(LEGACY_MODE_KEY, LIVE)
            .remove(LEGACY_WALLET_KEY)
            .remove(LEGACY_BALANCE_KEY)
            .remove(LEGACY_MIRROR_KEY)
            .commit()
        return hadLegacyState
    }

    /** Account changes are retained as a listener contract for existing runtime observers; only Live is supported. */
    fun addModeListener(listener: (from: String, to: String) -> Unit) {
        listeners.add(listener)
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

    /** The execution mode is immutable in-app: Live is the only supported mode. */
    fun setByUser(mode: String) {
        require(mode == LIVE) { "Live is the only supported execution mode" }
        val previous = current()
        prefs?.edit()?.putString(LEGACY_MODE_KEY, LIVE)?.commit()
        if (previous != mode) {
            TradeHistory.event(JournalEvent(System.currentTimeMillis(), EventType.ACTIVITY, "MARKET", ModeTimeline.summary(previous, mode)))
            for (listener in listeners) {
                try { listener(previous, mode) } catch (_: Exception) { /* one failing listener must not block the others */ }
            }
        }
    }
}
