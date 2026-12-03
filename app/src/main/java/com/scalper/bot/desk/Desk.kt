package com.scalper.bot.desk

import com.scalper.bot.desk.intel.DepthGate
import com.scalper.bot.desk.intel.DepthReading
import com.scalper.bot.strategy.Series

data class DeskAgent(
    val id: String,
    val style: AgentStyle,
    val params: StyleParams? = null,
    val status: AgentStatus = AgentStatus.UNPROVEN,
    /** When the agent entered its current status; later outcomes are the ones judged. */
    val sinceMs: Long = 0L,
    val suspensions: Int = 0,
    val note: String = "New agent: awaiting research"
)

data class DeskEvent(val atMs: Long, val agentId: String, val kind: String, val detail: String)

enum class SignalMode { LIVE_ELIGIBLE, PAPER_ONLY }

data class AgentSignal(
    val agentId: String,
    val style: AgentStyle,
    val department: Department,
    val direction: Int,
    val confidence: Int,
    val weight: Double,
    val mode: SignalMode,
    val regime: MarketRegime
)

/** What the agents have told each other about a symbol; every agent can read the board. */
data class Insight(val atMs: Long, val symbol: String, val regime: MarketRegime, val agentId: String, val direction: Int)

data class Consensus(val direction: Int, val agreement: Double, val voters: Int)

data class DeskScan(
    val symbol: String,
    val regime: RegimeReading,
    val signals: List<AgentSignal>,
    val muted: List<String>,
    val overall: Consensus,
    val byDepartment: Map<Department, Consensus>
)

fun defaultAgents(): List<DeskAgent> = AgentStyle.values().map { DeskAgent("${it.department.name.lowercase()}_${it.name.lowercase()}", it) }

/**
 * The desk. Research is independent per agent; intelligence (regime readings and signals) is shared on a board; agents compete
 * on verified Demo/Live results; deteriorating agents are suspended, investigated, and must re-qualify before trading live again.
 * Thread-safe. Not yet connected to order execution: it produces signals, scores and lifecycle events for the caller to act on.
 */
class TradingDesk(
    initialAgents: List<DeskAgent> = defaultAgents(),
    val policy: RetirementPolicy = RetirementPolicy(),
    val labConfig: LabConfig = LabConfig(),
    initialOutcomes: List<Outcome> = emptyList(),
    initialEvents: List<DeskEvent> = emptyList()
) {
    private companion object {
        const val MAX_OUTCOMES = 3000
        const val MAX_EVENTS = 500
    }

    private val lock = Any()
    private val agents = LinkedHashMap<String, DeskAgent>().apply { initialAgents.forEach { put(it.id, it) } }
    private val outcomes = ArrayList<Outcome>(initialOutcomes)
    private val events = ArrayList<DeskEvent>(initialEvents)
    private val board = ArrayList<Insight>()
    private val regimes = LinkedHashMap<String, RegimeReading>()
    private val investigations = LinkedHashMap<String, FailureInvestigation>()

    fun agents(): List<DeskAgent> = synchronized(lock) { agents.values.toList() }
    fun outcomes(): List<Outcome> = synchronized(lock) { outcomes.toList() }
    fun events(): List<DeskEvent> = synchronized(lock) { events.toList() }
    /** Records a note on the desk timeline (for example that the lab ran). */
    fun logResearch(atMs: Long, detail: String) = synchronized(lock) {
        events += DeskEvent(atMs, "DESK", "RESEARCH", detail)
        while (events.size > MAX_EVENTS) events.removeAt(0)
    }

    fun investigation(agentId: String): FailureInvestigation? = synchronized(lock) { investigations[agentId] }
    fun regimeOf(symbol: String): RegimeReading? = synchronized(lock) { regimes[symbol] }
    fun leaderboard(minTrades: Int = 20): List<RankedAgent> = synchronized(lock) { Performance.leaderboard(agents.values.toList(), outcomes, minTrades) }
    fun departments(): List<DepartmentPerformance> = synchronized(lock) { Performance.departments(agents.values.toList(), outcomes) }

    /** Recent insights other agents posted for a symbol. */
    fun intelligence(symbol: String, nowMs: Long, maxAgeMs: Long = 15 * 60_000L): List<Insight> = synchronized(lock) {
        board.filter { it.symbol == symbol && nowMs - it.atMs <= maxAgeMs }
    }

    /**
     * Runs the lab for every UNPROVEN agent and every SUSPENDED agent (its re-qualification attempt). A promoted agent moves to
     * PROBATION, never straight to ACTIVE: a backtest alone is not live evidence.
     */
    fun research(s: Series, nowMs: Long, seed: Long = nowMs): List<ResearchResult> = synchronized(lock) {
        val results = ArrayList<ResearchResult>()
        for (agent in agents.values.toList()) {
            if (agent.status != AgentStatus.UNPROVEN && agent.status != AgentStatus.SUSPENDED) continue
            val result = AgentLab.research(agent.id, agent.style, s, seed + agent.suspensions, labConfig)
            results += result
            if (result.promoted && result.chosen != null) {
                agents[agent.id] = agent.copy(params = result.chosen, status = AgentStatus.PROBATION, sinceMs = nowMs, note = result.verdict)
                events += DeskEvent(nowMs, agent.id, if (agent.status == AgentStatus.SUSPENDED) "REQUALIFIED" else "PROMOTED", result.verdict)
            } else {
                agents[agent.id] = agent.copy(note = result.verdict)
            }
        }
        results
    }

    /**
     * Reads the regime, mutes agents that are not eligible or not suited to it, collects the signals of the rest at the latest
     * candle, posts them to the shared board and returns department and overall consensus. Only ACTIVE agents vote.
     * A live [depth] reading vetoes scalper signals through a wide spread or an opposing book, and nudges every agent's confidence
     * (supporting confirmation for day traders). Without it nothing changes: depth cannot be backtested.
     */
    fun scan(symbol: String, s: Series, nowMs: Long, depth: DepthReading? = null): DeskScan = synchronized(lock) {
        val reading = RegimeDetector.detect(s)
        regimes[symbol] = reading
        val last = s.size - 1
        val signals = ArrayList<AgentSignal>()
        val muted = ArrayList<String>()
        val verified = outcomes.filter { it.source.verified }
        for (agent in agents.values) {
            val params = agent.params
            when {
                agent.status == AgentStatus.UNPROVEN || agent.status == AgentStatus.SUSPENDED || params == null ->
                    muted += "${agent.id}: ${agent.status.name.lowercase()}"
                reading.regime !in agent.style.suited ->
                    muted += "${agent.id}: not suited to ${reading.regime.name.lowercase()}"
                else -> {
                    val direction = if (last >= 0) StyleSignals.build(agent.style, s, params)(last) else 0
                    if (direction != 0) {
                        val gate = if (depth != null) DepthGate.judge(direction, depth, agent.style.department == Department.SCALPING) else null
                        if (gate != null && !gate.allowed) {
                            muted += "${agent.id}: depth gate: ${gate.reason}"
                        } else {
                            val t = Performance.of(agent.id, verified).tStat.coerceIn(0.0, 3.0)
                            val mode = if (agent.status == AgentStatus.ACTIVE) SignalMode.LIVE_ELIGIBLE else SignalMode.PAPER_ONLY
                            val confidence = ((50 + 10 * t).toInt() + (gate?.confidenceDelta ?: 0)).coerceIn(1, 100)
                            signals += AgentSignal(agent.id, agent.style, agent.style.department, direction, confidence, 0.5 + t, mode, reading.regime)
                            board += Insight(nowMs, symbol, reading.regime, agent.id, direction)
                        }
                    }
                }
            }
        }
        while (board.size > 300) board.removeAt(0)
        val voting = signals.filter { it.mode == SignalMode.LIVE_ELIGIBLE }
        DeskScan(
            symbol, reading, signals, muted, consensus(voting),
            Department.values().associateWith { dept -> consensus(voting.filter { it.department == dept }) }
        )
    }

    /** Weighted vote: needs 2+ voters and 60% of the weight on one side. */
    private fun consensus(votes: List<AgentSignal>): Consensus {
        if (votes.isEmpty()) return Consensus(0, 0.0, 0)
        val longWeight = votes.filter { it.direction > 0 }.sumOf { it.weight }
        val shortWeight = votes.filter { it.direction < 0 }.sumOf { it.weight }
        val total = longWeight + shortWeight
        if (total <= 0.0) return Consensus(0, 0.0, votes.size)
        val side = if (longWeight >= shortWeight) 1 else -1
        val agreement = maxOf(longWeight, shortWeight) / total
        val direction = if (votes.size >= 2 && agreement >= 0.6) side else 0
        return Consensus(direction, agreement, votes.size)
    }

    /**
     * Records one closed trade. Verified outcomes are then judged: an ACTIVE agent that has deteriorated is suspended and
     * investigated; a PROBATION agent is promoted or suspended once its probation is decided. Returns the event, if any.
     */
    fun record(outcome: Outcome, nowMs: Long): DeskEvent? = synchronized(lock) {
        outcomes += outcome
        while (outcomes.size > MAX_OUTCOMES) outcomes.removeAt(0)
        val agent = agents[outcome.agentId] ?: return@synchronized null
        if (!outcome.source.verified) return@synchronized null
        val verified = outcomes.filter { it.source.verified }
        when (agent.status) {
            AgentStatus.ACTIVE -> {
                val reason = Lifecycle.review(agent, verified, policy)
                if (reason != null) suspend(agent, reason, nowMs) else null
            }
            AgentStatus.PROBATION -> when (Lifecycle.probation(agent, verified, policy)) {
                ProbationVerdict.PASS -> {
                    agents[agent.id] = agent.copy(status = AgentStatus.ACTIVE, sinceMs = nowMs, note = "Passed probation on verified trades")
                    DeskEvent(nowMs, agent.id, "ACTIVATED", "Passed probation on verified trades").also { events += it }
                }
                ProbationVerdict.FAIL -> suspend(agent, "Failed probation on verified trades", nowMs)
                ProbationVerdict.PENDING -> null
            }
            else -> null
        }
    }

    private fun suspend(agent: DeskAgent, reason: String, nowMs: Long): DeskEvent {
        val mine = outcomes.filter { it.agentId == agent.id && it.source.verified && it.atMs >= agent.sinceMs }
        val investigation = Lifecycle.investigate(agent, mine, policy)
        investigations[agent.id] = investigation
        val detail = "$reason. ${investigation.hypothesis}. Next: ${investigation.recommendation}"
        agents[agent.id] = agent.copy(status = AgentStatus.SUSPENDED, sinceMs = nowMs, suspensions = agent.suspensions + 1, note = detail)
        return DeskEvent(nowMs, agent.id, "SUSPENDED", detail).also {
            events += it
            while (events.size > MAX_EVENTS) events.removeAt(0)
        }
    }
}

/** Plain-text persistence (tab separated) so the desk survives restarts. Corrupt lines are skipped. */
object DeskCodec {
    private fun clean(s: String) = s.replace('\t', ' ').replace('\n', ' ')

    fun encode(desk: TradingDesk): String = buildString {
        desk.agents().forEach { a ->
            append(listOf("A", a.id, a.style.name, a.params?.encode() ?: "-", a.status.name, a.sinceMs, a.suspensions, clean(a.note)).joinToString("\t")).append('\n')
        }
        desk.outcomes().forEach { o ->
            append(listOf("O", o.agentId, o.atMs, o.pct, clean(o.exitReason), o.regime.name, o.source.name).joinToString("\t")).append('\n')
        }
        desk.events().forEach { e ->
            append(listOf("E", e.atMs, e.agentId, e.kind, clean(e.detail)).joinToString("\t")).append('\n')
        }
    }

    fun decode(text: String?, policy: RetirementPolicy = RetirementPolicy(), labConfig: LabConfig = LabConfig()): TradingDesk {
        if (text.isNullOrBlank()) return TradingDesk(policy = policy, labConfig = labConfig)
        val agents = ArrayList<DeskAgent>()
        val outcomes = ArrayList<Outcome>()
        val events = ArrayList<DeskEvent>()
        text.split('\n').forEach { line ->
            val f = line.split('\t')
            try {
                when (f[0]) {
                    "A" -> agents += DeskAgent(
                        f[1], AgentStyle.valueOf(f[2]), if (f[3] == "-") null else StyleParams.decode(f[3]),
                        AgentStatus.valueOf(f[4]), f[5].toLong(), f[6].toInt(), f[7]
                    )
                    "O" -> outcomes += Outcome(f[1], f[2].toLong(), f[3].toDouble(), f[4], MarketRegime.valueOf(f[5]), OutcomeSource.valueOf(f[6]))
                    "E" -> events += DeskEvent(f[1].toLong(), f[2], f[3], f[4])
                }
            } catch (_: RuntimeException) {
                // skip a corrupt line
            }
        }
        // Any style missing from the stored data is added as a new unproven agent so upgrades never lose a department member.
        // Matched by style, not id: an agent stored under a custom id still covers its style and must not gain a duplicate.
        val knownStyles = agents.map { it.style }.toSet()
        defaultAgents().filter { it.style !in knownStyles }.forEach { agents += it }
        return TradingDesk(agents, policy, labConfig, outcomes, events)
    }
}
