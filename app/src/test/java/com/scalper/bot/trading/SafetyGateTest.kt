package com.scalper.bot.trading

import com.scalper.bot.risk.OrderIntent
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SafetyGateTest {
    private fun context(intent: OrderIntent) = SafetyContext(
        intent = intent,
        mode = com.scalper.bot.data.TradingModeStore.LIVE,
        config = RiskConfig(),
        openPositions = 0,
        openNotionalUsd = 0.0,
        symbolNotionalUsd = 0.0,
        dataAgeMs = 0L,
        backendUsable = true,
        directReady = false,
        unresolvedOrders = 0,
        unprotectedPositions = 0,
        reconcileAgeMs = null,
        hasLivePositions = false,
        consecutiveOrderFailures = 0
    )

    @Test fun rejectsNonFiniteTakeProfitButDoesNotRequireStopLoss() {
        val nanTp = OrderIntent("GBPUSDUSDT", "bitget", "LONG", 1.0, 5, Double.NaN, 0.2)
        val infiniteSl = OrderIntent("GBPUSDUSDT", "bitget", "LONG", 1.0, 5, 0.5, Double.POSITIVE_INFINITY)
        val first = SafetyGate.evaluate(context(nanTp), apply = false)
        val second = SafetyGate.evaluate(context(infiniteSl), apply = false)
        assertFalse(first.allowed)
        assertTrue(second.allowed)
        assertTrue(first.reasons.any { it.contains("Order parameters") })
        assertTrue(second.reasons.isEmpty())
    }

    @Test fun doesNotApplyRewardToRiskOrStopDistanceGate() {
        val intent = OrderIntent("GBPUSDUSDT", "bitget", "LONG", 1.0, 5, 0.1, 0.2)
        val result = SafetyGate.evaluate(context(intent), apply = false)
        assertTrue(result.allowed)
    }
}
