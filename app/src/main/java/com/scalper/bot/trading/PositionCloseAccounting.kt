package com.scalper.bot.trading

/** Auditable cost breakdown for a simulated position after its final remaining slice closes. */
data class ClosedPositionCosts(
    val grossRemainingUsd: Double,
    val feesUsd: Double,
    /** Signed funding adjustment: negative is a charge, positive is a credit. */
    val fundingUsd: Double,
    val netRemainingUsd: Double,
    val totalNetUsd: Double
)

/**
 * Position-close close accounting. Partial TP proceeds are already in the position ledger, so this applies the full round-trip
 * cost budget to the remaining leg exactly once while returning the whole-trade net for reporting.
 */
object PositionCloseAccounting {
    fun close(
        grossRemainingUsd: Double,
        bankedUsd: Double,
        initialCapitalUsd: Double,
        leverage: Int,
        remainingMarginUsd: Double,
        liquidated: Boolean
    ): ClosedPositionCosts {
        require(grossRemainingUsd.isFinite() && bankedUsd.isFinite())
        require(initialCapitalUsd.isFinite() && initialCapitalUsd > 0.0 && leverage > 0 && remainingMarginUsd >= 0.0)
        val gross = if (liquidated) maxOf(grossRemainingUsd, -remainingMarginUsd) else grossRemainingUsd
        val notional = initialCapitalUsd * leverage
        val commission = notional * TakeProfitLadder.FEE_ROUND_TRIP_PCT / 100.0
        val slippage = notional * TakeProfitLadder.SLIPPAGE_ROUND_TRIP_PCT / 100.0
        val spread = notional * TakeProfitLadder.SPREAD_PCT / 100.0
        val funding = -(notional * TakeProfitLadder.FUNDING_BUFFER_PCT / 100.0)
        val fees = commission + slippage + spread
        val netRemaining = (gross - fees + funding).coerceAtLeast(-initialCapitalUsd - bankedUsd)
        return ClosedPositionCosts(gross, fees, funding, netRemaining, bankedUsd + netRemaining)
    }
}
