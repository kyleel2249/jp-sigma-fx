package com.scalper.bot.trading

/** The pairs the user ticked for each department. */
data class PairSelection(val scalping: List<String>, val day: List<String>) {
    val all: List<String> get() = (scalping + day).distinct()
}

/**
 * What the bots and agents may trade: only explicitly selected Forex-linked Bitget USDT perpetuals.
 * The server holds the same selection (backend/functions/_lib/trading-universe.js). It limits new entries only; positions
 * already open on other symbols are still managed and can be closed. Pure Kotlin; [PairStore] persists it in the app.
 */
object TradingUniverse {
    /** Bitget lists GBP/USD as GBPUSDUSDT; a plain "GBPUSDT" contract does not exist (the exchange answers HTTP 400). */
    val defaultSymbols: List<String> = listOf("GBPUSDUSDT")
    val defaultSelection = PairSelection(scalping = defaultSymbols, day = defaultSymbols)
    /**
     * Pairs per department. 50 + 50 stays within the server's 100-symbol selection limit, and is above the number of forex
     * perpetuals Bitget lists, so "All Scalp" / "All Day" select every forex pair instead of silently stopping at 20.
     */
    const val MAX_PER_DEPARTMENT = 50
    private val FORMAT = Regex("^[A-Z0-9]{2,16}USDT$")

    @Volatile var selection: PairSelection = defaultSelection
        private set

    val symbols: List<String> get() = selection.all
    val label: String get() = symbols.joinToString(", ") { it.removeSuffix("USDT") }.ifEmpty { "no pairs (none selected)" }

    /** Older saved selections and callers used "GBPUSDT"; it means the GBPUSDUSDT contract, the only GBP/USD market Bitget lists. */
    fun canonical(symbol: String): String = com.scalper.bot.data.ForexMarketUniverse.contractCandidates(symbol).firstOrNull()
        ?: symbol.trim().uppercase()

    fun clean(list: List<String>): List<String> =
        list.map { canonical(it) }.filter { FORMAT.matches(it) && com.scalper.bot.data.ForexMarketUniverse.isBitgetForexPerpetual(it) }.distinct().take(MAX_PER_DEPARTMENT)

    fun select(next: PairSelection) { selection = PairSelection(clean(next.scalping), clean(next.day)) }

    fun allows(symbol: String): Boolean = symbol.trim().uppercase() in symbols

    fun rejection(symbol: String): String = "${symbol.take(24)} is not selected for trading. Selected: $label."
}
