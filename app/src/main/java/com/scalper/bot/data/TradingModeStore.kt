package com.scalper.bot.data

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import com.scalper.bot.history.EventType
import com.scalper.bot.history.JournalEvent
import com.scalper.bot.history.ModeTimeline
import com.scalper.bot.history.TradeHistory
import java.util.concurrent.CopyOnWriteArrayList

/** Live-only execution mode. Legacy simulated-account state is purged during startup. */
object TradingModeStore {
    const val DEMO = "demo"
    const val LIVE = "live"
    private const val WALLET_KEY = "demo_wallet_v2"
    private const val LEGACY_BALANCE_KEY = "demo_balance_usd"
    @Volatile private var prefs: android.content.SharedPreferences? = null
    private val listeners = CopyOnWriteArrayList<(String, String) -> Unit>()

    fun init(context: Context) {
        if (prefs == null) synchronized(this) {
            if (prefs == null) prefs = context.applicationContext.getSharedPreferences("jp_sigma_execution", Context.MODE_PRIVATE)
        }
    }

    fun current(): String = LIVE

    /**
     * True once, on the first start of this build, on a phone that was not already on Live. Whatever was running
     * there was practice, so it must never resume with real money.
     */
    @Synchronized
    fun consumeDemoCutover(): Boolean {
        val p = prefs ?: return false
        val hadLegacyState = p.contains(WALLET_KEY) || p.contains(LEGACY_BALANCE_KEY) || p.getString("mode", null) != LIVE
        // Purge the obsolete local paper wallet and force the only supported execution mode.
        p.edit().putString("mode", LIVE).remove(WALLET_KEY).remove(LEGACY_BALANCE_KEY).remove("mirror_demo_to_live").commit()
        walletCache = null
        return hadLegacyState
    }

    /**
     * Called with (previous, new) whenever the account is switched between Demo and Live, so the trading loop and every
     * record can move to the new account at once instead of waiting for their next pass.
     */
    fun addModeListener(listener: (from: String, to: String) -> Unit) {
        listeners.add(listener)
    }

    /** Bumped on every Demo money movement so screens showing the wallet redraw. */
    private var walletVersion by mutableIntStateOf(0)
    @Volatile private var walletCache: DemoWallet? = null

    /** The Demo account's own money. The Live exchange account is never read or modified here. */
    @Synchronized
    fun demoWallet(): DemoWallet {
        walletVersion // observed by Compose
        walletCache?.let { return it }
        val p = prefs ?: return DemoWallet()
        val loaded = p.getString(WALLET_KEY, null)?.let { DemoWallet.decode(it) }
            ?: DemoWallet.fromLegacy(p.getFloat(LEGACY_BALANCE_KEY, DemoWallet.START_USD.toFloat()).toDouble())
        walletCache = loaded
        return loaded
    }

    fun demoBalanceUsd(): Double = demoWallet().balanceUsd

    private fun save(next: DemoWallet) {
        walletCache = next
        prefs?.edit()?.putString(WALLET_KEY, next.encode())?.apply()
        walletVersion++
    }

    @Synchronized
    fun recordDemoRealized(pnlUsd: Double) = save(demoWallet().realize(pnlUsd))

    /** Adds paper money. Returns why it was refused, or null when added. */
    @Synchronized
    fun refillDemo(amountUsd: Double, kind: DemoEntryKind = DemoEntryKind.REFILL): String? {
        val wallet = demoWallet()
        wallet.refillRefusal(amountUsd)?.let { return it }
        save(wallet.refill(amountUsd, System.currentTimeMillis(), kind))
        return null
    }

    @Synchronized
    fun withdrawDemo(amountUsd: Double, lockedUsd: Double): String? {
        val wallet = demoWallet()
        wallet.withdrawRefusal(amountUsd, lockedUsd)?.let { return it }
        save(wallet.withdraw(amountUsd, lockedUsd, System.currentTimeMillis()))
        return null
    }

    @Synchronized
    fun setDemoAutoRefill(auto: AutoRefill) = save(demoWallet().withAuto(auto))

    /** Applies auto refill ahead of an entry. Returns the amount added, or null when nothing was needed. */
    @Synchronized
    fun autoRefillDemo(requiredUsd: Double, lockedUsd: Double): Double? {
        val amount = demoWallet().autoRefillAmount(requiredUsd, lockedUsd) ?: return null
        return if (refillDemo(amount, DemoEntryKind.AUTO_REFILL) == null) amount else null
    }

    /** Restores the paper account to its starting equity for a fresh test run. */
    @Synchronized
    fun resetDemoBalance() = save(demoWallet().reset(System.currentTimeMillis()))

    fun pendingLiveOrder(): String? = prefs?.getString("pending_live_order", null)

    fun setPendingLiveOrder(orderSummary: String) {
        require(orderSummary.isNotBlank())
        prefs?.edit()?.putString("pending_live_order", orderSummary)?.apply()
    }

    /** Clear only after the user has reconciled the order/position in the broker terminal. */
    fun clearPendingLiveOrder() {
        prefs?.edit()?.remove("pending_live_order")?.apply()
    }

    /**
     * The only way the account changes, and only ever from the user's own confirmed tap. Nothing in the app may call
     * this on its own (ModeSwitchGuardTest enforces it). Saved with commit() so a killed process cannot fall back to
     * the previous account.
     */
    fun setByUser(mode: String) {
        require(mode == LIVE) { "Unsupported execution mode" }
        val previous = current()
        prefs?.edit()?.putString("mode", mode)?.commit()
        if (previous != mode) {
            // The complete session package tags every log line and event with the account that was selected at that
            // moment. It rebuilds that from these switch records, so each switch is written to the journal here.
            TradeHistory.event(JournalEvent(System.currentTimeMillis(), EventType.ACTIVITY, "MARKET", ModeTimeline.summary(previous, mode)))
            for (listener in listeners) {
                try { listener(previous, mode) } catch (_: Exception) { /* one failing listener must not block the switch or the others */ }
            }
        }
    }
}
