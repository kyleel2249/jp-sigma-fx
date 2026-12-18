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

    fun describe(): String = all().joinToString(", ").ifEmpty { "no pairs (none selected)" }

    private fun cfdSelection(): List<String> = try { ForexPairStore.selection.all } catch (_: RuntimeException) { emptyList() }
}
