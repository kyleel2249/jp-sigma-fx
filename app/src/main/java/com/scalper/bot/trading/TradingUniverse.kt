package com.scalper.bot.trading

/** The pairs the user ticked for each department. */
data class PairSelection(val scalping: List<String>, val day: List<String>) {
    val all: List<String> get() = (scalping + day).distinct()
}

/**
 * What the bots and agents may trade: the user's own selection of Bitget USDT perpetuals (XAUT, SOL and SOPH until changed).
 * The server holds the same selection (backend/functions/_lib/trading-universe.js). It limits new entries only; positions
 * already open on other symbols are still managed and can be closed. Pure Kotlin; [PairStore] persists it in the app.
 */
object TradingUniverse {
    val defaultSymbols: List<String> = listOf("XAUTUSDT", "SOLUSDT", "SOPHUSDT")
    val defaultSelection = PairSelection(scalping = defaultSymbols, day = listOf("SOLUSDT", "XAUTUSDT", "SOPHUSDT", "GBPUSDT"))
    const val MAX_PER_DEPARTMENT = 20
    private val FORMAT = Regex("^[A-Z0-9]{2,16}USDT$")

    @Volatile var selection: PairSelection = defaultSelection
        private set

    val symbols: List<String> get() = selection.all
    val label: String get() = symbols.joinToString(", ") { it.removeSuffix("USDT") }.ifEmpty { "no pairs (none selected)" }

    fun clean(list: List<String>): List<String> =
        list.map { it.trim().uppercase() }.filter(FORMAT::matches).distinct().take(MAX_PER_DEPARTMENT)

    fun select(next: PairSelection) { selection = PairSelection(clean(next.scalping), clean(next.day)) }

    fun allows(symbol: String): Boolean = symbol.trim().uppercase() in symbols

    /** Gold contracts the Gold agents may always paper trade, ticked or not. Live follows the selection only. */
    // XAUUSDT is not listed on Bitget and is never requested; every Gold agent orders the XAUT contract.
    val demoGoldContracts: List<String> = listOf("XAUTUSDT")

    fun allowsGold(contract: String, demo: Boolean): Boolean =
        allows(contract) || (demo && contract.trim().uppercase() in demoGoldContracts)

    fun rejection(symbol: String): String = "${symbol.take(24)} is not selected for trading. Selected: $label."
}
