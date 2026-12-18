package com.scalper.bot.runner

import com.scalper.bot.data.DirectMarketData
import com.scalper.bot.data.ForexMarketUniverse
import com.scalper.bot.strategy.Series
import com.scalper.bot.trading.DayCouncilMinutes
import com.scalper.bot.trading.DayTradingSquad
import com.scalper.bot.trading.EntryPolicy
import com.scalper.bot.trading.MarketEvidence
import com.scalper.bot.trading.QuoteEvidence
import com.scalper.bot.trading.VoteCount
import com.scalper.bot.trading.VotingAgents
import com.scalper.bot.trading.TradingDept
import com.scalper.bot.trading.TradingUniverse
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration
import kotlin.system.exitProcess

private val client: HttpClient = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(15)).build()

private fun send(request: HttpRequest): HttpResponse<String> = client.send(request, HttpResponse.BodyHandlers.ofString())

private fun get(url: String, runnerToken: String? = null): String? {
    val builder = HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofSeconds(20)).GET()
    if (!runnerToken.isNullOrBlank()) builder.header("x-dept-runner-token", runnerToken)
    val response = send(builder.build())
    if (response.statusCode() != 200) println("GET $url -> HTTP ${response.statusCode()}")
    return if (response.statusCode() == 200) response.body() else null
}

private data class ScanRow(val symbol: String, val result: String)

/** Adds a per-pair table to the GitHub Actions run page. Does nothing outside Actions. */
private fun writeStepSummary(rows: List<ScanRow>, read: Int, signalCount: Int) {
    val path = System.getenv("GITHUB_STEP_SUMMARY")?.takeIf { it.isNotBlank() } ?: return
    val table = rows.joinToString("") { "| ${it.symbol} | ${it.result.replace("|", "/")} |\n" }
    try {
        File(path).appendText("### Department scan: $read pair(s) read, $signalCount signal(s)\n\n| Pair | Result |\n| --- | --- |\n$table\n")
    } catch (e: Exception) {
        println("Run summary not written: ${e.javaClass.simpleName}")
    }
}

/** Scans the Day Trading pairs once on closed candles with the app's squad and returns the signals found. */
private fun scan(nowMs: Long, selectedPairs: List<String>): Pair<JSONArray, Int> {
    val signals = JSONArray()
    val rows = mutableListOf<ScanRow>()
    var read = 0
    val dept = TradingDept.DAY
    // The runner is a separate process: its only authority is the server-synced selected-pair list.
    for (symbol in TradingUniverse.clean(selectedPairs)) {
        try {
            // The configured name first, then the exchange's alternate name for the same market.
            val bars = ForexMarketUniverse.contractCandidates(symbol).firstNotNullOfOrNull { candidate ->
                val url = DirectMarketData.klinesUrl("bitget", candidate, dept.interval, dept.candles) ?: return@firstNotNullOfOrNull null
                get(url)?.let { DirectMarketData.parseKlines("bitget", it) }?.sortedBy { it.t }?.takeIf { it.isNotEmpty() }
                    ?.also { if (candidate != symbol) println("$symbol: Bitget serves this market as $candidate") }
            }
            if (bars == null) {
                println("$symbol: no candles from Bitget under ${ForexMarketUniverse.contractCandidates(symbol).joinToString(" or ")}")
                rows += ScanRow(symbol, "Skipped: Bitget returned no candles")
                continue
            }
            val closed = bars.filter { it.t + 15 * 60_000L <= nowMs }
            if (closed.size < 200 || nowMs - closed.last().t > 40 * 60_000L) {
                println("$symbol: not enough fresh history (${closed.size} bars)")
                rows += ScanRow(symbol, "Skipped: not enough fresh history (${closed.size} bars)")
                continue
            }
            read++
            val series = Series.from(closed)
            val decision = DayTradingSquad.evaluate(series)
            val s = decision.signal
            if (s == null) {
                println("$symbol: no setup\n${DayCouncilMinutes.of(decision)}")
                rows += ScanRow(symbol, "No setup")
                continue
            }
            // The same independent agents the app polls. The runner has candles only, so order flow abstains and there is no quote.
            val vote = VoteCount.tally(s.direction, VotingAgents.poll(MarketEvidence(series), QuoteEvidence(series.c[series.size - 1]), s.slPercent))
            println("$symbol: ${s.side} by ${s.botName}, score ${s.score}\n${DayCouncilMinutes.of(decision)}")
            println("Independent agent vote: ${vote.outcome}: ${vote.reason}")
            vote.ballots.forEach { println("  ${it.agent}: ${it.gate?.let { ok -> if (ok) "PASS" else "FAIL" } ?: when (it.direction) { 1 -> "LONG"; -1 -> "SHORT"; else -> "ABSTAIN" }} - ${it.evidence}") }
            rows += ScanRow(symbol, "${s.side} by ${s.botName}, score ${s.score}; agent vote ${vote.outcome}")
            signals.put(JSONObject().put("symbol", symbol).put("side", s.side).put("botId", s.botId).put("score", s.score)
                .put("agentVote", vote.outcome.name)
                .put("barT", s.barT).put("tpPercent", s.tpPercent).put("slPercent", s.slPercent).put("tags", JSONArray(s.tags))
                .apply {
                    decision.council?.let { c ->
                        put("consensus", c.consensus).put("supporters", JSONArray(c.supporters)).put("dissenters", JSONArray(c.dissenters))
                    }
                })
        } catch (e: Exception) {
            println("$symbol: ${e.javaClass.simpleName}")
            rows += ScanRow(symbol, "Error: ${e.javaClass.simpleName}")
        }
    }
    writeStepSummary(rows, read, signals.length())
    return signals to read
}

fun main() {
    val base = System.getenv("BACKEND_BASE_URL")?.trim()?.trimEnd('/').orEmpty()
    val token = System.getenv("DEPT_RUNNER_TOKEN").orEmpty()
    if (!base.startsWith("https://") || token.length < 32) {
        println("No authenticated selected-pair source; refusing to scan an assumed/default universe.")
        exitProcess(1)
    }
    val selectionBody = get("$base/api/strategy/dept-run", token)
        ?: run { println("Selected-pair lookup failed; refusing to scan."); exitProcess(1) }
    val selectionJson = JSONObject(selectionBody)
    if (!selectionJson.optBoolean("ok")) { println("Selected-pair lookup rejected; refusing to scan."); exitProcess(1) }
    val selected = selectionJson.optJSONArray("symbols") ?: JSONArray()
    val selectedPairs = (0 until selected.length()).map { selected.getString(it) }
    if (selectedPairs.isEmpty()) {
        println("No trading pairs are selected. Nothing will be analysed or scanned.")
        return
    }
    // Same entry policy as the app: OPEN unless ENTRY_POLICY=STRICT is set for this run.
    EntryPolicy.attach(System.getenv("ENTRY_POLICY")?.trim()?.uppercase()) {}
    println("Entry policy: ${EntryPolicy.mode}; selected pairs: ${selectedPairs.joinToString()}")
    val (signals, read) = scan(System.currentTimeMillis(), selectedPairs)
    println("Scanned $read selected pair(s); ${signals.length()} signal(s).")
    if (read == 0) exitProcess(1)
    val body = JSONObject().put("signals", signals).toString()
    val response = send(HttpRequest.newBuilder(URI.create("$base/api/strategy/dept-run")).timeout(Duration.ofSeconds(60))
        .header("content-type", "application/json").header("x-dept-runner-token", token)
        .POST(HttpRequest.BodyPublishers.ofString(body)).build())
    println("Backend ${response.statusCode()}: ${response.body().take(2000)}")
    if (response.statusCode() != 200) exitProcess(1)
}
