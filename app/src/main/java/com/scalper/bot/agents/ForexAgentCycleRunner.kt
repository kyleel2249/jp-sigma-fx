package com.scalper.bot.agents

import com.scalper.bot.data.ApiClient
import com.scalper.bot.data.AuthRepository
import com.scalper.bot.data.ExecutionRepository
import com.scalper.bot.risk.OrderIntent
import com.scalper.bot.trading.TradingUniverse
import com.scalper.bot.trading.MarketCandle
import com.scalper.bot.trading.InstitutionalCandleIntelligence
import com.scalper.bot.trading.TrendAnalysisEngine
import com.scalper.bot.data.ForexMarketUniverse
import com.scalper.bot.data.MarketRepository
import com.scalper.bot.data.OrderBook
import com.scalper.bot.data.TradingModeStore
import com.scalper.bot.strategy.Series
import com.scalper.bot.trading.AgentVoteGate
import com.scalper.bot.trading.DayTradingSquad
import com.scalper.bot.trading.DeptDecision
import com.scalper.bot.trading.ForexCfdGovernance
import com.scalper.bot.trading.ForexEntryFilters
import com.scalper.bot.trading.ForexPairStore
import com.scalper.bot.trading.IctFibonacciConfluence
import com.scalper.bot.trading.toJson
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.min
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
 * account-aware CFD route, and a selected pair whose venue feed is empty is read from Twelve Data instead.
 */
object ForexAgentCycleRunner {
    private const val H1_MS = 60L * 60L * 1000L
    /** The last M5 confirmation sent per GBP/USD market, so a setup that stays in the confirmation window is not ordered twice. */
    private val handledSignals = java.util.concurrent.ConcurrentHashMap<String, Long>()
    private const val M15_MS = 15L * 60L * 1000L
    private const val M5_MS = 5L * 60L * 1000L
    private const val H4_MS = 4L * H1_MS

    /** Provider timestamps are candle-open times. Only candles whose close time has passed may form a signal. */
    internal fun closedKlines(bars: List<com.scalper.bot.data.Kline>, intervalMs: Long, nowMs: Long) =
        bars.filter { it.t + intervalMs <= nowMs }

    private fun marketCandles(bars: List<com.scalper.bot.data.Kline>): List<MarketCandle> =
        bars.map { MarketCandle(it.t, it.o, it.h, it.l, it.c, it.v) }

    private fun h4CandlesFromH1(bars: List<com.scalper.bot.data.Kline>): List<MarketCandle> {
        val groups = bars.indices.groupBy { bars[it].t / H4_MS }.toSortedMap().values
            .filter { it.size == 4 && bars[it.last()].t - bars[it.first()].t == 3L * H1_MS }
        return groups.map { group ->
            MarketCandle(
                bars[group.first()].t, bars[group.first()].o,
                group.maxOf { bars[it].h }, group.minOf { bars[it].l },
                bars[group.last()].c, group.sumOf { bars[it].v }
            )
        }
    }

    /**
     * Measures executable spread, size-aware book-walk slippage and quote-weighted imbalance from the live two-sided book.
     * Missing or insufficient depth stays null; it is never replaced with a candle proxy.
     */
    private fun executionEvidence(book: OrderBook?, side: String, notionalUsd: Double): JSONObject {
        if (book == null) return JSONObject().put("spreadBps", JSONObject.NULL)
            .put("expectedSlippageBps", JSONObject.NULL).put("orderBookImbalancePct", JSONObject.NULL)
            .put("marketDataFresh", false)
        val bids = book.bids.filter { it.price > 0.0 && it.qty > 0.0 }.sortedByDescending { it.price }
        val asks = book.asks.filter { it.price > 0.0 && it.qty > 0.0 }.sortedBy { it.price }
        val bid = bids.firstOrNull()?.price
        val ask = asks.firstOrNull()?.price
        if (bid == null || ask == null || ask <= bid) return JSONObject().put("spreadBps", JSONObject.NULL)
            .put("expectedSlippageBps", JSONObject.NULL).put("orderBookImbalancePct", JSONObject.NULL)
            .put("marketDataFresh", false)
        val mid = (bid + ask) / 2.0
        val spreadBps = (ask - bid) / mid * 10_000.0
        val bidUsd = bids.take(10).sumOf { it.price * it.qty }
        val askUsd = asks.take(10).sumOf { it.price * it.qty }
        val totalDepth = bidUsd + askUsd
        val imbalance = if (totalDepth > 0.0) (bidUsd - askUsd) / totalDepth * 100.0 else Double.NaN
        val levels = if (side.equals("LONG", true)) asks else bids
        var remaining = notionalUsd.coerceAtLeast(0.0)
        var filledQty = 0.0
        var filledQuote = 0.0
        for (level in levels) {
            val usedQuote = min(remaining, level.price * level.qty)
            val usedQty = usedQuote / level.price
            filledQuote += usedQuote
            filledQty += usedQty
            remaining -= usedQuote
            if (remaining <= 1e-8) break
        }
        val slippageBps = if (remaining <= 1e-8 && filledQty > 0.0) {
            val vwap = filledQuote / filledQty
            abs(vwap - mid) / mid * 10_000.0
        } else Double.NaN
        return JSONObject()
            .put("spreadBps", spreadBps)
            .put("expectedSlippageBps", if (slippageBps.isFinite()) slippageBps else JSONObject.NULL)
            .put("orderBookImbalancePct", if (imbalance.isFinite()) imbalance else JSONObject.NULL)
            .put("marketDataFresh", slippageBps.isFinite() && imbalance.isFinite())
    }

    private fun trendEvidence(trend: com.scalper.bot.trading.MultiTimeframeTrendResult): JSONObject =
        JSONObject().apply {
            put("state", trend.state.name)
            put("direction", trend.direction.name)
            put("strength", trend.strength)
            put("timeframes", org.json.JSONArray().apply {
                trend.timeframes.forEachIndexed { i, result ->
                    put(JSONObject().put("timeframe", listOf("H4", "H1", "M5")[i])
                        .put("state", result.state.name).put("direction", result.direction.name)
                        .put("strength", result.strength))
                }
            })
            put("warnings", org.json.JSONArray(trend.warnings))
            put("calibratedProbability", false)
            put("executionAuthority", "ADVISORY_ONLY")
        }

    suspend fun run(symbol: String, capitalUsd: Double, leverage: Int): ForexCycleReport? {
        // "GBPUSDT" is the legacy name of the GBPUSDUSDT perpetual: the exchange has no GBPUSDT contract, so name it correctly.
        val pair = com.scalper.bot.trading.GbpUsdStrategyLock.canonicalSymbol(ForexMarketUniverse.normaliseBitgetForexCfdSymbol(symbol))
        if (!ForexMarketUniverse.isForexStrategyPair(pair)) return null
        // Selected pairs only: nothing is downloaded or analysed for a pair the user has not selected.
        if (!com.scalper.bot.trading.SelectedPairs.allowsPair(symbol) && !com.scalper.bot.trading.SelectedPairs.allowsPair(pair)) {
            return ForexCycleReport(pair, DeptDecision(null, "$pair is not a selected pair"), null, "PAIR_NOT_SELECTED",
                "$pair is not selected, so it was not analysed.", 0, 0)
        }
        val session = SessionRuntime.current()?.name
        if (session == null) {
            return ForexCycleReport(pair, DeptDecision(null, "The FX market is closed"),
                session, "WAITING", "FX market closed", 0, 0)
        }
        val dataNow = System.currentTimeMillis()
        // Filter the currently-forming candle from every timeframe before the strategy or council can inspect it.
        val h1 = closedKlines(MarketRepository.forexKlines(pair, "1h", 420), H1_MS, dataNow)
        val m15 = closedKlines(MarketRepository.forexKlines(pair, "15m", 300), M15_MS, dataNow)
        val m5 = closedKlines(MarketRepository.forexKlines(pair, "5m", 300), M5_MS, dataNow)
        if (h1.isEmpty() || m15.isEmpty() || m5.isEmpty()) {
            return ForexCycleReport(pair, DeptDecision(null, "FX market data unavailable; no simulated candles are permitted"),
                session, "DATA_UNAVAILABLE", "Validated closed H1/M15/M5 candles unavailable", h1.size, m5.size)
        }
        if (dataNow - (h1.last().t + H1_MS) > 2 * 60 * 60_000L ||
            dataNow - (m15.last().t + M15_MS) > 16 * 60_000L ||
            dataNow - (m5.last().t + M5_MS) > 6 * 60_000L) {
            return ForexCycleReport(pair, DeptDecision(null, "One or more FX H1/M15/M5 feeds are stale"),
                session, "DATA_UNAVAILABLE", "Stale multi-timeframe candles; no order was submitted.", h1.size, m5.size)
        }
        var decision = DayTradingSquad.evaluateForex(pair, Series.from(h1), Series.from(m5))
        var signal = decision.signal ?: return ForexCycleReport(pair, decision, session, "NO_SIGNAL", decision.note, h1.size, m5.size)
        // GBP/USD only: one order per confirming M5 candle, and none while a position or order already holds the symbol.
        // The rejection may stay inside the confirmation window for a few scans, so without this the same setup could be re-sent.
        val gbpUsd = com.scalper.bot.trading.GbpUsdStrategyLock.isGbpUsd(pair)
        if (gbpUsd) {
            if (handledSignals[pair] == signal.barT)
                return ForexCycleReport(pair, decision, session, "ALREADY_HANDLED", "This M5 confirmation was already sent; waiting for a new setup.", h1.size, m5.size)
            if (com.scalper.bot.trading.OrderLedger.all().any { it.mode == TradingModeStore.LIVE && it.active && ForexMarketUniverse.canonicalForexPair(it.symbol) == ForexMarketUniverse.canonicalForexPair(pair) })
                return ForexCycleReport(pair, decision, session, "POSITION_OPEN", "$pair already has an open or pending Live order; no second entry.", h1.size, m5.size)
        }
        // ICT/Fibonacci uses completed M5 candles for each selected Bitget FX CFD/perpetual.
        // It enriches the existing signal and audit; it does not replace setup confirmations.
        val ictFib = IctFibonacciConfluence.evaluate(Series.from(m5), signal.direction)
        decision = decision.copy(signal = signal.copy(
            tags = signal.tags + ("ict_fibonacci_" + ictFib.scoreBand),
            reasons = signal.reasons + ("ICT/Fibonacci " + ictFib.score + "/100: " + ictFib.note +
                "; OTE " + (ictFib.oteLow ?: "n/a") + ".." + (ictFib.oteHigh ?: "n/a"))
        ))
        signal = decision.signal ?: signal
        // Derive execution evidence from the strategy's actual closed-candle qualification tags.
        // Never manufacture breakout, retest or rejection evidence merely because a signal object exists.
        val h1CloseBreakoutConfirmed = "h1_close_breakout" in signal.tags
        val m5RetestConfirmed = "m5_retest" in signal.tags
        val m5RejectionConfirmed = "m5_rejection" in signal.tags
        if (!h1CloseBreakoutConfirmed || !m5RetestConfirmed || !m5RejectionConfirmed) {
            val reason = "MTF strategy signal is missing one or more closed-candle breakout/retest/rejection confirmations."
            return ForexCycleReport(pair, DeptDecision(null, reason), session, "NO_TRADE", reason, h1.size, m5.size)
        }
        // H4/H1 establish the directional regime. M5 is the entry trigger and may be counter-directional
        // during a pullback; the actual M5 breakout-retest rejection tag must then confirm the trade side.
        val intelligence5m = InstitutionalCandleIntelligence.analyze(marketCandles(m5))
        val intelligence15m = InstitutionalCandleIntelligence.analyze(marketCandles(m15))
        val trend = TrendAnalysisEngine.evaluateMultiTimeframe(
            h4CandlesFromH1(h1), marketCandles(h1), marketCandles(m5)
        )
        val h4 = trend.timeframes.getOrNull(0)
        val h1Trend = trend.timeframes.getOrNull(1)
        val h4h1Aligned = h4?.valid == true && h1Trend?.valid == true &&
            h4.direction.name == signal.side && h1Trend.direction.name == signal.side &&
            trend.direction.name == signal.side
        if (!h4h1Aligned) {
            val reason = "H4/H1 directional structure does not authorize ${signal.side}: " +
                "H4=${h4?.direction ?: "MISSING"}, H1=${h1Trend?.direction ?: "MISSING"}, " +
                "combined=${trend.direction}, strength=${trend.strength}. M5 pullbacks are allowed only after a valid H4/H1 trend."
            return ForexCycleReport(pair, DeptDecision(null, reason), session, "NO_TRADE", reason, h1.size, m5.size)
        }
        val intelligenceDirection = trend.direction.name
        val intelligenceScore = trend.strength
        val sharedTrendEvidence = trend.timeframes.flatMapIndexed { index, result ->
            listOf("[SHARED TREND CONTEXT] ${listOf("H4", "H1", "M5")[index]}: ${result.direction}/${result.state}, strength ${result.strength}/100")
        } + trend.warnings
        decision = decision.copy(
            signal = decision.signal?.let { original -> original.copy(
                tags = original.tags + "institutional_mtf_trend_${trend.state.name.lowercase()}",
                reasons = original.reasons + sharedTrendEvidence
            ) },
            botAssessments = decision.botAssessments.map { assessment ->
                assessment.copy(evidence = assessment.evidence + sharedTrendEvidence)
            }
        )
        com.scalper.bot.trading.DeptRecords.currencyBlackout(ForexEntryFilters.currencies(pair), System.currentTimeMillis())?.let {
            return ForexCycleReport(pair, decision, session, "NEWS_BLACKOUT", "Oracle: $it", h1.size, m5.size)
        }
        if (ForexMarketUniverse.isBitgetForexCfd(pair)) {
            if (pair !in ForexPairStore.selection.day) return ForexCycleReport(pair, decision, session, "PAIR_NOT_SELECTED",
                "$pair is not enabled in the Forex Day selector.", h1.size, m5.size)
            val book = MarketRepository.orderBook(pair, "Bitget", 20)
            val measuredExecution = executionEvidence(book, signal.side, capitalUsd * leverage)
            val evidence = JSONObject().apply {
                put("observedAtMs", System.currentTimeMillis())
                put("setupType", "forex_mtf_break_retest")
                put("h4Bias", trend.timeframes.getOrNull(0)?.direction?.name ?: "NEUTRAL")
                put("h1Bias", trend.timeframes.getOrNull(1)?.direction?.name ?: "NEUTRAL")
                put("m5Bias", trend.timeframes.getOrNull(2)?.direction?.name ?: "NEUTRAL")
                put("h1CloseBreakout", h1CloseBreakoutConfirmed)
                put("m5Retest", m5RetestConfirmed)
                put("m5Rejection", m5RejectionConfirmed)
                put("m5RejectionDirection", signal.side)
                put("intelligenceDirection", intelligenceDirection)
                put("intelligenceScore", intelligenceScore)
                put("intelligenceApproved", h4h1Aligned)
                put("m15ContextDirection", intelligence15m.direction.name)
                put("m15ContextScore", intelligence15m.score)
                put("m5TriggerContextDirection", intelligence5m.direction.name)
                put("m5TriggerContextScore", intelligence5m.score)
                put("trendAnalysis", trendEvidence(trend))
                put("ictFibonacci", ictFib.toJson())
                measuredExecution.keys().forEach { put(it, measuredExecution.get(it)) }
            }
            ForexCfdGovernance.attach(pair,"FOREX:MTF_BREAK_RETEST",
                "H4 EMA20/EMA50 directional structure and H1 close-confirmed breakout",
                "M5 retest and rejection of the broken H4 structural zone",
                "Directional H1 close plus M5 rejection confirms momentum")
            val intent = OrderIntent(pair, "Bitget", signal.side, capitalUsd, leverage, signal.tpPercent, signal.slPercent)
            val mode = TradingModeStore.current()
            if (gbpUsd) handledSignals[pair] = signal.barT
            val result = ExecutionRepository.placeForexCfdOrder(
                intent, requestedMode = mode, botName = signal.botName, botId = signal.botId,
                strategyId = "FOREX:MTF_BREAK_RETEST", session = session ?: "CLOSED",
                sessionEvidence = evidence, agent = "forex"
            )
            if (gbpUsd && !result.accepted && !result.message.contains("uncertain", ignoreCase = true)) handledSignals.remove(pair, signal.barT)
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
            val book = MarketRepository.orderBook(pair, "Bitget", 20)
            val measuredExecution = executionEvidence(book, signal.side, capitalUsd * leverage)
            val evidence = JSONObject().apply {
                put("observedAtMs", System.currentTimeMillis())
                put("setupType", "forex_mtf_break_retest")
                put("h4Bias", trend.timeframes.getOrNull(0)?.direction?.name ?: "NEUTRAL")
                put("h1Bias", trend.timeframes.getOrNull(1)?.direction?.name ?: "NEUTRAL")
                put("m5Bias", trend.timeframes.getOrNull(2)?.direction?.name ?: "NEUTRAL")
                put("h1CloseBreakout", h1CloseBreakoutConfirmed)
                put("m5Retest", m5RetestConfirmed)
                put("m5Rejection", m5RejectionConfirmed)
                put("m5RejectionDirection", signal.side)
                put("intelligenceDirection", intelligenceDirection)
                put("intelligenceScore", intelligenceScore)
                put("intelligenceApproved", h4h1Aligned)
                put("m15ContextDirection", intelligence15m.direction.name)
                put("m15ContextScore", intelligence15m.score)
                put("m5TriggerContextDirection", intelligence5m.direction.name)
                put("m5TriggerContextScore", intelligence5m.score)
                put("trendAnalysis", trendEvidence(trend))
                put("ictFibonacci", ictFib.toJson())
                measuredExecution.keys().forEach { put(it, measuredExecution.get(it)) }
            }
            val mode = TradingModeStore.current()
            ForexCfdGovernance.attach(pair, "FOREX:MTF_BREAK_RETEST",
                "H4 EMA20/EMA50 directional structure and H1 close-confirmed breakout",
                "M5 retest and rejection of the broken H4 structural zone",
                "Directional H1 close plus M5 rejection confirms momentum")
            if (gbpUsd) handledSignals[pair] = signal.barT
            val result = ExecutionRepository.placeOrder(intent, requestedMode = mode, agent = "forex",
                botName = signal.botName, strategyId = "FOREX:MTF_BREAK_RETEST",
                session = session, sessionEvidence = evidence)
            if (gbpUsd && !result.accepted && !result.message.contains("uncertain", ignoreCase = true)) handledSignals.remove(pair, signal.barT)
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
                put("setupType", "forex_mtf_break_retest")
                put("h4Bias", trend.timeframes.getOrNull(0)?.direction?.name ?: "NEUTRAL")
                put("h1Bias", trend.timeframes.getOrNull(1)?.direction?.name ?: "NEUTRAL")
                put("m5Bias", trend.timeframes.getOrNull(2)?.direction?.name ?: "NEUTRAL")
                put("h1CloseBreakout", h1CloseBreakoutConfirmed)
                put("m5Retest", m5RetestConfirmed)
                put("m5Rejection", m5RejectionConfirmed)
                put("m5RejectionDirection", signal.side)
                put("intelligenceDirection", intelligenceDirection)
                put("intelligenceScore", intelligenceScore)
                put("intelligenceApproved", h4h1Aligned)
                put("trendAnalysis", trendEvidence(trend))
                put("ictFibonacci", ictFib.toJson())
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
