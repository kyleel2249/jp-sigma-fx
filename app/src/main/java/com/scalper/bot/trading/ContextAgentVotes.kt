package com.scalper.bot.trading

import java.util.Locale

/** What Oracle and Meridian may look at: backend market data for one contract. Pure Kotlin so the server runner can share it. */
data class ContextInputs(val symbol: String, val oracleOk: Boolean, val eventBlocked: Boolean, val markets: Map<String, Double>)

/** Base asset as the market-data provider names it: "1000PEPEUSDT" is "PEPE". */
fun marketBase(symbol: String): String =
    symbol.uppercase(Locale.US).removeSuffix("USDT").replace(Regex("^1(000)+(?=[A-Z])"), "")

/** The shared thresholds behind Oracle's and Meridian's leanings, used by both the analyst panel and the strategy vote. */
object ContextLean {
    const val PROXY_MOVE_PCT = 0.20
    const val BREADTH_UP = 0.75
    const val BREADTH_DOWN = 0.25
    const val GOLD_MOVE_PCT = 0.5
    const val CRYPTO_MOVE_PCT = 2.0

    fun isGold(symbol: String) = symbol.uppercase(Locale.US).contains("XAU")

    /** +1 long, -1 short, 0 when the macro proxies are missing, mixed or a release is near. */
    fun oracle(i: ContextInputs): Int {
        if (!i.oracleOk || i.eventBlocked) return 0
        val gold = isGold(i.symbol)
        val proxy = if (gold) i.markets["XAUT/USD_CHANGE_PCT"] else i.markets["RISK_ASSET_AVERAGE_CHANGE_PCT"]
        val breadth = if (gold) null else i.markets["RISK_ASSET_BREADTH_UP"]
        val bullish = (proxy != null && proxy >= PROXY_MOVE_PCT) || (breadth != null && breadth >= BREADTH_UP)
        val bearish = (proxy != null && proxy <= -PROXY_MOVE_PCT) || (breadth != null && breadth <= BREADTH_DOWN)
        return when { bullish && !bearish -> 1; bearish && !bullish -> -1; else -> 0 }
    }

    /** The traded asset's own daily move. */
    fun meridian(i: ContextInputs): Int {
        if (i.eventBlocked) return 0
        val base = marketBase(i.symbol)
        val change = i.markets["$base/USD_CHANGE_PCT"] ?: return 0
        val move = if (base == "XAUT" || base == "XAU") GOLD_MOVE_PCT else CRYPTO_MOVE_PCT
        return when { change >= move -> 1; change <= -move -> -1; else -> 0 }
    }
}
