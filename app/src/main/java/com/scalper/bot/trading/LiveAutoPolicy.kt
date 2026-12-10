package com.scalper.bot.trading

import com.scalper.bot.data.TradingModeStore
import java.time.DayOfWeek
import java.time.Instant
import java.time.ZoneOffset

/** Live auto-trading is started only by the Auto switch on this phone. These rules decide when it may act. */
object LiveAutoPolicy {
    const val WEEKEND_REASON = "Live entries are closed on Saturday and Sunday (UTC). They reopen Monday 00:00 UTC."

    /** Selecting Live while Auto is running must not start Live trading: the switch has to be turned on again. */
    fun stopsOnSwitch(autoRunning: Boolean, to: String): Boolean = autoRunning && to == TradingModeStore.LIVE

    /** Same window the server applies. Orders sent from the phone never reach the server, so it is enforced here too. */
    fun weekendClosed(nowMs: Long): Boolean {
        val day = Instant.ofEpochMilli(nowMs).atZone(ZoneOffset.UTC).dayOfWeek
        return day == DayOfWeek.SATURDAY || day == DayOfWeek.SUNDAY
    }

    /** What would currently stop a Live auto order, in plain words. Empty when nothing known is in the way. */
    fun blockers(nowMs: Long, phoneExecution: Boolean, hasKeys: Boolean, marketContextOk: Boolean): List<String> {
        val out = ArrayList<String>()
        if (weekendClosed(nowMs)) out += WEEKEND_REASON
        else if (!SessionSchedule.status(nowMs).canTrade) {
            val (next, at) = SessionSchedule.upcoming(nowMs)
            val minutes = (at - nowMs) / 60_000L
            out += "No London or New York session is open. ${next.label} opens in ${minutes / 60}h ${minutes % 60}m."
        }
        if (!hasKeys) out += "No Bitget keys are saved on this phone (Assets > API vault), so no order can be sent from it."
        if (!phoneExecution) out += "Device execution is off: department orders cannot be sent, and other orders fail whenever Bitget refuses the server."
        if (!marketContextOk) out += "Market context (Twelve Data) is unavailable, so strategy and FX retest orders are vetoed until the server has TWELVE_DATA_API_KEY."
        return out
    }
}
