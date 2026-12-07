package com.scalper.bot.runner

import com.scalper.bot.data.DirectMarketData
import com.scalper.bot.strategy.Series
import com.scalper.bot.trading.DayCouncilMinutes
import com.scalper.bot.trading.DayTradingSquad
import com.scalper.bot.trading.TradingDept
import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration
import kotlin.system.exitProcess

private val client: HttpClient = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(15)).build()

private fun send(request: HttpRequest): HttpResponse<String> = client.send(request, HttpResponse.BodyHandlers.ofString())

private fun get(url: String): String? {
    val response = send(HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofSeconds(20)).GET().build())
    return if (response.statusCode() == 200) response.body() else null
}

/** Scans the Day Trading pairs once on closed candles with the app's squad and returns the signals found. */
private fun scan(nowMs: Long): Pair<JSONArray, Int> {
    val signals = JSONArray()
    var read = 0
    val dept = TradingDept.DAY
    for (symbol in dept.pairs) {
        try {
            val url = DirectMarketData.klinesUrl("bitget", symbol, dept.interval, dept.candles) ?: continue
            val bars = get(url)?.let { DirectMarketData.parseKlines("bitget", it) }?.sortedBy { it.t } ?: continue
            val closed = bars.filter { it.t + 15 * 60_000L <= nowMs }
            if (closed.size < 200 || nowMs - closed.last().t > 40 * 60_000L) {
                println("$symbol: not enough fresh history (${closed.size} bars)")
                continue
            }
            read++
            val decision = DayTradingSquad.evaluate(Series.from(closed))
            val s = decision.signal
            if (s == null) {
                println("$symbol: no setup\n${DayCouncilMinutes.of(decision)}")
                continue
            }
            println("$symbol: ${s.side} by ${s.botName}, score ${s.score}\n${DayCouncilMinutes.of(decision)}")
            signals.put(JSONObject().put("symbol", symbol).put("side", s.side).put("botId", s.botId).put("score", s.score)
                .put("barT", s.barT).put("tpPercent", s.tpPercent).put("slPercent", s.slPercent).put("tags", JSONArray(s.tags))
                .apply {
                    decision.council?.let { c ->
                        put("consensus", c.consensus).put("supporters", JSONArray(c.supporters)).put("dissenters", JSONArray(c.dissenters))
                    }
                })
        } catch (e: Exception) {
            println("$symbol: ${e.javaClass.simpleName}")
        }
    }
    return signals to read
}

fun main() {
    val (signals, read) = scan(System.currentTimeMillis())
    println("Scanned $read pair(s); ${signals.length()} signal(s).")
    if (read == 0) {
        // The CI workflow only smoke-runs the runner to prove it compiles and starts. GitHub-hosted runners are often refused by
        // the exchange, so no market data there must not fail the build. The scheduled runner still exits 1 when it reads nothing.
        if (System.getenv("GITHUB_WORKFLOW") == "CI") {
            println("Smoke run: no market data was reachable from this runner; the runner compiled and started.")
            return
        }
        exitProcess(1)
    }
    val base = System.getenv("BACKEND_BASE_URL")?.trim()?.trimEnd('/').orEmpty()
    val token = System.getenv("DEPT_RUNNER_TOKEN").orEmpty()
    if (!base.startsWith("https://") || token.length < 32) {
        println("Dry run: set BACKEND_BASE_URL and DEPT_RUNNER_TOKEN (32+ characters) to report to the backend.")
        return
    }
    val body = JSONObject().put("signals", signals).toString()
    val response = send(HttpRequest.newBuilder(URI.create("$base/api/strategy/dept-run")).timeout(Duration.ofSeconds(60))
        .header("content-type", "application/json").header("x-dept-runner-token", token)
        .POST(HttpRequest.BodyPublishers.ofString(body)).build())
    println("Backend ${response.statusCode()}: ${response.body().take(2000)}")
    if (response.statusCode() != 200) exitProcess(1)
}
