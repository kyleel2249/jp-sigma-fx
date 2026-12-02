package com.scalper.bot.agents

import com.scalper.bot.strategy.StrategyCodec
import com.scalper.bot.strategy.StrategySpec

data class LedgerEntry(
    val fingerprint: String,
    val specId: String,
    val symbol: String,
    val regime: String,
    val stage: String,       // GATES | CRITIC | BREAKER | DEMOTED
    val reason: String,
    val atMs: Long,
    val parentId: String? = null
)

/**
 * Every failed idea lands here. Proposing agents check it first so the same bad idea is not tested twice.
 * An entry blocks re-testing for the same symbol and market regime until it expires (default 30 days),
 * because an idea that fails in one regime may be fine in another and old verdicts should not last forever.
 */
class HypothesisLedger(
    private val ttlMs: Long = 30L * 24 * 3600 * 1000,
    private val cap: Int = 500
) {
    private val items = ArrayList<LedgerEntry>()

    /** Receives every newly discarded idea with its full rules, for the permanent record. */
    @Volatile var listener: ((LedgerEntry, StrategySpec) -> Unit)? = null

    @Synchronized
    fun record(spec: StrategySpec, symbol: String, regime: String, stage: String, reason: String, parentId: String?, nowMs: Long) {
        val fp = StrategyCodec.fingerprint(spec)
        if (items.any { it.fingerprint == fp && it.symbol == symbol && it.regime == regime && nowMs - it.atMs < ttlMs }) return
        val entry = LedgerEntry(fp, spec.id, symbol, regime, stage, reason.take(300), nowMs, parentId)
        items += entry
        listener?.invoke(entry, spec)
        while (items.size > cap) items.removeAt(0)
    }

    @Synchronized
    fun isKnownBad(spec: StrategySpec, symbol: String, regime: String, nowMs: Long): LedgerEntry? {
        val fp = StrategyCodec.fingerprint(spec)
        return items.lastOrNull { it.fingerprint == fp && it.symbol == symbol && it.regime == regime && nowMs - it.atMs < ttlMs }
    }

    /** How many ideas of this family failed recently in this symbol/regime (used by the Skeptic). */
    @Synchronized
    fun siblingFailures(family: String, symbol: String, regime: String, nowMs: Long): Int =
        items.count { it.fingerprint.startsWith("$family|") && it.symbol == symbol && it.regime == regime && nowMs - it.atMs < ttlMs }

    @Synchronized fun entries(): List<LedgerEntry> = items.toList()

    @Synchronized
    fun restore(list: List<LedgerEntry>) {
        items.clear()
        items.addAll(list.takeLast(cap))
    }
}
