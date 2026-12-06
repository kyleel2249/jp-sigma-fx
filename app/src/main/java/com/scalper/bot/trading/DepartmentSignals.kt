package com.scalper.bot.trading

import com.scalper.bot.desk.Ind
import com.scalper.bot.desk.intel.AuctionEngine
import com.scalper.bot.desk.intel.DepthGate
import com.scalper.bot.desk.intel.DepthReading
import com.scalper.bot.desk.intel.LiquidityEngine
import com.scalper.bot.desk.intel.MultiTimeframeEngine
import com.scalper.bot.desk.intel.BarFlow
import com.scalper.bot.desk.intel.FlowBasis
import com.scalper.bot.desk.intel.OrderFlowEngine
import com.scalper.bot.desk.intel.StructureEngine
import com.scalper.bot.strategy.Series
import java.util.Locale
import kotlin.math.max
import kotlin.math.min

data class DeptSignal(
    val dept: TradingDept,
    val direction: Int,
    val score: Int,
    val tpPercent: Double,
    val slPercent: Double,
    /** Open time of the last closed candle the signal was computed on. */
    val barT: Long,
    val tags: List<String>,
    val reasons: List<String>,
    /** Stable identity of the dedicated department bot that produced this signal. */
    val botId: String = dept.name.lowercase(Locale.US),
    val botName: String = dept.label
) {
    val side: String get() = if (direction > 0) "LONG" else "SHORT"
}

/** Either a signal or the reason there is none. */
data class DayBotAssessment(val botId: String, val displayName: String, val status: String, val detail: String)

data class DeptDecision(
    val signal: DeptSignal?,
    val note: String,
    val personaVotes: List<StrategySignal> = emptyList(),
    val botAssessments: List<DayBotAssessment> = emptyList()
) {
    /** Replaces the context agents' placeholder votes with ones read from live data. Advisory, like all persona votes. */
    fun withContextVotes(votes: List<StrategySignal>): DeptDecision {
        if (personaVotes.isEmpty()) return this
        val ids = votes.map { it.strategyId }.toSet()
        return copy(personaVotes = personaVotes.filterNot { it.strategyId in ids } + votes)
    }
}

private class Tally(private val paused: Set<String> = emptySet()) {
    var score = 0
    var trigger = false
    val tags = ArrayList<String>()
    val reasons = ArrayList<String>()
    fun add(points: Int, tag: String, reason: String, isTrigger: Boolean = false) {
        if (tag in paused) return
        score += points
        tags += tag
        reasons += reason
        if (isTrigger) trigger = true
    }
}

private fun f(v: Double) = String.format(Locale.US, "%.2f", v)

/**
 * Scalping department. [s] holds closed 1m candles only. Order flow comes from real trade prints when supplied:
 * [bars] carries per-candle aggressor volume and measured absorption ([OrderFlowHub]); [measured] carries the rolling CVD,
 * depth changes (OFI) and any absorption happening now. Only measured evidence (prints / prints + book) can trigger a
 * trade; candle-derived proxies remain as weak, labelled context and never trigger. Pure Kotlin.
 */
object ScalpingStrategy {
    const val MIN_BARS = 80
    const val MIN_SCORE = 55
    const val RECENT = 3
    const val MIN_SL = 0.20
    const val MAX_SL = 0.80
    const val REWARD = 1.8

    fun evaluate(
        s: Series, book: DepthReading?, tape: TapeReading?, paused: Set<String> = emptySet(),
        bars: BarFlow? = null, measured: OrderFlowSnapshot? = null
    ): DeptDecision {
        if (s.size < MIN_BARS) return DeptDecision(null, "needs $MIN_BARS closed 1m candles, have ${s.size}")
        if (book == null || book.spreadBps.isNaN()) return DeptDecision(null, "no usable order book")
        val atr = Ind.atr(s, 14)
        val micro = StructureEngine.compute(s, atr, 2)
        val liq = LiquidityEngine.compute(s, atr, micro.trend, 2)
        val flow = OrderFlowEngine.compute(s, atr, bars)
        val last = s.size - 1
        val from = last - RECENT + 1
        val depthFlow = measured?.depth
        val liveAbsorb = measured?.absorption?.takeIf { it.lastHitMs >= s.t[last] }

        fun tally(dir: Int): Tally {
            val t = Tally(paused)
            val side = if (dir > 0) "sell-side" else "buy-side"
            if ((from..last).any { liq.sweep[it] == dir }) t.add(35, "liquidity_sweep", "$side liquidity swept and rejected", true)
            val absorbBar = (from..last).filter { flow.absorption[it] == dir }.maxByOrNull { flow.absorptionBasis[it] }
            val aggressor = if (dir > 0) "sellers" else "buyers"
            when {
                absorbBar != null && flow.absorptionBasis[absorbBar] == FlowBasis.MEASURED ->
                    t.add(25, "absorption", "measured absorption: aggressive $aggressor kept hitting a resting level that refilled and held (prints + book)", true)
                liveAbsorb != null && liveAbsorb.side == dir ->
                    t.add(25, "absorption", "measured absorption now at ${liveAbsorb.price}: ${f(liveAbsorb.refillRatio)}x the displayed size traded and the level held", true)
                absorbBar != null && flow.absorptionBasis[absorbBar] == FlowBasis.PRINTS ->
                    t.add(20, "absorption", "real aggressor volume ($aggressor) absorbed against the candle (trade prints)", true)
                absorbBar != null ->
                    t.add(8, "absorption_proxy", "wick-based absorption (candle proxy, not order flow; cannot trigger)")
            }
            val divBar = (from..last).filter { flow.divergence[it] == dir }.maxByOrNull { flow.divergenceBasis[it] }
            if (divBar != null) {
                if (flow.divergenceBasis[divBar] == FlowBasis.PRINTS) t.add(15, "cvd_divergence", "real CVD (trade prints) diverges from the price extreme")
                else t.add(5, "cvd_divergence_proxy", "candle-proxy CVD diverges from the price extreme (not order flow)")
            }
            if (depthFlow != null && depthFlow.direction == dir) {
                t.add(10, "depth_ofi", "book flow supports: OFI ${f(depthFlow.ofiNormalized)}, liquidity bias ${f(depthFlow.netLiquidityBias)}")
            }
            if (tape != null) {
                val share = if (dir > 0) tape.buyShare else 1.0 - tape.buyShare
                val basis = if (tape.complete1m) "complete" else "sampled"
                if (share >= 0.58) t.add(20, "tape_aggression", "aggressive ${if (dir > 0) "buyers" else "sellers"} ${f(share * 100)}% of tape volume (${tape.prints} prints, $basis)")
                if (tape.cvdConfirms(dir)) t.add(5, "tape_cvd", "rolling CVD agrees (1m ${f(tape.cvd1m)}, 5m ${f(tape.cvd5m)})")
            } else {
                val aggr = (from..last).sumOf { flow.aggression[it] } / RECENT * dir
                if (aggr >= 0.25) t.add(10, "aggression_proxy", "candle-derived aggression agrees (no tape)")
            }
            val aligned = book.imbalance * dir
            if (aligned >= 0.2 && !book.spoofSuspected) t.add(15, "book_imbalance", "order-book imbalance ${f(book.imbalance)} supports")
            return t
        }

        val long = tally(1)
        val short = tally(-1)
        if (long.score == short.score) return DeptDecision(null, "no side has an edge (${long.score}/${short.score})")
        val dir = if (long.score > short.score) 1 else -1
        val best = if (dir > 0) long else short
        if (!best.trigger) return DeptDecision(null, "no sweep or absorption trigger")
        if (best.score < MIN_SCORE) return DeptDecision(null, "score ${best.score} below $MIN_SCORE")
        if (tape != null) {
            val against = if (dir > 0) 1.0 - tape.buyShare else tape.buyShare
            if (against >= 0.65) return DeptDecision(null, "tape aggression opposes the setup (${f(against * 100)}%)")
        }
        if (depthFlow != null && depthFlow.ofiNormalized * dir <= -2 * DepthFlowReading.OFI_PRESSURE) {
            return DeptDecision(null, "order-book flow opposes the setup (OFI ${f(depthFlow.ofiNormalized)})")
        }
        val gate = DepthGate.judge(dir, book, hardGate = true)
        if (!gate.allowed) return DeptDecision(null, gate.reason)

        val price = s.c[last]
        var extreme = if (dir > 0) s.l[last] else s.h[last]
        for (i in max(0, last - RECENT)..last) extreme = if (dir > 0) min(extreme, s.l[i]) else max(extreme, s.h[i])
        val structural = (price - (extreme - dir * 0.1 * atr[last])) * dir / price * 100.0
        if (structural > MAX_SL) return DeptDecision(null, "stop ${f(structural)}% is too wide for a scalp")
        val sl = max(structural, MIN_SL)
        return DeptDecision(DeptSignal(TradingDept.SCALPING, dir, best.score.coerceAtMost(100), sl * REWARD, sl, s.t[last], best.tags, best.reasons), "signal")
    }
}

/** Day-trading department. [s] holds closed 15m candles only; 1h and 4h context is resampled from them. Pure Kotlin. */
object DayTradingStrategy {
    const val MIN_BARS = 400
    const val MIN_SCORE = 65
    const val H1 = 4
    const val H4 = 16
    const val STRUCTURE_RECENT = 8
    const val ZONE_RECENT = 4
    const val MIN_SL = 0.40
    const val MAX_SL = 2.0
    const val MIN_RR = 1.5
    const val DEFAULT_RR = 2.0
    private const val DAY_MS = 86_400_000L
    /** The Asia range is the first seven hours of the UTC day (Tokyo morning to the London open). */
    const val ASIA_END_MS = 7 * 3_600_000L

    /** High and low of today's Asia range, or null until that window has finished. */
    fun asiaRange(s: Series): Pair<Double, Double>? {
        if (s.size == 0) return null
        val last = s.size - 1
        val day = s.t[last] / DAY_MS * DAY_MS
        if (s.t[last] < day + ASIA_END_MS) return null
        var hi = Double.NEGATIVE_INFINITY
        var lo = Double.POSITIVE_INFINITY
        var n = 0
        for (i in 0..last) if (s.t[i] >= day && s.t[i] < day + ASIA_END_MS) {
            hi = max(hi, s.h[i]); lo = min(lo, s.l[i]); n++
        }
        return if (n >= 20) hi to lo else null
    }

    fun evaluate(s: Series, paused: Set<String> = emptySet()): DeptDecision {
        if (s.size < MIN_BARS) return DeptDecision(null, "needs $MIN_BARS closed 15m candles, have ${s.size}")
        val atr = Ind.atr(s, 14)
        val st = StructureEngine.compute(s, atr, 3)
        val liq = LiquidityEngine.compute(s, atr, st.trend, 3)
        val auction = AuctionEngine.compute(s, atr)
        val h1 = MultiTimeframeEngine.compute(s, H1)
        val h4 = MultiTimeframeEngine.compute(s, H4)
        val last = s.size - 1
        if (!h1.ready || !h4.ready) return DeptDecision(null, "not enough higher-timeframe history")
        val dir = h1.trend[last]
        if (dir == 0) return DeptDecision(null, "1h structure has no trend")
        if (h4.trend[last] == -dir) return DeptDecision(null, "4h structure opposes the 1h trend")
        val word = if (dir > 0) "bullish" else "bearish"
        val price = s.c[last]
        val t = Tally(paused)
        t.add(if (h4.trend[last] == dir) 25 else 15, "htf_bias", "1h $word" + if (h4.trend[last] == dir) " and 4h $word" else ", 4h neutral")

        fun within(n: Int, test: (Int) -> Boolean) = (last - n + 1..last).any(test)
        if (within(STRUCTURE_RECENT) { st.event[it] * dir == 2 }) t.add(25, "choch", "$word change of character", true)
        else if (within(STRUCTURE_RECENT) { st.event[it] * dir == 1 }) t.add(20, "bos", "$word break of structure", true)
        if (within(ZONE_RECENT) { st.fvgRetest[it] == dir }) t.add(20, "fvg_retest", "retest of a $word fair value gap", true)
        else if (within(ZONE_RECENT) { st.obRetest[it] == dir }) t.add(15, "order_block", "retest of a $word order block", true)
        if (within(STRUCTURE_RECENT) { liq.sweep[it] == dir }) t.add(20, "htf_liquidity_sweep", "resting liquidity swept and rejected", true)

        val range = asiaRange(s)
        if (range != null) {
            val (hi, lo) = range
            val swept = within(STRUCTURE_RECENT) { if (dir > 0) s.l[it] < lo && s.c[it] > lo else s.h[it] > hi && s.c[it] < hi }
            val broke = if (dir > 0) price > hi else price < lo
            if (swept) t.add(15, "session_sweep", "Asia range ${if (dir > 0) "low" else "high"} swept and reclaimed", true)
            else if (broke) t.add(10, "session_breakout", "price is beyond the Asia range")
        }
        val poc = auction.poc[last]
        if (auction.rejection[last] == dir) t.add(10, "value_rejection", "rejection at the previous value-area edge")
        else if (!poc.isNaN() && (price - poc) * dir > 0.0) t.add(5, "volume_profile", "price is on the $word side of today's point of control")
        if ((price - auction.vwap[last]) * dir > 0.0) t.add(10, "vwap", "price is on the $word side of VWAP")

        if (!t.trigger) return DeptDecision(null, "no structure, zone or sweep trigger")
        if (t.score < MIN_SCORE) return DeptDecision(null, "score ${t.score} below $MIN_SCORE")

        val swing = if (dir > 0) st.swingLow[last] else st.swingHigh[last]
        var extreme = if (dir > 0) s.l[last] else s.h[last]
        for (i in last - STRUCTURE_RECENT + 1..last) extreme = if (dir > 0) min(extreme, s.l[i]) else max(extreme, s.h[i])
        val anchor = if (!swing.isNaN() && (price - swing) * dir > 0.0) {
            if (dir > 0) min(swing, extreme) else max(swing, extreme)
        } else extreme
        val structural = (price - (anchor - dir * 0.25 * atr[last])) * dir / price * 100.0
        if (structural > MAX_SL) return DeptDecision(null, "structural stop ${f(structural)}% exceeds ${f(MAX_SL)}%")
        val sl = max(structural, MIN_SL)
        val pool = if (dir > 0) h1.buyTarget[last] else h1.sellTarget[last]
        val poolPct = if (pool.isNaN()) 0.0 else (pool - price) * dir / price * 100.0
        val tp = if (poolPct >= sl * MIN_RR) poolPct else sl * DEFAULT_RR
        t.reasons += if (poolPct >= sl * MIN_RR) "target is the 1h liquidity pool" else "target is ${f(DEFAULT_RR)}R"
        return DeptDecision(DeptSignal(TradingDept.DAY, dir, t.score.coerceAtMost(100), tp, sl, s.t[last], t.tags, t.reasons), "signal")
    }
}


/**
 * Dedicated Day Trading squad. Each bot applies its own setup trigger, stop-width ceiling and reward/risk floor
 * to the common, closed-candle market read. The best eligible bot owns the resulting signal and its execution record.
 * These are separate strategy identities from the eight Scalping personas.
 */
enum class DayTradingBotPersona(
    val botId: String,
    val displayName: String,
    val strategy: String,
    val requiredTags: Set<String>,
    val triggerTags: Set<String>,
    val minScore: Int,
    val maxStopPct: Double,
    val minRewardRisk: Double,
    val maxConcurrentPositions: Int,
    val maxDailyLossR: Double
) {
    ATLAS("day_atlas", "Atlas", "Higher-timeframe and 15m market structure", setOf("htf_bias"), setOf("bos", "choch"), 65, 1.60, 1.80, 2, 3.0),
    VEGA("day_vega", "Vega", "Liquidity levels, sweep/reclaim confirmation and the 1h Magic Lines", setOf("htf_bias"), setOf("htf_liquidity_sweep", "session_sweep"), 65, 1.80, 1.80, 1, 2.5),
    VECTOR("day_vector", "Vector", "Breakout, displacement and retest validation", setOf("htf_bias"), setOf("session_breakout"), 68, 1.50, 2.00, 2, 3.0),
    LYRA("day_lyra", "Lyra", "Session cycle: Asia range, London sweep, New York distribution; day-open range", setOf("htf_bias"), setOf("session_sweep"), 65, 1.70, 1.80, 1, 2.0),
    SAGE("day_sage", "Sage", "Day-trading signal quality and strategy coordination", setOf("vwap"), setOf("fvg_retest", "order_block"), 68, 1.40, 2.00, 2, 2.5)
}


/** Per-bot realised-loss circuit breaker, expressed in multiples of the current trade's planned stop risk. */
object DayBotRiskPolicy {
    fun dailyLossCapUsd(capitalUsd: Double, leverage: Int, stopPercent: Double, maxDailyLossR: Double): Double {
        if (!capitalUsd.isFinite() || capitalUsd <= 0.0 || leverage < 1 ||
            !stopPercent.isFinite() || stopPercent <= 0.0 || !maxDailyLossR.isFinite() || maxDailyLossR <= 0.0
        ) return 0.0
        return capitalUsd * leverage * stopPercent / 100.0 * maxDailyLossR
    }

    fun blocks(realizedPnlUsd: Double, dailyLossCapUsd: Double): Boolean =
        !realizedPnlUsd.isFinite() || !dailyLossCapUsd.isFinite() || dailyLossCapUsd <= 0.0 ||
            realizedPnlUsd <= -dailyLossCapUsd
}

/** Evaluates each named Day Trading bot independently and returns only the strongest eligible bot signal. */
object DayTradingSquad {
    /**
     * Runs the SMC confluence squad and three dedicated setups on the same closed candles. Break-and-retest signals belong
     * to Vector, the 1h Magic Lines setup belongs to Vega and the Asia → London → New York session cycle belongs to Lyra. Each obeys its bot's score, stop and reward/risk policy and
     * competes with the signals already found on score.
     */
    fun evaluate(s: Series, paused: Set<String> = emptySet()): DeptDecision {
        val confluence = evaluateConfluence(s, paused)
        val withRetest = compete(s, confluence, BreakRetestStrategy.evaluate(s, paused), DayTradingBotPersona.VECTOR,
            "break-retest", "Break-retest", "15m break-and-retest")
        val withLines = compete(s, withRetest, MagicLinesStrategy.evaluate(s, paused), DayTradingBotPersona.VEGA,
            "magic-lines", "Magic Lines", "1h Magic Lines")
        return compete(s, withLines, SessionCycleStrategy.evaluate(s, paused), DayTradingBotPersona.LYRA,
            "session-cycle", "Session cycle", "Asia/London/New York session cycle")
    }

    /** Applies [bot]'s risk policy to a dedicated setup and lets it compete with the signal already chosen in [current]. */
    private fun compete(
        s: Series, current: DeptDecision, found: DeptDecision, bot: DayTradingBotPersona,
        noteLabel: String, label: String, qualifiedText: String
    ): DeptDecision {
        val raw = found.signal ?: return if (current.signal == null && s.size >= DayTradingStrategy.MIN_BARS)
            current.copy(note = current.note + "; " + noteLabel + ": " + found.note) else current
        val rr = raw.tpPercent / raw.slPercent
        val blocked = when {
            raw.score < bot.minScore -> "$label score ${raw.score} is below bot threshold ${bot.minScore}"
            raw.slPercent > bot.maxStopPct -> "$label stop ${f(raw.slPercent)}% exceeds bot ceiling ${f(bot.maxStopPct)}%"
            rr < bot.minRewardRisk -> "$label reward/risk ${f(rr)}R is below bot floor ${f(bot.minRewardRisk)}R"
            else -> null
        }
        if (blocked != null) {
            val assessments = current.botAssessments.map {
                if (it.botId == bot.botId && current.signal == null) DayBotAssessment(it.botId, it.displayName, "RISK_BLOCKED", blocked) else it
            }
            return current.copy(note = if (current.signal == null) current.note + "; " + blocked else current.note, botAssessments = assessments)
        }
        val qualified = raw.copy(
            reasons = raw.reasons + "Bot: ${bot.displayName} — ${bot.strategy}; bot risk policy: stop ≤ ${f(bot.maxStopPct)}%, reward/risk ≥ ${f(bot.minRewardRisk)}R",
            botId = bot.botId,
            botName = bot.displayName
        )
        val other = current.signal
        val pick = if (other == null || qualified.score >= other.score) qualified else other
        val assessments = current.botAssessments.map {
            if (it.botId == bot.botId && pick === qualified)
                DayBotAssessment(it.botId, it.displayName, "QUALIFIED", "$qualifiedText qualified at score ${qualified.score}; shared risk, exposure and execution gates still decide whether an order is sent")
            else it
        }
        return DeptDecision(pick, "Day Trading squad: ${pick.botName} selected", current.personaVotes, assessments)
    }

    private fun evaluateConfluence(s: Series, paused: Set<String> = emptySet()): DeptDecision {
        val base = DayTradingStrategy.evaluate(s, paused)
        if (s.size < DayTradingStrategy.MIN_BARS) {
            return base.copy(botAssessments = DayTradingBotPersona.values().map {
                DayBotAssessment(it.botId, it.displayName, "WAITING", base.note)
            })
        }
        // The 16 existing Alpha/Scalping personas also cast visible 15m advisory votes for the Day squad.
        val start = max(0, s.size - 250)
        val institutionalBars = (start until s.size).map { i ->
            MarketCandle(s.t[i], s.o[i], s.h[i], s.l[i], s.c[i], s.v[i])
        }
        val institutional = InstitutionalCandleIntelligence.analyze(institutionalBars)
        val personaVotes = StrategyIndicatorLibrary.evaluate(institutionalBars, institutional.regime).signals
            .filter { it.strategyId.startsWith("agent_") || it.strategyId.startsWith("bot_") }
        val signal = base.signal ?: return base.copy(
            personaVotes = personaVotes,
            botAssessments = DayTradingBotPersona.values().map { DayBotAssessment(it.botId, it.displayName, "WAITING", base.note) }
        )
        val expectedDirection = if (signal.direction > 0) SetupDirection.LONG else SetupDirection.SHORT
        if (institutional.direction != expectedDirection || institutional.score < 40) {
            val note = "15m institutional intelligence did not confirm " + signal.side + ": " + institutional.direction + "/" + institutional.score + "; wait for displacement and alignment"
            return DeptDecision(null, note, personaVotes, DayTradingBotPersona.values().map { DayBotAssessment(it.botId, it.displayName, "GATED", note) })
        }
        val tags = signal.tags.toSet()
        val hasSmcStructure = tags.any { it == "bos" || it == "choch" }
        val hasLiquidity = tags.any { it == "htf_liquidity_sweep" || it == "session_sweep" }
        val hasFvgOrOrderBlock = tags.any { it == "fvg_retest" || it == "order_block" }
        if (!hasSmcStructure || !hasLiquidity || !hasFvgOrOrderBlock) {
            val note = "15m institutional confluence incomplete: require BOS/CHoCH + liquidity sweep + FVG/order-block retest"
            return DeptDecision(null, note, personaVotes, DayTradingBotPersona.values().map { DayBotAssessment(it.botId, it.displayName, "GATED", note) })
        }
        val assessments = ArrayList<DayBotAssessment>()
        val eligible = DayTradingBotPersona.values().mapNotNull { bot ->
            val trigger = bot.requiredTags.all { it in tags } && bot.triggerTags.any { it in tags }
            val confirmations = bot.requiredTags.count { it in tags } + bot.triggerTags.count { it in tags }
            val adjustedScore = signal.score + (confirmations - 1).coerceAtLeast(0) * 4
            val rr = signal.tpPercent / signal.slPercent
            when {
                !trigger -> {
                    assessments += DayBotAssessment(bot.botId, bot.displayName, "WAITING", "Waiting for ${bot.triggerTags.joinToString("/")} with ${bot.requiredTags.joinToString("/")} context")
                    return@mapNotNull null
                }
                adjustedScore < bot.minScore -> {
                    assessments += DayBotAssessment(bot.botId, bot.displayName, "REJECTED", "Score ${adjustedScore} is below bot threshold ${bot.minScore}")
                    return@mapNotNull null
                }
                signal.slPercent > bot.maxStopPct -> {
                    assessments += DayBotAssessment(bot.botId, bot.displayName, "RISK_BLOCKED", "Stop ${f(signal.slPercent)}% exceeds bot ceiling ${f(bot.maxStopPct)}%")
                    return@mapNotNull null
                }
                rr < bot.minRewardRisk -> {
                    assessments += DayBotAssessment(bot.botId, bot.displayName, "RISK_BLOCKED", "Reward/risk ${f(rr)}R is below bot floor ${f(bot.minRewardRisk)}R")
                    return@mapNotNull null
                }
            }
            assessments += DayBotAssessment(bot.botId, bot.displayName, "QUALIFIED", "15m setup qualified at score ${adjustedScore}; shared risk, exposure and execution gates still decide whether an order is sent")
            signal.copy(
                score = (adjustedScore + (if (hasLiquidity && hasFvgOrOrderBlock) 4 else 0)).coerceAtMost(100),
                tags = signal.tags + listOf("institutional_15m") + (if (hasLiquidity && hasFvgOrOrderBlock) listOf("liquidity_fvg_confluence") else emptyList()),
                reasons = signal.reasons +
                    "15m Institutional Candle Intelligence: ${institutional.direction}/${institutional.score}, regime ${institutional.regime}" +
                    "; 15m SMC confluence: BOS/CHoCH + ${if (hasLiquidity && hasFvgOrOrderBlock) "liquidity sweep + FVG/OB retest" else if (hasLiquidity) "liquidity sweep" else "FVG/OB retest"}" +
                    "; Bot: ${bot.displayName} — ${bot.strategy}" +
                    "; bot risk policy: stop ≤ ${f(bot.maxStopPct)}%, reward/risk ≥ ${f(bot.minRewardRisk)}R",
                botId = bot.botId,
                botName = bot.displayName
            )
        }
        val best = eligible.maxWithOrNull(compareBy<DeptSignal> { it.score }.thenBy { it.tpPercent / it.slPercent })
            ?: return DeptDecision(null, "base Day Trading setup did not qualify any dedicated bot's trigger and risk policy", personaVotes, assessments)
        return DeptDecision(best, "Day Trading squad: ${best.botName} selected", personaVotes, assessments)
    }
}
