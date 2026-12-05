package com.scalper.bot.trading

/**
 * What the bots and agents may trade: Tether Gold, Solana and Sophon. Mirrors backend/functions/_lib/trading-universe.js.
 * It limits new entries only; positions already open on other symbols are still managed and can be closed.
 */
object TradingUniverse {
    val symbols: List<String> = listOf("XAUTUSDT", "SOLUSDT", "SOPHUSDT")
    const val LABEL = "XAUT, SOL and SOPH"

    fun allows(symbol: String): Boolean = symbol.trim().uppercase() in symbols

    fun rejection(symbol: String): String = "${symbol.take(24)} is not tradable: only $LABEL may be traded."
}
