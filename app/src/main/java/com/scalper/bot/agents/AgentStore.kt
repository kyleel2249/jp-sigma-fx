package com.scalper.bot.agents

import com.scalper.bot.strategy.StrategyCodec
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Saves strategy results, the hypothesis ledger and trade reports to one JSON file in app-private storage,
 * so good strategies are reused and bad ideas are remembered across launches. Contains no credentials.
 * Loading treats the file as untrusted: malformed or invalid entries are skipped, never executed.
 */
class AgentStore(private val file: File) {
    @Synchronized
    fun save(book: StrategyBook, ledger: HypothesisLedger, reports: List<TradeReport>) {
        val root = JSONObject().put("v", 1)
        root.put("book", JSONArray().also { a ->
            book.snapshot().forEach { e ->
                a.put(
                    JSONObject().put("spec", StrategyCodec.specToJson(e.spec)).put("status", e.status.name)
                        .put("dd", e.backtestMaxDd).put("outcomes", JSONArray(e.outcomes.takeLast(200)))
                )
            }
        })
        root.put("ledger", JSONArray().also { a ->
            ledger.entries().forEach { l ->
                a.put(
                    JSONObject().put("fp", l.fingerprint).put("id", l.specId).put("sym", l.symbol).put("reg", l.regime)
                        .put("stage", l.stage).put("why", l.reason).put("at", l.atMs).put("parent", l.parentId ?: JSONObject.NULL)
                )
            }
        })
        root.put("reports", JSONArray().also { a -> reports.take(200).forEach { a.put(reportToJson(it)) } })
        val tmp = File(file.parentFile, file.name + ".tmp")
        tmp.writeText(root.toString())
        if (!tmp.renameTo(file)) { file.writeText(root.toString()); tmp.delete() }
    }

    /** Restores into [book] and [ledger]; returns the saved trade reports (newest first). */
    @Synchronized
    fun load(book: StrategyBook, ledger: HypothesisLedger): List<TradeReport> {
        if (!file.exists()) return emptyList()
        return try {
            val root = JSONObject(file.readText())
            val b = root.optJSONArray("book") ?: JSONArray()
            for (i in 0 until b.length()) {
                val o = b.getJSONObject(i)
                val spec = StrategyCodec.specFromJson(o.getJSONObject("spec")) ?: continue
                val status = try { StrategyStatus.valueOf(o.getString("status")) } catch (e: Exception) { continue }
                val oc = o.optJSONArray("outcomes") ?: JSONArray()
                book.restore(spec, status, o.optDouble("dd", 0.0), (0 until oc.length()).map { oc.getDouble(it) })
            }
            val l = root.optJSONArray("ledger") ?: JSONArray()
            ledger.restore((0 until l.length()).mapNotNull { i ->
                try {
                    val o = l.getJSONObject(i)
                    LedgerEntry(o.getString("fp"), o.getString("id"), o.getString("sym"), o.getString("reg"), o.getString("stage"),
                        o.getString("why"), o.getLong("at"), if (o.isNull("parent")) null else o.getString("parent"))
                } catch (e: Exception) { null }
            })
            val r = root.optJSONArray("reports") ?: JSONArray()
            (0 until r.length()).mapNotNull { i -> try { reportFromJson(r.getJSONObject(i)) } catch (e: Exception) { null } }
        } catch (e: Exception) {
            emptyList() // corrupt file: start clean rather than crash or trust it
        }
    }

    private fun reportToJson(r: TradeReport) = JSONObject()
        .put("id", r.id).put("at", r.atMs).put("sym", r.symbol).put("brk", r.broker).put("side", r.side)
        .put("sid", r.strategyId ?: JSONObject.NULL).put("entry", r.entryPrice).put("exit", r.exitPrice)
        .put("pct", r.pnlPct).put("usd", r.pnlUsd).put("why", r.exitReason).put("mode", r.dataMode)
        .put("panel", JSONArray(r.panel)).put("pf", r.expectedPf ?: JSONObject.NULL).put("notes", JSONArray(r.notes)).put("executionMode", r.executionMode)

    private fun strings(a: JSONArray) = (0 until a.length()).map { a.getString(it) }

    private fun reportFromJson(o: JSONObject) = TradeReport(
        o.getString("id"), o.getLong("at"), o.getString("sym"), o.getString("brk"), o.getString("side"),
        if (o.isNull("sid")) null else o.getString("sid"), o.getDouble("entry"), o.getDouble("exit"),
        o.getDouble("pct"), o.getDouble("usd"), o.getString("why"), o.getString("mode"),
        strings(o.getJSONArray("panel")), if (o.isNull("pf")) null else o.getDouble("pf"), strings(o.getJSONArray("notes")), o.optString("executionMode", "DEMO")
    )
}
