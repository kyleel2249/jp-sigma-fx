package com.scalper.bot.trading

import com.scalper.bot.data.ForexMarketUniverse

/**
 * The one answer to "may this pair be analysed, backtested or forward-tested?": only pairs the user has selected.
 * That is the USDT forex perpetuals in [TradingUniverse] plus the Bitget forex CFD pairs in [ForexPairStore].
 * An empty selection allows nothing, and there is no fallback list. Pure lookups, no side effects.
 */
object SelectedPairs {
    /** Every selected pair: perpetuals first, then CFDs, without duplicates. */
    fun all(): List<String> = (TradingUniverse.symbols + cfdSelection()).distinct()

    fun allows(symbol: String?): Boolean {
        if (symbol.isNullOrBlank()) return false
        if (TradingUniverse.allows(TradingUniverse.canonical(symbol))) return true
        val cfd = try { ForexMarketUniverse.normaliseBitgetForexCfdSymbol(symbol) } catch (_: RuntimeException) { symbol.trim() }
        return cfd in cfdSelection()
    }

    /** Keeps only the selected pairs, in their original order. */
    fun <T> filter(items: Iterable<T>, symbolOf: (T) -> String?): List<T> = items.filter { allows(symbolOf(it)) }

    /** Selected pairs as plain six-letter pairs, so EURUSDUSDT, EURUSD.s and EURUSD all read as EURUSD. */
    fun plainPairs(): Set<String> = all().map { ForexMarketUniverse.canonicalForexPair(it) }.toSet()

    /** True when [symbol], in any naming (perpetual, CFD with account suffix, plain pair), is a selected pair. */
    fun allowsPair(symbol: String?): Boolean =
        !symbol.isNullOrBlank() && ForexMarketUniverse.canonicalForexPair(symbol) in plainPairs()

    /**
     * A retest agent may be analysed only when its own pair is selected. A synthetic cross (EURGBP) is never analysed
     * because one of its legs (EURUSD) is selected. Mirrors backend/functions/_lib/selected-scope.js.
     */
    fun allowsRetestAgent(agent: RetestAgent): Boolean = allowsPair(agent.symbol)

    fun describe(): String = all().joinToString(", ").ifEmpty { "no pairs (none selected)" }

    private fun cfdSelection(): List<String> = try { ForexPairStore.selection.all } catch (_: RuntimeException) { emptyList() }
}
