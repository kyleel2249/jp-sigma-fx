package com.scalper.bot.history

import com.scalper.bot.agents.CriticChange
import com.scalper.bot.agents.IdeaObserver
import com.scalper.bot.agents.LedgerEntry
import com.scalper.bot.agents.RuleText
import com.scalper.bot.strategy.StrategyCodec
import com.scalper.bot.strategy.StrategySpec
import java.io.File

/** Writes the agents' learning into the journal. Each idea is announced as new only once per symbol. */
class LearningRecorder(private val seenFile: File, private val sink: (JournalEvent) -> Unit, private val now: () -> Long = System::currentTimeMillis) : IdeaObserver {
    private val seen: HashSet<String> by lazy { HashSet(if (seenFile.isFile) seenFile.readLines() else emptyList()) }

    @Synchronized
    private fun unseen(keys: List<Pair<String, StrategySpec>>): List<StrategySpec> {
        val fresh = keys.filter { seen.add(it.first) }
        if (fresh.isNotEmpty()) {
            seenFile.parentFile?.mkdirs()
            seenFile.appendText(fresh.joinToString("") { it.first.replace('\n', ' ') + "\n" })
        }
        return fresh.map { it.second }
    }

    private fun key(kind: String, symbol: String, spec: StrategySpec) = "$kind|$symbol|${StrategyCodec.fingerprint(spec)}"

    override fun authored(symbol: String, regime: String, specs: List<StrategySpec>) {
        val fresh = unseen(specs.map { key("new", symbol, it) to it })
        if (fresh.isNotEmpty()) sink(JournalEvent(now(), EventType.NEW_IDEA, symbol, "${fresh.size} new ideas developed ($regime)", fresh.map(RuleText::describe)))
    }

    override fun rewritten(symbol: String, change: CriticChange, adopted: Boolean, verdict: String) {
        val losers = change.targeted.joinToString(", ") { "${it.side} ${"%.2f".format(java.util.Locale.US, it.pct)}% ${it.exit}" }
        sink(
            JournalEvent(
                now(), EventType.REWRITE, symbol, "Critic rewrote ${change.ruleDescription} of ${change.parentId}: ${if (adopted) "kept" else "rejected"}",
                listOf(
                    "old rule: ${change.before}", "rewritten rule: ${change.after}",
                    "new strategy: ${RuleText.describe(change.newSpec)}",
                    "losing trades examined: $losers", "losers avoided: ${change.avoidedLosers}",
                    "backtest profit factor: ${"%.2f".format(java.util.Locale.US, change.pfBefore)} -> ${"%.2f".format(java.util.Locale.US, change.pfAfter)}",
                    "verdict: $verdict"
                )
            )
        )
    }

    override fun approved(symbol: String, spec: StrategySpec, verdict: String) {
        if (unseen(listOf(key("ok", symbol, spec) to spec)).isNotEmpty()) {
            sink(JournalEvent(now(), EventType.APPROVED, symbol, "Idea approved: ${spec.id}", listOf(RuleText.describe(spec), verdict)))
        }
    }

    fun discarded(e: LedgerEntry, rules: String) {
        sink(
            JournalEvent(
                e.atMs, EventType.DISCARDED, e.symbol, "Discarded at ${e.stage}: ${e.specId}",
                listOfNotNull("rules: $rules", "verdict: ${e.evidence.headline}", "reason: ${e.reason}", "market regime: ${e.regime}", e.parentId?.let { "rewritten from: $it" }) +
                    e.explain()
            )
        )
    }
}
