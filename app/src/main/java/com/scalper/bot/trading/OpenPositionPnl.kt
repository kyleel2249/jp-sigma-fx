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

    /**
     * A Live position from the exchange's own [size] (base units) and [entryPrice]. Costs are estimates, raised to what
     * Bitget reports when that is higher: [paidFeeUsd] already deducted on entry, [fundingUsd] signed (negative = paid).
     * A reported funding credit is never added, so the net figure errs low.
     */
    fun live(side: String, size: Double, entryPrice: Double, markPrice: Double, paidFeeUsd: Double? = null, fundingUsd: Double? = null): OpenPnl? {
        if (!markPrice.isFinite() || markPrice <= 0.0 || !(size > 0.0) || !(entryPrice > 0.0)) return null
        val gross = direction(side) * (markPrice - entryPrice) * size
        val d = deductions(size, entryPrice, paidFeeUsd, fundingUsd)
        return OpenPnl(markPrice, gross, d.totalUsd, gross - d.totalUsd)
    }

    fun live(held: ExchangePosition, side: String, entryPrice: Double, markPrice: Double): OpenPnl? =
        live(side, held.size, entryPrice, markPrice, held.paidFeeUsd, held.fundingUsd)

    fun deductions(size: Double, entryPrice: Double, paidFeeUsd: Double? = null, fundingUsd: Double? = null): Deductions {
        val notional = size * entryPrice
        fun share(pct: Double) = notional * pct / 100.0
        val oneLegFee = share(TakeProfitLadder.FEE_ROUND_TRIP_PCT / 2.0)
        val entryFee = maxOf(oneLegFee, paidFeeUsd?.takeIf { it.isFinite() }?.let { kotlin.math.abs(it) } ?: 0.0)
        val funding = maxOf(share(TakeProfitLadder.FUNDING_BUFFER_PCT), fundingUsd?.takeIf { it.isFinite() }?.let { -it } ?: 0.0)
        val total = share(TakeProfitLadder.ROUND_TRIP_PCT) + (entryFee - oneLegFee) + (funding - share(TakeProfitLadder.FUNDING_BUFFER_PCT))
        return Deductions(entryFee + oneLegFee, total - entryFee - oneLegFee - funding, funding, total)
    }

    /** The exit price at which the net result is zero. */
    fun breakEven(side: String, size: Double, entryPrice: Double, costsUsd: Double): Double? =
        if (size > 0.0 && entryPrice > 0.0) entryPrice + direction(side) * costsUsd / size else null
}

/** What is taken off the price movement: trading fees both ways, spread and slippage, and funding. */
data class Deductions(val feesUsd: Double, val slippageUsd: Double, val fundingUsd: Double, val totalUsd: Double)
