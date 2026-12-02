package com.scalper.bot.history

import android.content.Context
import android.util.Log
import java.io.File
import java.io.OutputStream
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.Executors

enum class ExportKind(val label: String, val slug: String) { LOGS("Trade logs", "trade-logs"), JOURNAL("Trade journal", "trade-journal") }
enum class ExportFormat(val extension: String, val mime: String) { TXT("txt", "text/plain"), PDF("pdf", "application/pdf") }
enum class ExportRange(val label: String, val days: Long?) { TODAY("Today", 1), WEEK("7 days", 7), ALL("All", null) }

/** Process-wide access to the permanent history. Writes happen in order on one background thread. */
object TradeHistory {
    private val writer = Executors.newSingleThreadExecutor { Thread(it, "trade-history").apply { isDaemon = true } }
    @Volatile private var archive: LogArchive? = null

    @Synchronized
    fun init(context: Context) {
        if (archive == null) archive = LogArchive(File(context.applicationContext.filesDir, "history"))
    }

    fun record(message: String, atMs: Long = System.currentTimeMillis()) {
        val a = archive ?: return
        writer.execute {
            try { a.append(message, atMs) } catch (e: Exception) { Log.w("TradeHistory", "Could not save a log line", e) }
        }
    }

    /** Waits until every queued line is on disk. */
    private fun flush() { writer.submit {}.get() }

    fun recent(limit: Int): List<LogLine> {
        val a = archive ?: return emptyList()
        return try { flush(); a.recent(limit) } catch (e: Exception) { Log.w("TradeHistory", "Could not read history", e); emptyList() }
    }

    fun sizeBytes(): Long = archive?.sizeBytes() ?: 0L

    /** Writes the requested document. Call off the main thread. */
    fun export(
        out: OutputStream,
        kind: ExportKind,
        format: ExportFormat,
        range: ExportRange,
        journal: () -> Pair<List<com.scalper.bot.agents.TradeReport>, List<String>>,
        zone: ZoneId = ZoneId.systemDefault()
    ) {
        val since = range.days?.let { LocalDate.now(zone).minusDays(it - 1) }
        val title = "JP SIGMA FX ${kind.label} (${range.label})"
        fun emit(lines: Sequence<String>) {
            when (format) {
                ExportFormat.PDF -> PdfTextWriter.write(out, title, lines)
                ExportFormat.TXT -> {
                    val w = out.bufferedWriter(Charsets.UTF_8)
                    w.appendLine(title)
                    lines.forEach { w.appendLine(it) }
                    w.flush()
                }
            }
        }
        when (kind) {
            ExportKind.LOGS -> {
                val a = checkNotNull(archive) { "History is not initialised" }
                flush()
                a.read(since) { seq -> emit(seq.map { ReportFormat.log(it, zone) }) }
            }
            ExportKind.JOURNAL -> {
                val (reports, orders) = journal()
                val from = since?.atStartOfDay(zone)?.toInstant()?.toEpochMilli() ?: Long.MIN_VALUE
                emit(ReportFormat.journal(reports.filter { it.atMs >= from }, orders, zone))
            }
        }
    }
}
