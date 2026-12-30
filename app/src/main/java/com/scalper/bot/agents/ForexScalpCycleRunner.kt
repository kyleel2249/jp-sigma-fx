package com.scalper.bot.agents

import com.scalper.bot.data.ExecutionRepository
import com.scalper.bot.data.MarketRepository
import com.scalper.bot.data.TradingModeStore
import com.scalper.bot.risk.OrderIntent
import com.scalper.bot.strategy.Series
import com.scalper.bot.trading.DeptDecision
import com.scalper.bot.trading.ForexScalpStrategy
import com.scalper.bot.trading.GbpUsdStrategyLock
import com.scalper.bot.trading.OrderLedger
import com.scalper.bot.trading.TradingDept
import com.scalper.bot.trading.TradingUniverse
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap

data class ForexScalpCycleReport(
    val symbol: String, val decision: DeptDecision, val session: String?,
    val executionStatus: String, val executionMessage: String, val m5Bars: Int, val m1Bars: Int
)

/** Independent GBPUSD M5/M1 scalper; only completed, fresh Bitget perpetual candles can create an order. */
object ForexScalpCycleRunner {
    private const val M5_MS = 300_000L
    private const val M1_MS = 60_000L
    private val handled = ConcurrentHashMap<String, Long>()
    private fun closed(rows: List<com.scalper.bot.data.Kline>, interval: Long, now: Long) =
        rows.filter { it.t + interval <= now }

    suspend fun run(symbol: String, capitalUsd: Double, leverage: Int): ForexScalpCycleReport? {
        val pair = GbpUsdStrategyLock.canonicalSymbol(
            com.scalper.bot.data.ForexMarketUniverse.normaliseBitgetForexCfdSymbol(symbol))
        if (pair != TradingUniverse.ONLY_SYMBOL || !GbpUsdStrategyLock.isGbpUsd(pair) ||
            !TradingUniverse.allows(pair)) return null
        val session = SessionRuntime.current()?.name
        if (session !in setOf("LONDON", "NEW_YORK")) {
            return ForexScalpCycleReport(pair, DeptDecision(null, "GBP scalping is restricted to London and New York."),
                session, "SESSION_CLOSED", "Waiting for the London or New York session.", 0, 0)
        }
        if (!com.scalper.bot.trading.SelectedPairs.allowsPair(symbol) &&
            !com.scalper.bot.trading.SelectedPairs.allowsPair(pair)) {
            return ForexScalpCycleReport(pair, DeptDecision(null, "$pair is not selected for scalping."),
                session, "PAIR_NOT_SELECTED", "Enable GBPUSDUSDT in the scalping pair selection.", 0, 0)
        }
        val now = System.currentTimeMillis()
        val m5 = closed(MarketRepository.forexKlines(pair, "5m", 300), M5_MS, now)
        val m1 = closed(MarketRepository.forexKlines(pair, "1m", 300), M1_MS, now)
        val decision = ForexScalpStrategy.evaluate(Series.from(m5), Series.from(m1))
        if (m5.size < ForexScalpStrategy.MIN_M5_BARS || m1.size < ForexScalpStrategy.MIN_M1_BARS) {
            return ForexScalpCycleReport(pair, decision, session, "DATA_UNAVAILABLE",
                "Insufficient validated closed M5/M1 candles; no order was submitted.", m5.size, m1.size)
        }
        if (now - (m5.last().t + M5_MS) > 3 * M5_MS || now - (m1.last().t + M1_MS) > 3 * M1_MS) {
            return ForexScalpCycleReport(pair, DeptDecision(null, "GBP scalp candle feed is stale."),
                session, "DATA_UNAVAILABLE", "Stale closed M5/M1 candles; no order was submitted.", m5.size, m1.size)
        }
        val signal = decision.signal ?: return ForexScalpCycleReport(
            pair, decision, session, "NO_SIGNAL", decision.note, m5.size, m1.size)
        if (signal.dept != TradingDept.SCALPING || signal.botId != ForexScalpStrategy.BOT_ID ||
            ForexScalpStrategy.TAG !in signal.tags) {
            return ForexScalpCycleReport(pair, decision, session, "ASSIGNMENT_MISMATCH",
                "Signal did not originate from the assigned GBP scalping strategy.", m5.size, m1.size)
        }
        val key = "$pair:${signal.side}"
        val recorded = OrderLedger.history().any {
            it.symbol == pair && it.strategyId == ForexScalpStrategy.STRATEGY_ID &&
                it.side.equals(signal.side, true) && it.createdAt >= signal.barT
        }
        if (handled[key] == signal.barT || recorded) {
            handled[key] = signal.barT
            return ForexScalpCycleReport(pair, decision, session, "ALREADY_HANDLED",
                "This M1 confirmation has already been submitted or recorded.", m5.size, m1.size)
        }
        val evidence = JSONObject().apply {
            put("observedAtMs", now); put("setupType", "gbpusd_m5_m1_ema_pullback_momentum")
            put("symbol", pair); put("strategyId", ForexScalpStrategy.STRATEGY_ID)
            put("botId", ForexScalpStrategy.BOT_ID); put("side", signal.side)
            put("session", session); put("sessionGateAllowed", true); put("closedCandlesOnly", true)
            put("m5Trend", true); put("m1Pullback", true); put("m1Momentum", true)
            put("m5Bars", m5.size); put("m1Bars", m1.size); put("signalId", signal.setupId)
            put("tags", org.json.JSONArray(signal.tags)); put("reasons", org.json.JSONArray(signal.reasons))
        }
        handled[key] = signal.barT
        val mode = TradingModeStore.current()
        val result = ExecutionRepository.placeOrder(
            OrderIntent(pair, "Bitget", signal.side, capitalUsd, leverage, signal.tpPercent, signal.slPercent),
            requestedMode = mode, agent = ForexScalpStrategy.BOT_ID, botName = ForexScalpStrategy.BOT_NAME,
            strategyId = ForexScalpStrategy.STRATEGY_ID, session = session, sessionEvidence = evidence)
        if (!result.accepted && !result.message.contains("uncertain", true) &&
            !result.message.contains("ambiguous", true)) handled.remove(key, signal.barT)
        val status = when {
            result.accepted && mode == TradingModeStore.LIVE -> "LIVE_ACCEPTED"
            result.accepted -> "ORDER_ACCEPTED"
            result.message.contains("uncertain", true) || result.message.contains("ambiguous", true) ||
                result.message.contains("unknown", true) -> "AMBIGUOUS_RECONCILIATION_REQUIRED"
            else -> "EXECUTION_REJECTED"
        }
        return ForexScalpCycleReport(pair, decision, session, status, result.message, m5.size, m1.size)
    }
}
