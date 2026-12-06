package com.scalper.bot.agents

import com.scalper.bot.strategy.StrategyCodec
import com.scalper.bot.trading.RejectedRegistry
import com.scalper.bot.strategy.StrategySpec

data class LedgerEntry(
    val fingerprint: String,
    val specId: String,
    val symbol: String,
    val regime: String,
    val stage: String,       // GATES | CRITIC | BREAKER | DEMOTED
    val reason: String,
    val atMs: Long,
    val parentId: String? = null,
    val session: String = "UNKNOWN"
)

/**
 * Every failed idea lands here. Proposing agents check it first so the same bad idea is not tested twice.
 * An entry blocks re-testing for the same symbol and market regime until it expires (default 30 days),
 * because an idea that fails in one regime may be fine in another and old verdicts should not last forever.
 */
class HypothesisLedger(
    private val ttlMs: Long = Long.MAX_VALUE,
    private val cap: Int = 100000
) {
    private val items = ArrayList<LedgerEntry>()

    /** Receives every newly discarded idea with its full rules, for the permanent record. */
    @Volatile var listener: ((LedgerEntry, StrategySpec) -> Unit)? = null

    /** On in the app: Breaker failures and demotions become permanent rejections in the [RejectedRegistry]. */
    @Volatile var permanentRejections = false

    private fun sessionOf(spec: StrategySpec): String = spec.id.substringBefore(":").takeIf { it in setOf("NEW_YORK","LONDON","ASIA") } ?: "UNKNOWN"

    @Synchronized
    fun record(spec: StrategySpec, symbol: String, regime: String, stage: String, reason: String, parentId: String?, nowMs: Long, sessionOverride: String? = null) {
        val fp = StrategyCodec.fingerprint(spec)
        val session = sessionOf(spec).takeIf { it != "UNKNOWN" } ?: sessionOverride?.takeIf { it in setOf("NEW_YORK", "LONDON", "ASIA") } ?: "UNKNOWN"
        if (items.any { it.fingerprint == fp && it.symbol == symbol && it.regime == regime && it.session == session && nowMs >= it.atMs }) return
        val entry = LedgerEntry(fp, spec.id, symbol, regime, stage, reason.take(300), nowMs, parentId, session)
        // Failing the Breaker, or being demoted on real results, is final: the idea may not return under another symbol or regime.
        if (permanentRejections && (stage == "BREAKER" || stage == "DEMOTED")) RejectedRegistry.reject(RejectedRegistry.specKey(fp), "$stage: ${reason.take(200)}", spec.id, liveOnly = false, nowMs = nowMs)
        items += entry
        listener?.invoke(entry, spec)
        while (items.size > cap) items.removeAt(0)
    }

    @Synchronized
    fun isKnownBad(spec: StrategySpec, symbol: String, regime: String, nowMs: Long, sessionOverride: String? = null): LedgerEntry? {
        val fp = StrategyCodec.fingerprint(spec)
        val session = sessionOf(spec).takeIf { it != "UNKNOWN" } ?: sessionOverride?.takeIf { it in setOf("NEW_YORK", "LONDON", "ASIA") } ?: "UNKNOWN"
        RejectedRegistry.get(RejectedRegistry.specKey(fp))?.let {
            return LedgerEntry(fp, spec.id, symbol, regime, "REJECTED", it.reason, it.atMs, null, session)
        }
        return items.lastOrNull { it.fingerprint == fp && it.symbol == symbol && it.regime == regime && it.session == session && nowMs - it.atMs < ttlMs }
    }

    /** How many ideas of this family failed recently in this symbol/regime (used by the Skeptic). */
    @Synchronized
    fun siblingFailures(family: String, symbol: String, regime: String, nowMs: Long, session: String? = null): Int =
        items.count { it.fingerprint.startsWith("$family|") && it.symbol == symbol && it.regime == regime && (session == null || it.session == session) && nowMs - it.atMs < ttlMs }

    @Synchronized fun entries(): List<LedgerEntry> = items.toList()

    @Synchronized
    fun restore(list: List<LedgerEntry>) {
        items.clear()
        items.addAll(list.takeLast(cap))
    }
}
