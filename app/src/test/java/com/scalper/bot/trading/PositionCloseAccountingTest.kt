package com.scalper.bot.trading

import org.junit.Assert.assertEquals
import org.junit.Test

class PositionCloseAccountingTest {
    @Test fun deductsRoundTripChargesOnceAcrossPartialTps() {
        val result = PositionCloseAccounting.close(
            grossRemainingUsd = 10.0,
            bankedUsd = 5.0,
            initialCapitalUsd = 100.0,
            leverage = 10,
            remainingMarginUsd = 50.0,
            liquidated = false
        )
        assertEquals(10.0, result.grossRemainingUsd, 1e-9)
        assertEquals(1.9, result.feesUsd, 1e-9)
        assertEquals(-0.1, result.fundingUsd, 1e-9)
        assertEquals(8.0, result.netRemainingUsd, 1e-9)
        assertEquals(13.0, result.totalNetUsd, 1e-9)
    }

    @Test fun liquidationLossCannotExceedOriginalPostedCapitalAfterCosts() {
        val result = PositionCloseAccounting.close(
            grossRemainingUsd = -500.0,
            bankedUsd = 0.0,
            initialCapitalUsd = 100.0,
            leverage = 10,
            remainingMarginUsd = 100.0,
            liquidated = true
        )
        assertEquals(-100.0, result.totalNetUsd, 1e-9)
    }
}
