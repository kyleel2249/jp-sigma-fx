package com.scalper.bot.trading

/**
 * The only instruments the bots and agents may trade: Tether Gold (XAUT), Solana (SOL) and Sophon (SOPH) USDT perpetuals.
 * Mirrors backend/functions/_lib/trading-universe.js. Consulted by [SafetyGate] for every order and by the market scanner.
 */
object SymbolPolicy {
    val ALLOWED: Set<String> = linkedSetOf("XAUTUSDT", "SOLUSDT", "SOPHUSDT")
    const val LABEL = "XAUT, SOL and SOPH"

    fun allowed(symbol: String?): Boolean {
        val s = symbol?.trim()?.uppercase() ?: return false
        return s in ALLOWED
    }

    fun rejection(symbol: String?): String =
        "${symbol?.takeIf { it.isNotBlank() } ?: "This symbol"} is not tradable: bots and agents may trade only $LABEL."
}
