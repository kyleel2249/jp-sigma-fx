package com.scalper.bot.trading

import java.util.Locale

/**
 * Measures what each optional confirmation did to outcomes: net result per trade with it and without it. This is the
 * evidence to look at before turning any confirmation into a requirement. Pure Kotlin.
 */
object ConfirmationImpact {
    val OPTIONAL = listOf("m5_strong_rejection", "h1_decisive_break", "m15_aligned", "m15_weakening", "m15_pullback",
        "rsi_agrees", "fvg", "liquidity_sweep")
    /** Below this many trades on either side a difference is mostly noise. */
    const val MIN_SAMPLE = 30

    data class Row(val tag: String, val with: Int, val withAvgPct: Double, val without: Int, val withoutAvgPct: Double) {
        val enough: Boolean get() = with >= MIN_SAMPLE && without >= MIN_SAMPLE
    }

    /** [trades] are (signal tags, net percent after costs). A confirmation that never appeared is left out. */
    fun rows(trades: List<Pair<List<String>, Double>>): List<Row> = OPTIONAL.mapNotNull { tag ->
        val (has, lacks) = trades.partition { tag in it.first }
        if (has.isEmpty()) null
        else Row(tag, has.size, has.map { it.second }.average(), lacks.size,
            if (lacks.isEmpty()) 0.0 else lacks.map { it.second }.average())
    }

    fun notes(trades: List<Pair<List<String>, Double>>): List<String> = rows(trades).map {
        String.format(Locale.US, "%s: %d trades avg %+.3f%% with it, %d avg %+.3f%% without%s",
            it.tag, it.with, it.withAvgPct, it.without, it.withoutAvgPct, if (it.enough) "" else " (sample too small)")
    }
}
