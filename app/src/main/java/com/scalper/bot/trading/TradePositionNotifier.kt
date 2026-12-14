package com.scalper.bot.trading

import android.content.Context
import com.scalper.bot.desk.DeskNotifier
import java.util.Locale
import kotlin.math.abs

/**
 * Human-readable trade lifecycle notifications. Values come from the local position model or confirmed exchange
 * ledger/history; a submitted order is never described as a filled position.
 */
object TradePositionNotifier {
    private fun fmt(value: Double, digits: Int = 4): String =
        if (value.isFinite()) String.format(Locale.US, "%,.${digits}f", value) else "—"

    private fun id(key: String, event: String): Int =
        (key.hashCode() * 31 + event.hashCode()).let { if (it == Int.MIN_VALUE) 1 else abs(it).coerceAtLeast(1) }

    fun demoOpened(context: Context, m: ManagedPosition) {
        val p = m.position
        val title = "DEMO POSITION OPEN • ${p.symbol} ${p.side}"
        val text = listOf(
            "Status: OPEN (Demo)",
            "Position: ${p.symbol} • ${p.side} • ${p.botName}",
            "Capital / margin: ${fmt(p.allocatedCapitalUsd, 2)} USDT",
            "Position amount: ${fmt(m.notionalUsd, 2)} USDT notional • ${m.leverage}x",
            "Entry: ${fmt(p.entryPrice)} • Mark: ${fmt(p.currentPrice)}",
            "Unrealised P/L: ${fmt(p.unrealizedPnlUsd)} USDT",
            "Take profit: ${fmt(p.takeProfitPrice)} • Stop: ${fmt(p.stopLossPrice)}",
            "Strategy: ${m.strategyId ?: "Manual / scanner"}"
        ).joinToString("\n")
        DeskNotifier.send(context, id(p.id, "demo-open"), title, text)
    }

    fun demoClosed(context: Context, m: ManagedPosition, exit: Double, net: Double, reason: String, mode: String) {
        val p = m.position
        val title = "${mode.uppercase(Locale.US)} POSITION CLOSED • ${p.symbol}"
        val text = listOf(
            "Status: CLOSED • ${p.side}",
            "Position amount: ${fmt(m.notionalUsd, 2)} USDT notional",
            "Capital / margin: ${fmt(p.allocatedCapitalUsd, 2)} USDT • ${m.leverage}x",
            "Entry: ${fmt(p.entryPrice)} • Exit: ${fmt(exit)}",
            "Realised net P/L: ${fmt(net)} USDT",
            "Result: ${if (net >= 0.0) "PROFIT" else "LOSS"}",
            "Reason: ${reason}"
        ).joinToString("\n")
        DeskNotifier.send(context, id(p.id, "demo-close"), title, text)
    }

    fun liveOpened(context: Context, e: LedgerEntry) {
        val title = "LIVE POSITION OPEN • ${e.symbol} ${e.side}"
        val text = listOf(
            "Status: CONFIRMED OPEN on exchange",
            "Position: ${e.symbol} • ${e.side} • ${e.botName}",
            "Capital / margin: ${fmt(e.capitalUsd, 2)} USDT",
            "Position amount: ${fmt(e.notionalUsd, 2)} USDT notional • ${e.leverage}x",
            "Entry price: ${e.entryPrice?.let { fmt(it) } ?: "exchange confirmed; price pending"}",
            "Unrealised P/L: awaiting live mark-price reconciliation",
            "Protection: ${if (e.protectionVerified) "verified" else "verification pending"}",
            "Order: ${e.exchangeOrderId ?: e.clientOrderId}"
        ).joinToString("\n")
        DeskNotifier.send(context, id(e.clientOrderId, "live-open"), title, text)
    }

    fun liveAwaitingClosePnl(context: Context, e: LedgerEntry) {
        val text = listOf(
            "Status: CLOSED on exchange",
            "Position: ${e.symbol} • ${e.side}",
            "Capital / margin: ${fmt(e.capitalUsd, 2)} USDT",
            "Position amount: ${fmt(e.notionalUsd, 2)} USDT notional • ${e.leverage}x",
            "Realised P/L: retrieving confirmed exchange history; no estimate shown.",
            "Order: ${e.exchangeOrderId ?: e.clientOrderId}"
        ).joinToString("\n")
        DeskNotifier.send(context, id(e.clientOrderId, "live-close-pending"), "LIVE POSITION CLOSED • ${e.symbol}", text)
    }

    fun liveRejected(context: Context, e: LedgerEntry) {
        val text = listOf(
            "Status: REJECTED • no confirmed position opened",
            "Requested: ${e.symbol} • ${e.side}",
            "Capital: ${fmt(e.capitalUsd, 2)} USDT • Notional: ${fmt(e.notionalUsd, 2)} USDT",
            "Reason: ${e.note.ifBlank { "Exchange rejected or order was not accepted." }}"
        ).joinToString("\n")
        DeskNotifier.send(context, id(e.clientOrderId, "live-rejected"), "LIVE ORDER REJECTED • ${e.symbol}", text)
    }

    fun liveClosed(context: Context, e: LedgerEntry, closed: ClosedPosition, net: Double, movePct: Double) {
        val text = listOf(
            "Status: CLOSED • confirmed from exchange history",
            "Position: ${e.symbol} • ${e.side}",
            "Capital / margin: ${fmt(e.capitalUsd, 2)} USDT",
            "Position amount: ${fmt(e.notionalUsd, 2)} USDT notional • ${e.leverage}x",
            "Entry: ${fmt(closed.openAvg)} • Exit: ${fmt(closed.closeAvg)}",
            "Realised net P/L: ${fmt(net)} USDT",
            "Price move: ${fmt(movePct, 3)}%",
            "Exchange gross P/L: ${fmt(closed.pnl)} USDT"
        ).joinToString("\n")
        DeskNotifier.send(context, id(e.clientOrderId, "live-close-final"), "LIVE POSITION RESULT • ${e.symbol}", text)
    }
}
