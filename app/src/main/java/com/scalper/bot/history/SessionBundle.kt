package com.scalper.bot.history

import com.scalper.bot.agents.TradeReport
import com.scalper.bot.trading.SessionSchedule
import java.time.ZoneId
import java.util.Locale

/** One order-ledger record, already formatted, with the account (DEMO or LIVE) it belongs to. */
data class OrderLine(val atMs: Long, val mode: String, val text: String)

/**
 * Which account (DEMO or LIVE) the app was on at any moment, rebuilt from the Demo/Live switches it recorded.
 * Before the first recorded switch the account is the one that switch moved away from; with no switch at all it is
 * the account that is selected now.
 */
class ModeTimeline(events: List<JournalEvent>, modeNow: String) {
    class Switch(val atMs: Long, val from: String, val to: String)

    private val now = modeNow.uppercase(Locale.US)

    val switches: List<Switch> = events.mapNotNull { e ->
        val m = PATTERN.find(e.summary) ?: return@mapNotNull null
        Switch(e.atMs, m.groupValues[1], m.groupValues[2])
    }.sortedBy { it.atMs }

    fun at(atMs: Long): String = switches.lastOrNull { it.atMs <= atMs }?.to ?: switches.firstOrNull()?.from ?: now

    fun between(fromMs: Long, toMs: Long): List<Switch> = switches.filter { it.atMs in fromMs..toMs }

    companion object {
        const val TAG = "[MODE SWITCH]"
        private val PATTERN = Regex("""^\[MODE SWITCH]\s+(DEMO|LIVE)\s*->\s*(DEMO|LIVE)""")

        fun summary(from: String, to: String): String = "$TAG ${from.uppercase(Locale.US)} -> ${to.uppercase(Locale.US)}"
    }
}

/**
 * Everything a finished session produced. Each source is a plain list, or a lazy function for the large log history, so
 * the package can be built (and tested) without Android.
 */
class BundleSources(
    val journal: List<TradeReport>,
    val events: List<JournalEvent>,
    val modeSwitches: List<JournalEvent>,
    val orders: List<OrderLine>,
    val desk: List<DeskLine>,
    val departments: List<DeskLine>,
    val openPositions: List<String>,
    val logs: () -> Sequence<LogLine>,
    val modeNow: String,
    val demoBalanceUsd: Double? = null,
    /** Minutes of the trade council that sat on this session. */
    val council: List<String> = emptyList(),
    /** Every evaluation, rejection and order step of the session. */
    val audit: List<AuditRecord> = emptyList(),
    /** The Strategy Lab: latest backtest verdicts, market evaluation and forward tests. */
    val lab: List<String> = emptyList()
)

/**
 * The single PDF written after every trading session: the session report, trade journal, order records, hypothesis
 * ledger, desk and department records, the activity timeline and the complete log, with Demo and Live kept apart.
 * Nothing is left out when one source cannot be read; that part says so and the rest of the package is still written.
 */
object SessionBundle {
    /** Time after the closing bell for exits and closes to be recorded. */
    const val GRACE_MS = 2 * 60_000L
    private const val RULE = "=============================================================================="

    val PARTS: List<String> = listOf(
        "Session report: results, every trade and its strategies, Critic rewrites, discarded and new ideas, activity",
        "Demo and Live accounts: results, orders and mode switches kept apart",
        "Trade journal and order records",
        "Hypothesis ledger: every discarded idea",
        "Desk paper journal",
        "Department trade records",
        "Activity and learning timeline",
        "Complete trade log",
        "Trade council minutes: every trade graded, approvals and disapprovals, rulings and action items",
        "Decision audit: every evaluation, who rejected and why, failed conditions, technical failures, order lifecycles",
        "Strategy Lab: backtest verdicts, market evaluation, established strategies and forward tests"
    )

    private fun num(d: Double, dp: Int) = String.format(Locale.US, "%.${dp}f", d)

    private fun summary(label: String, list: List<TradeReport>): String {
        if (list.isEmpty()) return "$label: no closed trades in this session"
        val wins = list.count { it.pnlUsd > 0.0 }
        val won = list.filter { it.pnlUsd > 0.0 }.sumOf { it.pnlUsd }
        val lost = -list.filter { it.pnlUsd < 0.0 }.sumOf { it.pnlUsd }
        val pf = if (lost > 0.0) num(won / lost, 2) else if (won > 0.0) "no losses" else "n/a"
        return "$label: ${list.size} trades, $wins wins (${num(wins * 100.0 / list.size, 1)}%), net ${num(list.sumOf { it.pnlUsd }, 4)} USDT, profit factor $pf"
    }

    private fun part(n: Int, title: String, body: () -> Sequence<String>): Sequence<String> = sequence {
        yield("")
        yield(RULE)
        yield("PART $n - ${title.uppercase(Locale.US)}")
        yield(RULE)
        // Iterate here rather than with yieldAll: yieldAll hands the inner iterator to the caller, so an exception thrown
        // while reading a source would escape this try and abort the whole package.
        try {
            for (line in body()) yield(line)
        } catch (e: Exception) {
            yield("[This part could not be read completely: ${e.message ?: e.javaClass.simpleName}]")
        }
    }

    fun lines(window: SessionWindow, previousEndMs: Long, zone: ZoneId, s: BundleSources, generatedAtMs: Long = System.currentTimeMillis()): Sequence<String> {
        val from = window.startMs - SessionSchedule.STUDY_LEAD_MS
        val to = window.endMs + GRACE_MS
        val modes = ModeTimeline(s.modeSwitches, s.modeNow)
        val closed = s.journal.filter { it.atMs in window.startMs..window.endMs }.sortedBy { it.atMs }
        val orders = s.orders.filter { it.atMs in from..to }.sortedBy { it.atMs }
        val desk = s.desk.filter { it.atMs in from..to }.sortedBy { it.atMs }
        val departments = s.departments.filter { it.atMs in from..to }.sortedBy { it.atMs }
        val events = s.events.filter { it.atMs in from..to }.sortedBy { it.atMs }
        val discarded = events.filter { it.type == EventType.DISCARDED }
        val demoClosed = closed.count { it.executionMode.equals("DEMO", ignoreCase = true) }
        val liveClosed = closed.count { it.executionMode.equals("LIVE", ignoreCase = true) }

        return sequence {
            yield("JP SIGMA FX - COMPLETE ${window.session.label.uppercase(Locale.US)} SESSION PACKAGE")
            yield("One PDF: session report, trade journal, order records, hypothesis ledger, desk and department records, timeline, full logs and the Strategy Lab.")
            yield("Session window: ${ReportFormat.time(window.startMs, zone)} to ${ReportFormat.time(window.endMs, zone)}")
            yield("Records also cover the study hour before the open (from ${ReportFormat.time(from, zone)}) and the close grace (to ${ReportFormat.time(to, zone)}).")
            yield("Written: ${ReportFormat.time(generatedAtMs, zone)}    Account selected when written: ${s.modeNow.uppercase(Locale.US)}")
            yield("")
            yield("CONTENTS")
            PARTS.forEachIndexed { i, title -> yield("  ${i + 1}. $title") }
            yield("")
            yield("AT A GLANCE")
            yield("Closed trades: ${closed.size} (DEMO $demoClosed, LIVE $liveClosed)   Order records: ${orders.size}")
            yield("Desk paper trades: ${desk.size}   Department records: ${departments.size}")
            yield("Journal events: ${events.size}   Discarded ideas: ${discarded.size}   Mode switches: ${modes.between(from, to).size}")

            yieldAll(part(1, PARTS[0]) {
                SessionReport.lines(window, s.journal, s.events, s.openPositions, previousEndMs.coerceAtMost(window.startMs), zone)
            })

            yieldAll(part(2, PARTS[1]) {
                sequence {
                    yield("DEMO is the paper account and never sends an exchange order. LIVE is the exchange account.")
                    yield("Account selected at the start of the session: ${modes.at(window.startMs)}")
                    for (mode in listOf("DEMO", "LIVE")) {
                        val trades = closed.filter { it.executionMode.equals(mode, ignoreCase = true) }
                        yield("")
                        yield("$mode ACCOUNT")
                        yield("  " + summary("closed trades", trades))
                        yield("  order records: ${orders.count { it.mode.equals(mode, ignoreCase = true) }}")
                        yield("  positions still open when written: ${s.openPositions.count { it.startsWith("$mode ") }}")
                        trades.groupBy { it.symbol }.toSortedMap().forEach { (symbol, list) -> yield("  " + summary(symbol, list)) }
                        if (mode == "DEMO" && s.demoBalanceUsd != null) yield("  paper balance when written: ${num(s.demoBalanceUsd, 2)} USDT")
                    }
                    val switched = modes.between(from, to)
                    yield("")
                    yield("MODE SWITCHES DURING THE SESSION (${switched.size})")
                    switched.forEach { yield("  ${ReportFormat.time(it.atMs, zone)}  ${it.from} -> ${it.to}") }
                }
            })

            yieldAll(part(3, PARTS[2]) {
                sequence {
                    yieldAll(ReportFormat.journal(closed, emptyList(), zone))
                    yield("ORDER RECORDS, DEMO AND LIVE (${orders.size})")
                    orders.forEach { yield(it.text) }
                }
            })

            yieldAll(part(4, PARTS[3]) { ReportFormat.ledger(discarded.asSequence(), zone) })

            yieldAll(part(5, PARTS[4]) {
                sequence {
                    yield("Forward paper trades of the desk agents on live Bitget candles. They never send an exchange order and never touch the DEMO or LIVE account.")
                    yield("Closed desk paper trades in this session: ${desk.size}")
                    desk.forEach { yield(it.text) }
                }
            })

            yieldAll(part(6, PARTS[5]) {
                sequence {
                    yield("Closed Scalping and Day Trading department results recorded in this session: ${departments.size}")
                    departments.forEach { yield(it.text) }
                }
            })

            yieldAll(part(7, PARTS[6]) {
                sequence {
                    yield("Every journal event of the session in time order, tagged with the account that was selected.")
                    events.forEach { e ->
                        yield("${ReportFormat.time(e.atMs, zone)}  [${modes.at(e.atMs)}] [${e.type}] ${e.symbol}  ${e.summary}")
                        e.details.forEach { yield("    $it") }
                    }
                }
            })

            yieldAll(part(8, PARTS[7]) {
                sequence {
                    yield("Every log line of the session, each tagged with the account that was selected.")
                    var count = 0
                    for (line in s.logs()) {
                        count++
                        yield("[${modes.at(line.atMs)}] ${ReportFormat.log(line, zone)}")
                    }
                    yield("Total log lines: $count")
                }
            })

            yieldAll(part(9, PARTS[8]) {
                if (s.council.isEmpty()) sequenceOf("No council minutes were recorded for this session.") else s.council.asSequence()
            })
            yieldAll(part(10, PARTS[9]) { AuditReport.lines(s.audit.filter { it.atMs in from..to }, zone) })
            yieldAll(part(11, PARTS[10]) {
                if (s.lab.isEmpty()) sequenceOf("No Strategy Lab results are available.") else s.lab.asSequence()
            })
            yield("")
            yield("END OF SESSION PACKAGE")
        }
    }
}
