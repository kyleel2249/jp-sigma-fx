package com.scalper.bot.trading

/** Department selection shape for the supported GBP/USD and Gold perpetuals. */
data class PairSelection(val scalping: List<String>, val day: List<String>) {
    val all: List<String> get() = (scalping + day).distinct()
}

/** JP SIGMA FX trades the approved GBP/USD and Gold Bitget USDT perpetuals. */
object TradingUniverse {
    const val ONLY_SYMBOL = "GBPUSDUSDT"
    const val GOLD_SYMBOL = "XAUUSDT"
    val defaultSymbols: List<String> = listOf(ONLY_SYMBOL, GOLD_SYMBOL)
    val defaultSelection = PairSelection(defaultSymbols, defaultSymbols)
    const val MAX_PER_DEPARTMENT = 2
    @Volatile var selection: PairSelection = defaultSelection
        private set
    val symbols: List<String> get() = defaultSymbols
    val label: String get() = "GBP/USD and Gold perpetuals (GBPUSDUSDT, XAUUSDT)"
    fun canonical(symbol: String): String =
        com.scalper.bot.data.ForexMarketUniverse.contractCandidates(symbol).firstOrNull() ?: symbol.trim().uppercase()
    fun clean(list: List<String>): List<String> = list.map(::canonical).filter { it in defaultSymbols }.distinct().take(MAX_PER_DEPARTMENT)
    fun select(next: PairSelection) {
        selection = PairSelection(clean(next.scalping), clean(next.day))
    }
    fun allows(symbol: String): Boolean = canonical(symbol) in defaultSymbols
    fun rejection(symbol: String): String = "$symbol is not tradable. JP SIGMA FX supports ${defaultSymbols.joinToString()}."
}
