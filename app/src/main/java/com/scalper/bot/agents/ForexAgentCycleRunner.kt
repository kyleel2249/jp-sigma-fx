package com.scalper.bot.agents

import com.scalper.bot.data.ApiClient
import com.scalper.bot.data.AuthRepository
import com.scalper.bot.data.ExecutionRepository
import com.scalper.bot.risk.OrderIntent
import com.scalper.bot.trading.TradingUniverse
import com.scalper.bot.data.ForexMarketUniverse
import com.scalper.bot.data.MarketRepository
import com.scalper.bot.data.TradingModeStore
import com.scalper.bot.strategy.Series
import com.scalper.bot.trading.AgentVoteGate
import com.scalper.bot.trading.DayTradingSquad
import com.scalper.bot.trading.DeptDecision
import com.scalper.bot.trading.ForexCfdGovernance
import com.scalper.bot.trading.ForexEntryFilters
import com.scalper.bot.trading.ForexPairStore
import org.json.JSONObject
import java.util.UUID

data class ForexCycleReport(
    val symbol: String,
    val decision: DeptDecision,
    val session: String?,
    val executionStatus: String,
    val executionMessage: String,
    val h1Bars: Int,
    val m5Bars: Int,
    val skillAssignments: Map<String, List<String>> = SkillRegistry.forCycle("day_vector", com.scalper.bot.trading.ForexStrategyAssignments.assignedBotIds()),
    val skillDocuments: Map<String, String> = SkillRegistry.loadDocuments(skillAssignments.values.flatten())
)

/**
 * Dedicated FX Day squad runner. Runs the five-agent council on validated candles; Bitget CFDs use the server's
 * account-aware CFD route in Demo or Live, while Twelve Data spot FX remains Demo-only.
 */
object ForexAgentCycleRunner {
    suspend fun run(symbol: String, capitalUsd: Double, leverage: Int): ForexCycleReport? {
        val pair = ForexMarketUniverse.normaliseBitgetForexCfdSymbol(symbol)
        if (!ForexMarketUniverse.isForexStrategyPair(pair)) return null
        val session = SessionRuntime.current()?.name
        if (session !in setOf("LONDON", "NEW_YORK")) {
            return ForexCycleReport(pair, DeptDecision(null, "Forex execution is outside London/New York sessions"),
                session, "WAITING", "Outside configured Forex execution sessions", 0, 0)
        }
        val h1 = MarketRepository.forexKlines(pair, "1h", 420)
        val m5 = MarketRepository.forexKlines(pair, "5m", 300)
        if (h1.isEmpty() || m5.isEmpty()) {
            return ForexCycleReport(pair, DeptDecision(null, "FX market data unavailable; no simulated candles are permitted"),
                session, "DATA_UNAVAILABLE", "Validated FX H1/M5 candles unavailable", h1.size, m5.size)
        }
        if (System.currentTimeMillis() - h1.last().t > 2 * 60 * 60_000L ||
            System.currentTimeMillis() - m5.last().t > 6 * 60_000L) {
            return ForexCycleReport(pair, DeptDecision(null, "Bitget CFD H1/M5 candles are stale"),
                session, "DATA_UNAVAILABLE", "Stale CFD candles; no order was submitted.", h1.size, m5.size)
        }
        val decision = DayTradingSquad.evaluateForex(pair, Series.from(h1), Series.from(m5))
        val signal = decision.signal ?: return ForexCycleReport(pair, decision, session, "NO_SIGNAL", decision.note, h1.size, m5.size)
        com.scalper.bot.trading.DeptRecords.currencyBlackout(ForexEntryFilters.currencies(pair), System.currentTimeMillis())?.let {
            return ForexCycleReport(pair, decision, session, "NEWS_BLACKOUT", "Oracle: $it", h1.size, m5.size)
        }
        if (ForexMarketUniverse.isBitgetForexCfd(pair)) {
            if (pair !in ForexPairStore.selection.day) return ForexCycleReport(pair, decision, session, "PAIR_NOT_SELECTED",
                "$pair is not enabled in the Forex Day selector.", h1.size, m5.size)
            val evidence = JSONObject().apply {
                put("observedAtMs", System.currentTimeMillis())
                put("h4Bias", signal.side)
                put("h1CloseBreakout", true)
                put("m5Retest", true)
                put("m5Rejection", true)
            }
            ForexCfdGovernance.attach(pair,"FOREX:MTF_BREAK_RETEST",
                "H4 EMA20/EMA50 directional structure and H1 close-confirmed breakout",
                "M5 retest and rejection of the broken H4 structural zone",
                "Directional H1 close plus M5 rejection confirms momentum")
            val intent = OrderIntent(pair, "Bitget", signal.side, capitalUsd, leverage, signal.tpPercent, signal.slPercent)
            val mode = TradingModeStore.current()
            val result = ExecutionRepository.placeForexCfdOrder(
                intent, requestedMode = mode, botName = signal.botName, botId = signal.botId,
                strategyId = "FOREX:MTF_BREAK_RETEST", session = session ?: "CLOSED",
                sessionEvidence = evidence, agent = "forex"
            )
            val status = when {
                result.accepted && mode == TradingModeStore.LIVE -> "LIVE_ACCEPTED"
                result.accepted -> "DEMO_OPENED"
                result.message.contains("uncertain", ignoreCase = true) -> "AMBIGUOUS_RECONCILIATION_REQUIRED"
                else -> "SERVER_REJECTED"
            }
            return ForexCycleReport(pair, decision, session, status, result.message, h1.size, m5.size)
        }
        if (ForexMarketUniverse.isBitgetForexPerpetual(pair)) {
            if (!TradingUniverse.allows(pair)) return ForexCycleReport(pair, decision, session, "PAIR_NOT_SELECTED",
                "$pair is an exchange contract and must be enabled in the Day Trading pair selection.", h1.size, m5.size)
            val intent = OrderIntent(pair, "Bitget", signal.side, capitalUsd, leverage, signal.tpPercent, signal.slPercent)
            val evidence = JSONObject().apply {
                put("observedAtMs", System.currentTimeMillis())
                put("h4Bias", signal.side)
                put("h1CloseBreakout", true)
                put("m5Retest", true)
                put("m5Rejection", true)
            }
            val mode = TradingModeStore.current()
            ForexCfdGovernance.attach(pair, "FOREX:MTF_BREAK_RETEST",
                "H4 EMA20/EMA50 directional structure and H1 close-confirmed breakout",
                "M5 retest and rejection of the broken H4 structural zone",
                "Directional H1 close plus M5 rejection confirms momentum")
            val result = ExecutionRepository.placeOrder(intent, requestedMode = mode, agent = "forex",
                botName = signal.botName, strategyId = "FOREX:MTF_BREAK_RETEST",
                session = session, sessionEvidence = evidence)
            val status = when {
                !result.accepted -> "SERVER_REJECTED"
                mode == TradingModeStore.LIVE -> "LIVE_ACCEPTED"
                else -> "DEMO_OPENED"
            }
            return ForexCycleReport(pair, decision, session, status, result.message, h1.size, m5.size)
        }
        if (TradingModeStore.current() == TradingModeStore.LIVE) {
            return ForexCycleReport(pair, decision, session, "PAPER_ONLY",
                "Spot FX live execution is disabled until an FX-capable broker is integrated.", h1.size, m5.size)
        }
        val token = AuthRepository.idToken()
            ?: return ForexCycleReport(pair, decision, session, "AUTH_REQUIRED", "Sign in to submit the Forex Demo intent to server approval.", h1.size, m5.size)
        AgentVoteGate.review(OrderIntent(pair, "Bitget", signal.side, capitalUsd, leverage, signal.tpPercent, signal.slPercent),
            "FOREX:MTF_BREAK_RETEST", TradingModeStore.DEMO)?.let {
            return ForexCycleReport(pair, decision, session, "VOTE_REJECTED", it, h1.size, m5.size)
        }
        val payload = JSONObject().apply {
            put("requestedMode", "demo")
            put("clientOrderId", UUID.randomUUID().toString())
            put("strategyId", "FOREX:MTF_BREAK_RETEST")
            put("symbol", pair)
            put("side", signal.side)
            put("botId", signal.botId)
            put("capitalUsd", capitalUsd)
            put("leverage", leverage)
            put("tpPercent", signal.tpPercent)
            put("slPercent", signal.slPercent)
            put("session", session)
            put("sessionEvidence", JSONObject().apply {
                put("observedAtMs", System.currentTimeMillis())
                put("h4Bias", signal.side)
                put("h1CloseBreakout", true)
                put("m5Retest", true)
                put("m5Rejection", true)
            })
        }.toString()
        return try {
            val response = ApiClient.postJson("/api/orders/forex", payload, token)
            val body = JSONObject(response.body)
            val accepted = response.code in 200..299 && body.optBoolean("ok", false)
            ForexCycleReport(pair, decision, session, if (accepted) "DEMO_OPENED" else "SERVER_REJECTED",
                body.optString("message", body.optString("error", "Forex order was not accepted")), h1.size, m5.size)
        } catch (e: Exception) {
            ForexCycleReport(pair, decision, session, "SUBMISSION_FAILED", e.message ?: "Forex order submission failed", h1.size, m5.size)
        }
    }
}
