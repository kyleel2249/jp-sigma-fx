package com.scalper.bot.trading

/** Single source of truth for analysis, backtest, forward-test and scan eligibility. */
object SelectedPairs {
    fun all(): List<String> = TradingUniverse.selection.all
    fun allows(symbol: String?): Boolean = !symbol.isNullOrBlank() && allows(symbol) && TradingUniverse.selection.all.any { TradingUniverse.canonical(it) == TradingUniverse.canonical(symbol) }
    fun <T> filter(items: Iterable<T>, symbolOf: (T) -> String?): List<T> = items.filter { allows(symbolOf(it)) }
    fun plainPairs(): Set<String> = setOf("GBPUSD")
    fun allowsPair(symbol: String?): Boolean =
        !symbol.isNullOrBlank() && TradingUniverse.allows(symbol)
    fun allowsRetestAgent(@Suppress("UNUSED_PARAMETER") agent: RetestAgent): Boolean = false
    fun describe(): String = all().joinToString().ifBlank { "no instruments selected" }
}
