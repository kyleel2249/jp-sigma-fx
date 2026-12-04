package com.scalper.bot.agents

import org.json.JSONObject
import java.io.File

/** Permanent append-only trade journal (one JSON object per line). The in-app list is only a recent window of it. */
class JournalArchive(private val file: File) {
    private var ids: HashSet<String>? = null

    /** Folder the permanent history files live in; the Critic record sits beside the journal. */
    val directory: File? get() = file.parentFile

    private fun known(): HashSet<String> = ids ?: HashSet(all().map { it.id }).also { ids = it }

    /** Appends reports not already stored. */
    @Synchronized
    fun add(reports: List<TradeReport>) {
        val seen = known()
        val fresh = reports.filter { it.id !in seen }.distinctBy { it.id }
        if (fresh.isEmpty()) return
        file.parentFile?.mkdirs()
        // A leading newline isolates a line left half written by a process kill.
        val torn = file.length() > 0L && !file.readText().endsWith("\n")
        file.appendText((if (torn) "\n" else "") + fresh.joinToString("") { TradeReportJson.toJson(it).toString() + "\n" })
        fresh.forEach { seen += it.id }
    }

    /** Every stored report, oldest append first. Unreadable lines are skipped, never deleted. */
    @Synchronized
    fun all(): List<TradeReport> {
        if (!file.isFile) return emptyList()
        return file.readLines().mapNotNull { line ->
            try { TradeReportJson.fromJson(JSONObject(line)) } catch (e: Exception) { null }
        }
    }
}
