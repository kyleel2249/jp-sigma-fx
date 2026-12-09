package com.scalper.bot.data

/** Instrument boundaries for the dedicated Forex Day Trading strategy. */
object ForexMarketUniverse {
    /** Twelve Data spot FX pairs; these are not Bitget contracts. */
    val SPOT_PAIRS = setOf("GBPUSD", "EURUSD", "AUDUSD", "NZDUSD", "USDJPY", "USDCAD", "USDCHF", "GBPJPY", "EURGBP", "EURJPY")

    /** Fiat bases whose USDT-margined Bitget perpetuals can be treated as FX-linked instruments. */
    val FIAT_BASE_CURRENCIES = setOf(
        "USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "NZD",
        "SGD", "HKD", "CNH", "CNY", "TRY", "MXN", "ZAR", "BRL",
        "PLN", "SEK", "NOK", "DKK", "HUF", "CZK", "RON", "THB"
    )

    /** Legacy constant retained for persisted strategy configuration compatibility. */
    const val GBP_USDT_CONTRACT = "GBPUSDT"
    val STRATEGY_PAIRS = SPOT_PAIRS + GBP_USDT_CONTRACT

    fun isBitgetForexPerpetual(symbol: String): Boolean {
        val pair = symbol.trim().uppercase()
        if (!pair.endsWith("USDT") || pair.length <= 4) return false
        return pair.dropLast(4) in FIAT_BASE_CURRENCIES
    }

    private val CFD_CURRENCIES = FIAT_BASE_CURRENCIES + setOf("CLP", "COP", "ILS", "IDR", "INR", "TWD", "AED", "ARS", "BGN", "BHD", "EGP", "ISK", "KRW", "KWD", "MYR", "PHP", "QAR", "RUB", "SAR", "UAH", "UYU", "VND", "GHS", "NGN", "KES", "PEN", "MAD", "PKR", "BDT", "LKR", "OMR", "JOD")

    /** Bitget CFD symbols retain the account's mode suffix (.s / .pro); they are not crypto futures. */
    /** Preserve Bitget's case-sensitive account suffix while normalising the ISO currency codes. */
    fun normaliseBitgetForexCfdSymbol(symbol: String): String {
        val raw = symbol.trim()
        val base = raw.substringBefore('.').uppercase()
        val suffix = raw.substringAfter('.', "").lowercase()
        return when (suffix) {
            "s" -> "$base.s"
            "pro" -> "$base.pro"
            "p" -> "$base.p"
            "" -> base
            else -> raw
        }
    }

    fun isBitgetForexCfd(symbol: String): Boolean {
        val pair = normaliseBitgetForexCfdSymbol(symbol).substringBefore('.')
        return pair.length == 6 && pair.take(3) in CFD_CURRENCIES && pair.takeLast(3) in CFD_CURRENCIES
    }

    fun canonicalForexPair(symbol: String): String =
        normaliseBitgetForexCfdSymbol(symbol).substringBefore('.')

    fun isForexStrategyPair(symbol: String): Boolean {
        val pair = symbol.trim().uppercase()
        return pair in SPOT_PAIRS || isBitgetForexPerpetual(pair) || isBitgetForexCfd(pair)
    }

    /** Returns every currently active FX-linked Bitget perpetual from the exchange-synced catalogue. */
    fun activeBitgetForexPerpetuals(instruments: List<Instrument>): List<String> =
        instruments.asSequence()
            .filter { it.exchange.equals("bitget", ignoreCase = true) && it.quote == "USDT" }
            .map { it.symbol.uppercase() }
            .filter(::isBitgetForexPerpetual)
            .distinct().sorted().toList()
}