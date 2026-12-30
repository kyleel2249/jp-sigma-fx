package com.scalper.bot.agents

import android.content.Context
import org.json.JSONObject

/**
 * Versioned skill assignment registry. Only the live-trading skill grants order permission; it never replaces
 * session, strategy, exchange or server-side execution checks.
 */
object SkillRegistry {
    const val VERSION = "1.3.0"
    private const val LIVE_ORDERS = "live-trading"
    /** Independent reviewers judge trades, so they never hold order permission. */
    private val reviewers = setOf("critic", "internal_audit")
    private val orderOwners = setOf("gbp_day", "scalp_momentum", "gold_day", "gold_scalper", "execution_agent")
    @Volatile private var applicationContext: Context? = null
    @Volatile private var cachedDocuments: Map<String, String>? = null

    /** Load the packaged skill corpus once; failure leaves the registry advisory-only and never changes order gates. */
    fun initialize(context: Context) {
        applicationContext = context.applicationContext
    }

    fun loadDocuments(skillIds: Collection<String>): Map<String, String> {
        val corpus = cachedDocuments ?: synchronized(this) {
            cachedDocuments ?: runCatching {
                val source = applicationContext?.assets?.open("skills/skill-packs.json")?.bufferedReader()?.use { it.readText() }
                    ?: return@synchronized emptyMap()
                val json = JSONObject(source)
                buildMap { json.keys().forEach { id -> put(id, json.optString(id)) } }
            }.getOrDefault(emptyMap()).also { cachedDocuments = it }
        }
        return skillIds.distinct().mapNotNull { id -> corpus[id]?.let { id to it } }.toMap()
    }
    val shared: List<String> = listOf(
        "jp-sigma-core", "agent-orchestration", "multi-agent-collaboration", "ict-fibonacci-confluence",
        "independent-decision-making", "agent-memory-and-learning", "market-data-intelligence",
        "market-regime-detection", "session-management", "risk-management", "audit-trail"
    )
    private val assignments: Map<String, List<String>> = mapOf(
        "gbp_day" to listOf("market-structure", "multi-timeframe-analysis", "breakout-and-retest", "liquidity-analysis", "ict-fibonacci-confluence", "strategy-qualification"),
        "scalp_momentum" to listOf("scalping", "momentum-trading", "multi-timeframe-analysis", "execution-quality"),
        "gold_day" to listOf("gold-and-precious-metals", "market-structure", "multi-timeframe-analysis", "breakout-and-retest", "liquidity-analysis"),
        "gold_scalper" to listOf("gold-and-precious-metals", "scalping", "momentum-trading", "execution-quality"),
        "critic" to listOf("critic-agent", "independent-evidence-assessment", "strategy-backtesting", "out-of-sample-testing", "overfitting-detection", "strategy-rejection"),
        "execution_agent" to listOf("order-management", "bitget-integration", "execution-quality", "trade-reconciliation", "live-trading"),
        "internal_audit" to listOf("internal-audit", "audit-trail", "anomaly-and-error-reporting")
    )
    fun specialist(agentId: String): List<String> = assignments[resolve(agentId)].orEmpty()

    /**
     * Maps a display name ("Cipher") or registry name ("InternalAudit") to its assignment id. A bare name
     * shared by several squads resolves to the one seated in [sessionAgents]. Unknown names are kept as is.
     */
    fun resolve(agentId: String, sessionAgents: Collection<String> = emptyList()): String {
        val name = normalize(agentId)
        if (name in assignments) return name
        val candidates = listOf("day_$name", "bot_$name", "agent_$name").filter { it in assignments }
        return sessionAgents.map(::normalize).firstOrNull { it in candidates }
            ?: candidates.firstOrNull()
            ?: assignments.keys.firstOrNull { it.replace("_", "") == name.replace("_", "") }
            ?: name
    }
    fun forAgent(agentId: String): List<String> {
        val orders = if (resolve(agentId) in orderOwners) listOf(LIVE_ORDERS) else emptyList()
        return (shared + specialist(agentId) + orders).distinct()
    }
    fun canPlaceOrders(agentId: String, live: Boolean): Boolean =
        live && LIVE_ORDERS in forAgent(agentId)
    fun forCycle(leadAgent: String, sessionAgents: Collection<String>): Map<String, List<String>> {
        val ids = (sessionAgents + leadAgent).map { resolve(it, sessionAgents) }.distinct()
        return ids.associateWith(::forAgent)
    }
    fun knownAgentIds(): Set<String> = assignments.keys
    private fun normalize(value: String): String = value.trim().lowercase().replace('-', '_').replace(' ', '_')
}
