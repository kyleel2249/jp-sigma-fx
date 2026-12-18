package com.scalper.bot.history

import com.scalper.bot.trading.FilterDiagnostics
import com.scalper.bot.agents.TradeReport
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** Turns stored history into the plain-text lines used by both the TXT and PDF downloads. */
object ReportFormat {
    private val stamp = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss xxx", Locale.US)

    fun time(atMs: Long, zone: ZoneId): String = stamp.format(Instant.ofEpochMilli(atMs).atZone(zone))

    private fun num(d: Double, dp: Int) = String.format(Locale.US, "%.${dp}f", d)

    fun log(line: LogLine, zone: ZoneId): String = "${time(line.atMs, zone)}  ${line.message}"

    private fun event(e: JournalEvent, zone: ZoneId): Sequence<String> = sequence {
        yield("${time(e.atMs, zone)}  [${e.type}] ${e.symbol}  ${e.summary}")
        e.details.forEach { yield("    $it") }
    }

    fun events(events: Sequence<JournalEvent>, zone: ZoneId): Sequence<String> = sequence {
        yield("")
        yield("ACTIVITY AND LEARNING TIMELINE (sessions, study, entries, reports, new ideas, rewrites, discards)")
        events.forEach { yieldAll(event(it, zone)) }
    }

    fun ledger(discarded: Sequence<JournalEvent>, zone: ZoneId, diagnostics: List<String> = FilterDiagnostics.current()): Sequence<String> = sequence {
        yield("JP SIGMA FX - HYPOTHESIS LEDGER (every discarded idea)")
        var n = 0
        discarded.forEach { n++; yieldAll(event(it, zone)) }
        yield("Total discarded ideas: $n")
        if (diagnostics.isNotEmpty()) {
            yield("")
            yield("WHICH FILTERS ARE STOPPING IDEAS (all recorded ideas; nothing is loosened automatically)")
            diagnostics.forEach { yield(it) }
        }
    }

    /** [reports] in any order; printed oldest first, Demo and Live totalled separately. */
    fun journal(reports: List<TradeReport>, orders: List<String>, zone: ZoneId): Sequence<String> = sequence {
        yield("JP SIGMA FX - TRADE JOURNAL")
        yield("Closed trades recorded: ${reports.size}")
        reports.groupBy { it.executionMode.uppercase(Locale.US) }.toSortedMap().forEach { (mode, list) ->
            val wins = list.count { it.pnlUsd > 0.0 }
            yield("$mode: ${list.size} trades, ${wins} wins (${num(wins * 100.0 / list.size, 1)}%), net ${num(list.sumOf { it.pnlUsd }, 4)} USDT")
        }
        yield("")
        reports.sortedBy { it.atMs }.forEachIndexed { i, r ->
            yield("#${i + 1}  ${time(r.atMs, zone)}  ${r.executionMode}  ${r.broker} ${r.symbol} ${r.side}")
            yield("    entry ${r.entryPrice}  exit ${r.exitPrice}  PnL ${num(r.pnlUsd, 4)} USDT (${num(r.pnlPct, 3)}%)  ${r.exitReason}")
            yield("    strategy: ${r.strategyId ?: "none"}  data: ${r.dataMode}")
            yield("    probability estimate: ${r.probabilityPct?.let { "${num(it, 1)}% historical out-of-sample win rate from ${r.probabilitySampleTrades} trades" } ?: "not available (no out-of-sample sample)"}")
            yield("    responsible bots/agents: ${r.responsibleAgents.ifEmpty { listOf("not attributed") }.joinToString(", ")}")
            yield("    strategies/tactics: ${r.tactics.ifEmpty { listOf(r.strategyId ?: "not recorded") }.joinToString("; ")}")
            r.analysis.forEach { yield("    analysis: $it") }
            r.recommendations.forEach { yield("    recommendation: $it") }
            r.panel.forEach { yield("    panel: $it") }
            r.notes.forEach { yield("    note: $it") }
            yield("")
        }
        if (orders.isNotEmpty()) {
            yield("LIVE ORDER RECORDS (${orders.size})")
            orders.forEach { yield(it) }
        }
    }
}
