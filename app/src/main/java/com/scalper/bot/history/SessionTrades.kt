package com.scalper.bot.history

import com.scalper.bot.trading.LedgerEntry
import com.scalper.bot.trading.OrderState

/** A session report is written only when a trade was actually executed in the session, in Live or in Demo. */
object SessionTrades {
    private fun LedgerEntry.filled() = state == OrderState.CONFIRMED || state == OrderState.CLOSED

    /** An order opened and filled, or a position closed, between [fromMs] and [toMs]. Refused and unconfirmed orders do not count. */
    fun executed(fromMs: Long, toMs: Long, orders: List<LedgerEntry>, liveCloseTimes: List<Long>, demoFillTimes: List<Long>): Boolean {
        val window = fromMs..toMs
        return orders.any { it.filled() && it.createdAt in window } ||
            liveCloseTimes.any { it in window } || demoFillTimes.any { it in window }
    }

    /** True while an order from the session may still turn out to have filled. */
    fun unsettled(fromMs: Long, toMs: Long, orders: List<LedgerEntry>): Boolean =
        orders.any { it.unresolved && it.createdAt in fromMs..toMs }
}
