package com.scalper.bot.trading

import com.scalper.bot.accounting.LedgerTrade
import org.junit.Assert.assertTrue
import org.junit.Test

class TradeInsightsTest {
    private fun trade(side: String, exit: Double, gross: Double, fees: Double) =
        LedgerTrade("1", "GBPUSDUSDT", side, 0L, 600_000L, 1.25, exit, 100.0, gross, fees, 0.0, false, emptyList())

    @Test fun explainsAShortThatLost() {
        val text = TradeInsights.reasons(trade("SHORT", 1.26, -1.0, 0.1), null).joinToString(" ")
        assertTrue(text.contains("against this short"))
        assertTrue(text.contains("could not be matched"))
    }

    @Test fun explainsCostsTurningAGainIntoALoss() {
        val text = TradeInsights.reasons(trade("LONG", 1.2501, 0.01, 0.15), null).joinToString(" ")
        assertTrue(text.contains("smaller than the costs"))
    }
}
