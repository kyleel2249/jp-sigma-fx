package com.scalper.bot.trading

/** Live auto-trading is started only by the Auto switch on this phone. */
object LiveAutoPolicy {
    /** Bitget USDT perpetuals trade 24/7; retained as a compatibility API and always false. */
    @Deprecated("Bitget perpetuals are not closed on weekends")
    fun weekendClosed(nowMs: Long): Boolean = false

    /** Operational blockers only. Market-data provider choice and spot-FX calendars are not execution vetoes. */
    fun blockers(nowMs: Long, phoneExecution: Boolean, hasKeys: Boolean, marketContextOk: Boolean): List<String> {
        val out = ArrayList<String>()
        if (!SessionSchedule.status(nowMs).canTrade) {
            val (next, at) = SessionSchedule.upcoming(nowMs)
            val minutes = (at - nowMs) / 60_000L
            out += "Outside the configured London/New York strategy sessions. " + next.label + " opens in " + (minutes / 60) + "h " + (minutes % 60) + "m."
        }
        if (!hasKeys) out += "No Bitget keys are saved on this phone (Assets > API vault), so no order can be sent from it."
        if (!phoneExecution) out += "Device execution is off: department orders cannot be sent, and other orders fail whenever Bitget refuses the server."
        return out
    }
}
