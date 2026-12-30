package com.scalper.bot.trading

import com.scalper.bot.accounting.LedgerTrade
import java.util.Locale
import kotlin.math.abs

/** Why a closed trade won or lost, stated only from recorded fills, costs and the order's own levels. */
object TradeInsights {
    private const val MATCH_MS = 3 * 60_000L
    private const val LEVEL_TOLERANCE = 0.0005

    private fun isLong(side: String) = side.uppercase().let { it == "LONG" || it == "BUY" }
    private fun num(d: Double) = String.format(Locale.US, if (abs(d) >= 100.0) "%.2f" else "%.5f", d)
    private fun usd(d: Double) = String.format(Locale.US, "%+.4f USD", d)

    /** The app's own order that opened [trade], or null when it cannot be matched with confidence. */
    fun orderFor(trade: LedgerTrade, orders: List<LedgerEntry>): LedgerEntry? =
        if (trade.entryDerived) null else orders
            .filter { it.symbol == trade.symbol && isLong(it.side) == isLong(trade.side) && abs(it.createdAt - trade.openedAtMs) <= MATCH_MS }
            .minByOrNull { abs(it.createdAt - trade.openedAtMs) }

    fun reasons(trade: LedgerTrade, order: LedgerEntry?): List<String> {
        val long = isLong(trade.side)
        val out = ArrayList<String>()
        if (trade.entryAvg > 0.0 && trade.exitAvg > 0.0) {
            val move = (trade.exitAvg - trade.entryAvg) / trade.entryAvg * 100.0
            val favour = if (long) move else -move
            val direction = when { favour > 0 -> "in favour of"; favour < 0 -> "against"; else -> "flat for" }
            out += "Price went from ${num(trade.entryAvg)} to ${num(trade.exitAvg)} (${String.format(Locale.US, "%+.3f", move)}%), $direction this ${if (long) "long" else "short"}."
        }
        if (order != null) {
            val tp = order.wantedTpPrice ?: order.tpPrice
                ?: order.tpPercent.takeIf { it > 0.0 }?.let { trade.entryAvg * (1 + (if (long) it else -it) / 100.0) }
            val stop = order.trailingStopPrice ?: order.wantedStopPrice
            val sign = if (long) 1.0 else -1.0
            out += when {
                tp != null && (trade.exitAvg - tp) * sign >= -tp * LEVEL_TOLERANCE -> "Exit reached the take-profit near ${num(tp)}."
                stop != null && (trade.exitAvg - stop) * sign <= stop * LEVEL_TOLERANCE -> "Exit was at or beyond the stop near ${num(stop)}."
                stop != null -> "Closed between the stop and the take-profit (manual close or exchange action)."
                else -> "Closed before take-profit with no stop recorded (manual close or exchange action)."
            }
        }
        if (trade.grossPnl > 0.0 && trade.net < 0.0) out += "Price gain of ${usd(trade.grossPnl)} was smaller than the costs, so the trade ended in a loss."
        if (trade.fees > 0.0) out += "Trading fees: ${usd(-trade.fees)}."
        if (trade.funding != 0.0) out += "Funding ${if (trade.funding > 0) "added" else "cost"} ${usd(trade.funding)}."
        val minutes = (trade.closedAtMs - trade.openedAtMs) / 60_000L
        if (minutes >= 0 && !trade.entryDerived) out += "Held for ${if (minutes >= 60) "${minutes / 60}h ${minutes % 60}m" else "${minutes}m"}."
        if (order != null && order.botName.isNotBlank()) out += "Opened by ${order.botName}${order.strategyId?.let { " ($it)" } ?: ""}."
        if (order == null) out += "The opening order could not be matched, so TP/stop and strategy are not stated."
        if (!trade.feesKnown) out += "Some fee details are missing; the net is provisional."
        return out
    }
}
