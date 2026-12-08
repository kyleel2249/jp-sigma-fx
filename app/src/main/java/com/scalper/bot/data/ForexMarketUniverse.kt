package com.scalper.bot.data

/** Instrument boundaries for the dedicated Forex Day Trading strategy. */
object ForexMarketUniverse {
    /** Twelve Data FX spot pairs; never queried through Bitget perpetual endpoints. */
    val SPOT_PAIRS = setOf("GBPUSD", "EURUSD", "AUDUSD", "NZDUSD", "USDJPY", "USDCAD", "USDCHF", "GBPJPY", "EURGBP", "EURJPY")
    /** Exchange-listed contract candidate; it must be present in the active Bitget catalogue at runtime. */
    const val GBP_USDT_CONTRACT = "GBPUSDT"
    val STRATEGY_PAIRS = SPOT_PAIRS + GBP_USDT_CONTRACT
    fun isForexStrategyPair(symbol: String): Boolean = symbol.trim().uppercase() in STRATEGY_PAIRS
}
