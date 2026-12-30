package com.scalper.bot.agents

import com.scalper.bot.data.ExecutionRepository
import com.scalper.bot.data.MarketRepository
import com.scalper.bot.data.TradingModeStore
import com.scalper.bot.risk.OrderIntent
import com.scalper.bot.strategy.Series
import com.scalper.bot.trading.GoldStrategy
import com.scalper.bot.trading.ExecutionRouter
import com.scalper.bot.trading.OrderState
import com.scalper.bot.trading.PairStore
import com.scalper.bot.trading.OrderLedger
import com.scalper.bot.trading.TradingDept
import com.scalper.bot.trading.TradingUniverse
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import org.json.JSONObject

data class GoldEngineResult(val strategyId: String, val decision: com.scalper.bot.trading.DeptDecision, val executionStatus: String, val executionMessage: String)
data class GoldCycleReport(val symbol: String, val session: String?, val results: List<GoldEngineResult>, val h1Bars: Int, val m5Bars: Int, val m1Bars: Int)

/**
 * Which environments are armed when a Gold setup qualifies. A real order is sent only while Live auto-trading is on;
 * with Demo alone the same setup goes to the simulator. Read at submission time, so stopping the bot is honoured.
 */
interface GoldExecutionGate {
    val liveArmed: Boolean
    val demoArmed: Boolean
    fun demoTaken(setupId: String): Boolean
    fun demoClaim(setupId: String)
    suspend fun demoSettle(setupId: String, filled: Boolean, message: String)
}

/** Executes Gold day and scalp engines on real, completed Bitget candles through the shared order pipeline. */
object GoldAgentCycleRunner {
    private const val H1 = 3_600_000L
    private const val M5 = 300_000L
    private const val M1 = 60_000L
    private val handled = java.util.concurrent.ConcurrentHashMap<String, Long>()
    private fun closed(rows: List<com.scalper.bot.data.Kline>, interval: Long, now: Long) = rows.filter { it.t + interval <= now }
    private fun h4(rows: List<com.scalper.bot.data.Kline>): Series {
        val groups = rows.indices.groupBy { rows[it].t / (4L * H1) }.toSortedMap().values
            .filter { it.size == 4 && rows[it.last()].t - rows[it.first()].t == 3L * H1 }
        return Series(LongArray(groups.size) { rows[groups[it].first()].t },
            DoubleArray(groups.size) { rows[groups[it].first()].o },
            DoubleArray(groups.size) { g -> groups[g].maxOf { rows[it].h } },
            DoubleArray(groups.size) { g -> groups[g].minOf { rows[it].l } },
            DoubleArray(groups.size) { rows[groups[it].last()].c },
            DoubleArray(groups.size) { g -> groups[g].sumOf { rows[it].v } })
    }

    suspend fun run(symbol: String, capitalUsd: Double, leverage: Int, gate: GoldExecutionGate): GoldCycleReport? {
        val pair = symbol.trim().uppercase()
        if (pair != GoldStrategy.SYMBOL || !TradingUniverse.allows(pair)) return null
        val session = SessionRuntime.current()?.name
        // Every FX-week session is eligible: the Gold setups decide, not the clock. Only a closed market pauses entries.
        if (session == null) return GoldCycleReport(pair, session, emptyList(), 0, 0, 0)
        val now = System.currentTimeMillis()
        val h1 = closed(MarketRepository.klines(pair, "Bitget", "1h", 420), H1, now)
        val m5 = closed(MarketRepository.klines(pair, "Bitget", "5m", 420), M5, now)
        val m1 = closed(MarketRepository.klines(pair, "Bitget", "1m", 420), M1, now)
        if (h1.size < 55 || m5.size < 55 || m1.size < 40 ||
            now - (h1.last().t + H1) > 2 * H1 || now - (m5.last().t + M5) > 6 * M5 || now - (m1.last().t + M1) > 3 * M1)
            return GoldCycleReport(pair, session, emptyList(), h1.size, m5.size, m1.size)
        val decisions = listOfNotNull(
            if (pair in PairStore.selection.day) GoldStrategy.DAY_STRATEGY_ID to GoldStrategy.evaluateDay(h4(h1), Series.from(h1), Series.from(m5)) else null,
            if (pair in PairStore.selection.scalping) GoldStrategy.SCALP_STRATEGY_ID to GoldStrategy.evaluateScalp(Series.from(m5), Series.from(m1)) else null
        )
        val results = ArrayList<GoldEngineResult>()
        for ((strategyId, decision) in decisions) {
            val signal = decision.signal
            if (signal == null) { results += GoldEngineResult(strategyId, decision, "NO_SIGNAL", decision.note); continue }
            if (!GoldStrategy.signalMatchesAssignment(strategyId, signal)) {
                results += GoldEngineResult(strategyId, decision, "ASSIGNMENT_MISMATCH",
                    "Signal does not belong to the strategy's assigned Gold agent; no order was submitted.")
                continue
            }
            val live = gate.liveArmed
            if (!live && !gate.demoArmed) {
                results += GoldEngineResult(strategyId, decision, "STOPPED", "Auto-trading is off; no order was submitted.")
                continue
            }
            val key = "${if (live) "LIVE" else "DEMO"}:$strategyId:$pair:${signal.side}"
            val agentId = if (signal.dept == TradingDept.DAY) GoldStrategy.DAY_AGENT_ID else GoldStrategy.SCALP_AGENT_ID
            // A definitely rejected order opened nothing, so it does not count as this candle's submission.
            val alreadyHandled = if (live) handled[key] == signal.barT || OrderLedger.history().any {
                it.symbol == pair && it.strategyId == strategyId && it.side == signal.side && it.createdAt >= signal.barT &&
                    it.state != OrderState.REJECTED
            } else handled[key] == signal.barT || gate.demoTaken(signal.setupId)
            if (alreadyHandled) {
                handled[key] = signal.barT
                results += GoldEngineResult(strategyId, decision, "ALREADY_HANDLED", "Confirmation candle already submitted or recorded.")
                continue
            }
            val skillAssignments = SkillRegistry.forCycle(agentId, listOf(GoldStrategy.DAY_AGENT_ID, GoldStrategy.SCALP_AGENT_ID))
            val skillDocuments = SkillRegistry.loadDocuments(skillAssignments.values.flatten())
            val evidence = JSONObject().apply {
                val isDay = strategyId == GoldStrategy.DAY_STRATEGY_ID
                put("observedAtMs", now)
                put("instrumentClass", "PRECIOUS_METAL")
                put("symbol", pair)
                put("side", signal.side)
                put("strategyId", strategyId)
                put("setupType", if (isDay) "gold_mtf_break_retest" else "gold_ema_momentum_scalp")
                put("botId", agentId)
                put("signalId", signal.setupId)
                put("session", session)
                put("sessionGateAllowed", true)
                put("closedCandlesOnly", true)
                if (isDay) {
                    put("h4Bias", signal.side.lowercase())
                    put("h1Bias", signal.side.lowercase())
                    put("h4TrendConfirmed", true)
                    put("h1CloseBreakout", true)
                    put("m5Retest", true)
                    put("m5Rejection", true)
                    put("m5RejectionDirection", signal.side.lowercase())
                } else {
                    put("m5Trend", true)
                    put("m1Pullback", true)
                    put("m1Momentum", true)
                }
                put("h1Bars", h1.size)
                put("m5Bars", m5.size)
                put("m1Bars", m1.size)
                put("assignedSkills", org.json.JSONArray(skillAssignments[agentId].orEmpty()))
                put("loadedSkillDocuments", skillDocuments.size)
                put("tags", org.json.JSONArray(signal.tags))
                put("reasons", org.json.JSONArray(signal.reasons))
            }
            handled[key] = signal.barT
            val intent = OrderIntent(pair, "Bitget", signal.side, capitalUsd, leverage, signal.tpPercent, signal.slPercent)
            // Once sent, an order is followed through even if the bot is stopped meanwhile.
            results += withContext(NonCancellable) {
                if (live) {
                    val mode = TradingModeStore.current()
                    val result = ExecutionRepository.placeOrder(intent, requestedMode = mode,
                        agent = agentId, botName = signal.botName, strategyId = strategyId, session = session, sessionEvidence = evidence)
                    val unknown = listOf("uncertain", "ambiguous", "unknown").any { result.message.contains(it, ignoreCase = true) }
                    if (!result.accepted && !unknown) handled.remove(key, signal.barT)
                    val status = when {
                        result.accepted -> "LIVE_ACCEPTED"
                        unknown -> "AMBIGUOUS_RECONCILIATION_REQUIRED"
                        else -> "EXECUTION_REJECTED"
                    }
                    GoldEngineResult(strategyId, decision, status, result.message)
                } else {
                    gate.demoClaim(signal.setupId)
                    val fill = ExecutionRouter.submitDemoOnly(intent, signal.botName, strategyId, evidence)
                    gate.demoSettle(signal.setupId, fill.filled, fill.message)
                    if (!fill.filled && !fill.message.contains("unknown", ignoreCase = true)) handled.remove(key, signal.barT)
                    GoldEngineResult(strategyId, decision, if (fill.filled) "DEMO_FILLED" else "DEMO_NOT_FILLED", fill.message)
                }
            }
        }
        return GoldCycleReport(pair, session, results, h1.size, m5.size, m1.size)
    }
}
