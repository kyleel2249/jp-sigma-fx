package com.scalper.bot.data

/** Instrument boundaries for the dedicated Forex Day Trading strategy. */
object ForexMarketUniverse {
    /** The default spot FX pairs. Twelve Data serves every pair of two valid currencies (see [legs]); this is only the always-tracked set. */
    val SPOT_PAIRS = setOf("GBPUSD", "EURUSD", "AUDUSD", "NZDUSD", "USDJPY", "USDCAD", "USDCHF", "GBPJPY", "EURGBP", "EURJPY", "AUDCAD")

    /** Fiat bases whose USDT-margined Bitget perpetuals can be treated as FX-linked instruments. */
    val FIAT_BASE_CURRENCIES = setOf(
        "USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "NZD",
        "SGD", "HKD", "CNH", "CNY", "TRY", "MXN", "ZAR", "BRL",
        "PLN", "SEK", "NOK", "DKK", "HUF", "CZK", "RON", "THB"
    )

    /** Legacy constant retained for persisted strategy configuration compatibility. */
    const val GBP_USDT_CONTRACT = "GBPUSDT"
    /** The contract Bitget actually lists for GBP/USD. */
    const val GBP_PERPETUAL = "GBPUSDUSDT"
    /** Legacy short aliases -> exact Bitget FX perpetuals; BRL is quoted as USD/BRL on Bitget. */
    private val FX_PERPETUAL_ALIASES = mapOf(
        "GBPUSDT" to "GBPUSDUSDT",
        "EURUSDT" to "EURUSDUSDT",
        "BRLUSDT" to "USDBRLUSDT"
    )
    val STRATEGY_PAIRS = SPOT_PAIRS + FX_PERPETUAL_ALIASES.keys + FX_PERPETUAL_ALIASES.values + "USDBRL"

    fun isBitgetForexPerpetual(symbol: String): Boolean {
        val raw = symbol.trim().uppercase()
        if (raw in FX_PERPETUAL_ALIASES) return true
        val pair = raw
        if (!pair.endsWith("USDT") || pair.length <= 4) return false
        val head = pair.dropLast(4)
        if (head in FIAT_BASE_CURRENCIES) return true
        // USDT-margined FX contracts named for the currency pair, e.g. GBPUSDUSDT, EURUSDUSDT, USDJPYUSDT.
        return head.length == 6 && head.take(3) != head.takeLast(3) &&
            head.take(3) in FIAT_BASE_CURRENCIES && head.takeLast(3) in FIAT_BASE_CURRENCIES
    }

    /** "GBPUSDUSDT" and "GBPUSDT" both give "GBP/USD"; "USDJPYUSDT" gives "USD/JPY". Other symbols are returned unchanged. */
    fun displayPair(symbol: String): String {
        val head = canonicalForexPair(symbol)
        return if (head.length == 6 && (isBitgetForexPerpetual(symbol) || isBitgetForexCfd(symbol) || head in SPOT_PAIRS)) {
            head.take(3) + "/" + head.takeLast(3)
        } else symbol
    }

    /**
     * Names a venue may use for the same market, configured name first: "GBPUSDT" also tries "GBPUSDUSDT" and the reverse.
     * Callers use the first one the exchange actually serves, so a naming difference cannot silently empty a scan.
     */
    fun contractCandidates(symbol: String): List<String> {
        val s = symbol.trim().uppercase()
        FX_PERPETUAL_ALIASES[s]?.let { return listOf(it, s).distinct() }
        val head = s.removeSuffix("USDT")
        val alternate = when {
            !isBitgetForexPerpetual(s) -> null
            head.length == 3 && head != "USD" -> head + "USDUSDT"
            head.length == 6 && head.endsWith("USD") && head.take(3) != "USD" -> head.take(3) + "USDT"
            else -> null
        }
        return listOfNotNull(s, alternate).distinct()
    }

    /** Base and quote currency of an FX symbol (spot, CFD or USDT perpetual): "EURUSDUSDT" and "EURUSDT" are EUR to USD. */
    fun legs(symbol: String): Pair<String, String>? {
        val pair = canonicalForexPair(symbol)
        if (pair.length != 6) return null
        val base = pair.take(3)
        val quote = pair.takeLast(3)
        return if (base != quote && base in CFD_CURRENCIES && quote in CFD_CURRENCIES) base to quote else null
    }

    private val MAJORS = setOf("EURUSD", "GBPUSD", "USDJPY", "USDCHF", "AUDUSD", "NZDUSD", "USDCAD")

    /** The seven major pairs, whatever the contract naming (GBPUSD, GBPUSD.s, GBPUSDUSDT, GBPUSDT). */
    fun isMajor(symbol: String): Boolean {
        val head = symbol.trim().uppercase().substringBefore('.').removeSuffix("USDT")
        return (if (head.length == 3 && head != "USD") head + "USD" else head) in MAJORS
    }

    /**
     * Every active ISO 4217 fiat currency plus offshore CNH (same list as backend/functions/_lib/bitget-cfd.js), so no
     * Bitget forex CFD is hidden. Metals (XAU, XAG, XPT, XPD), SDR and test codes are not forex and are absent.
     */
    val CFD_CURRENCIES: Set<String> = (
        "AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD " +
        "CAD CDF CHF CLP CNH CNY COP CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD " +
        "HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD " +
        "MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR " +
        "RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS " +
        "UAH UGX USD UYU UZS VES VND VUV WST XAF XCD XOF XPF YER ZAR ZMW ZWG ZWL"
    ).split(' ').toSet()

    /** Bitget CFD account-mode suffix: .s (zero-fee), .pro, none (ECN), or another short suffix Bitget may add. */
    val CFD_SYMBOL = Regex("^[A-Z]{6}(?:\\.[a-z0-9]{1,6})?$")

    /** Bitget CFD symbols retain the account's mode suffix (.s / .pro); they are not crypto futures. */
    /** Preserve Bitget's case-sensitive account suffix while normalising the ISO currency codes. */
    fun normaliseBitgetForexCfdSymbol(symbol: String): String {
        val raw = symbol.trim()
        val base = raw.substringBefore('.').uppercase()
        val suffix = raw.substringAfter('.', "").lowercase()
        return when {
            suffix.isEmpty() -> base
            suffix.matches(Regex("^[a-z0-9]{1,6}$")) -> "$base.$suffix"
            else -> raw
        }
    }

    fun isBitgetForexCfd(symbol: String): Boolean {
        val pair = normaliseBitgetForexCfdSymbol(symbol).substringBefore('.')
        return pair.length == 6 && pair.take(3) != pair.takeLast(3) && pair.take(3) in CFD_CURRENCIES && pair.takeLast(3) in CFD_CURRENCIES
    }

    fun canonicalForexPair(symbol: String): String {
        val raw = symbol.trim().uppercase().substringBefore('.')
        FX_PERPETUAL_ALIASES[raw]?.let { return it.removeSuffix("USDT") }
        val head = normaliseBitgetForexCfdSymbol(symbol).substringBefore('.').removeSuffix("USDT")
        return if (head.length == 3 && head != "USD") head + "USD" else head
    }

    /** Strict FX-pair predicate for autonomous entries; a single fiat-vs-USDT contract is not a forex pair. */
    fun isForexCurrencyPair(symbol: String): Boolean {
        val raw = symbol.trim().uppercase().substringBefore('.')
        if (raw in FX_PERPETUAL_ALIASES) return true
        val pair = normaliseBitgetForexCfdSymbol(symbol).uppercase()
        if (pair in SPOT_PAIRS || isBitgetForexCfd(pair)) return true
        val head = pair.removeSuffix("USDT")
        return pair.endsWith("USDT") && head.length == 6 &&
            head.take(3) != head.takeLast(3) &&
            head.take(3) in FIAT_BASE_CURRENCIES && head.takeLast(3) in FIAT_BASE_CURRENCIES
    }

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