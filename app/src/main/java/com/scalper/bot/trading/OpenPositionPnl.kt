package com.scalper.bot.trading

/** Net result of a position that is still open, valued at the pair's current price. */
data class OpenPnl(
    val markPrice: Double,
    /** Price movement only, plus any take-profit slice already booked. */
    val grossUsd: Double,
    /** Estimated fees, spread, slippage and funding for the whole round trip. */
    val costsUsd: Double,
    val netUsd: Double
)

/** Pure Kotlin. */
object OpenPositionPnl {
    private fun direction(side: String) = if (side.equals("SHORT", ignoreCase = true)) -1.0 else 1.0

    /** Price-only result of the part of a Demo position that is still open, as the close ledger expects it. */
    fun demoRemainingGross(m: ManagedPosition, exitPrice: Double): Double =
        direction(m.position.side) * (exitPrice / m.position.entryPrice - 1.0) * m.position.allocatedCapitalUsd * m.leverage

    /** What a Demo position would book if it were closed at [markPrice] now; the same sum the close ledger uses. */
    fun demo(m: ManagedPosition, markPrice: Double): OpenPnl? {
        val p = m.position
        if (!markPrice.isFinite() || markPrice <= 0.0 || p.entryPrice <= 0.0 || m.initialCapitalUsd <= 0.0 || m.leverage <= 0) return null
        val remaining = demoRemainingGross(m, markPrice)
        val c = DemoTradeAccounting.close(remaining, m.bankedUsd, m.initialCapitalUsd, m.leverage, p.allocatedCapitalUsd, liquidated = false)
        val gross = c.grossRemainingUsd + m.bankedUsd
        return OpenPnl(markPrice, gross, gross - c.totalNetUsd, c.totalNetUsd)
    }

    /** A Live position from the exchange's own [size] (base units) and [entryPrice]. Costs are an estimate. */
    fun live(side: String, size: Double, entryPrice: Double, markPrice: Double): OpenPnl? {
        if (!markPrice.isFinite() || markPrice <= 0.0 || !(size > 0.0) || !(entryPrice > 0.0)) return null
        val gross = direction(side) * (markPrice - entryPrice) * size
        val costs = size * entryPrice * TakeProfitLadder.ROUND_TRIP_PCT / 100.0
        return OpenPnl(markPrice, gross, costs, gross - costs)
    }
}
