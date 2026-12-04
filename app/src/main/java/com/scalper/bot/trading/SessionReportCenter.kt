package com.scalper.bot.trading

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.app.NotificationCompat
import com.scalper.bot.AppGraph
import com.scalper.bot.data.TradingModeStore
import com.scalper.bot.MainActivity
import com.scalper.bot.history.ExportRange
import com.scalper.bot.history.PdfTextWriter
import com.scalper.bot.history.SessionReportNames
import com.scalper.bot.history.SessionReport
import com.scalper.bot.history.SessionWindow
import com.scalper.bot.history.TradeHistory
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * Writes a PDF report after every trading session, keeps it on the phone, and announces it with a notification and an
 * in-app pop-up. If Android stopped the app, missed sessions are reported the next time it runs.
 */
object SessionReportCenter {
    private const val CHECK_MS = 30_000L
    /** Time for Live closes and Demo exits at the bell to be recorded before the report is written. */
    private const val GRACE_MS = 2 * 60_000L
    private const val LOOKBACK_MS = 30L * 24 * 3600 * 1000
    private const val CHANNEL_ID = "session_reports"
    private const val KEEP_REPORTS = 90

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    @Volatile private var dir: File? = null
    private var prefs: SharedPreferences? = null

    /** Reports the user has not yet downloaded or dismissed, oldest first. Drives the pop-up. */
    var pending by mutableStateOf<List<String>>(emptyList())
        private set
    /** Every stored report file name, newest first. */
    var reports by mutableStateOf<List<String>>(emptyList())
        private set

    fun file(name: String): File? = dir?.let { File(it, name) }?.takeIf { it.isFile }

    /** Stored report names belonging to a period, newest first. */
    fun reportsIn(range: ExportRange, zone: ZoneId = ZoneId.systemDefault(), today: LocalDate = LocalDate.now(zone)): List<String> = reports.filter { name ->
        val date = SessionReportNames.date(name)
        if (date != null) range.containsDate(date, today) else range.contains(file(name)?.lastModified() ?: 0L, zone, today)
    }

    fun title(name: String): String = name.removePrefix("jp-sigma-session-").removeSuffix(".pdf").replace('_', ' ')

    @Synchronized
    fun start(context: Context) {
        if (dir != null) return
        val app = context.applicationContext
        dir = File(app.filesDir, "reports").apply { mkdirs() }
        val p = app.getSharedPreferences("jp_sigma_reports", Context.MODE_PRIVATE)
        prefs = p
        if (p.getLong("checked", 0L) == 0L) p.edit().putLong("checked", System.currentTimeMillis()).apply()
        refresh()
        pending = p.getString("pending", "").orEmpty().split('\n').filter { it.isNotEmpty() && file(it) != null }
        scope.launch {
            while (isActive) {
                try { check(app) } catch (c: CancellationException) { throw c } catch (e: Exception) { Log.w("SessionReport", "report failed", e) }
                delay(CHECK_MS)
            }
        }
    }

    fun dismiss(name: String) = updatePending(pending - name)

    private fun updatePending(next: List<String>) {
        pending = next
        prefs?.edit()?.putString("pending", next.joinToString("\n"))?.apply()
    }

    private fun refresh() {
        reports = (dir?.listFiles() ?: emptyArray()).filter { it.name.endsWith(".pdf") }.sortedByDescending { it.lastModified() }.map { it.name }
    }

    private suspend fun check(app: Context) {
        val p = prefs ?: return
        val now = System.currentTimeMillis()
        val checked = maxOf(p.getLong("checked", now), now - LOOKBACK_MS)
        for (window in SessionReport.ended(checked, now - GRACE_MS)) {
            val name = write(window, p.getLong("reported_end", window.startMs))
            if (name != null) {
                p.edit().putLong("reported_end", window.endMs).apply()
                withContext(Dispatchers.Main.immediate) {
                    refresh()
                    updatePending((pending - name) + name)
                    AutoTradeController.log("[SESSION REPORT] ${window.session.label} session report is ready to download.")
                }
                notify(app, name)
            }
            p.edit().putLong("checked", window.endMs).apply()
        }
    }

    /** Returns the stored PDF filename, or null only when report storage is unavailable. */
    private suspend fun write(window: SessionWindow, previousEndMs: Long): String? {
        val folder = dir ?: return null
        val journal = withContext(Dispatchers.Main.immediate) { AppGraph.hub.fullJournal() }
        val open = withContext(Dispatchers.Main.immediate) {
            AutoTradeController.openPositions.map { it.position }.map { "DEMO ${it.symbol} ${it.side} entry ${it.entryPrice} unrealised ${it.unrealizedPnlUsd} USDT" } +
                OrderLedger.all().filter { it.mode == TradingModeStore.LIVE && it.active }.map { "LIVE ${it.symbol} ${it.side} state ${it.state} capital ${it.capitalUsd} x${it.leverage} strategy ${it.strategyId ?: "none"} protection verified=${it.protectionVerified}" }
        }
        return withContext(Dispatchers.IO) {
            val events = TradeHistory.eventsBetween(window.startMs - SessionSchedule.STUDY_LEAD_MS, window.endMs + GRACE_MS)
            val zone = ZoneId.systemDefault()
            // Emit a report for every completed market session, even when it had zero trades or decisions.
            val day = DateTimeFormatter.ofPattern("yyyy-MM-dd_HHmm", Locale.US).format(Instant.ofEpochMilli(window.endMs).atZone(zone))
            val name = "jp-sigma-session-${window.session.label.replace(' ', '-')}_$day.pdf"
            val tmp = File(folder, "$name.tmp")
            tmp.outputStream().use { out ->
                PdfTextWriter.write(out, "JP SIGMA FX ${window.session.label} session",
                    SessionReport.lines(window, journal, events, open, previousEndMs.coerceAtMost(window.startMs), zone))
            }
            check(tmp.renameTo(File(folder, name))) { "could not store $name" }
            (folder.listFiles() ?: emptyArray()).filter { it.name.endsWith(".pdf") }.sortedByDescending { it.lastModified() }
                .drop(KEEP_REPORTS).forEach { it.delete() }
            name
        }
    }

    private fun notify(context: Context, name: String) {
        try {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (nm.getNotificationChannel(CHANNEL_ID) == null) {
                nm.createNotificationChannel(NotificationChannel(CHANNEL_ID, "Session reports", NotificationManager.IMPORTANCE_HIGH))
            }
            val open = PendingIntent.getActivity(context, name.hashCode(),
                Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            nm.notify(name.hashCode(), NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle("Session report ready")
                .setContentText("Tap to download the PDF: ${title(name)}")
                .setAutoCancel(true)
                .setContentIntent(open)
                .build())
        } catch (e: Exception) {
            Log.w("SessionReport", "notification not shown", e) // permission denied: the in-app pop-up still appears
        }
    }
}
