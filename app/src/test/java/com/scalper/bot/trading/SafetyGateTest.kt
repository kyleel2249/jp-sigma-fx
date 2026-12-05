package com.scalper.bot.trading

import com.scalper.bot.risk.OrderIntent
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SafetyGateTest {
    private fun context(intent: OrderIntent) = SafetyContext(
        intent = intent,
        mode = "demo",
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

    @Test fun rejectsNonFiniteTakeProfitAndStopLoss() {
        val nanTp = OrderIntent("BTCUSDT", "bitget", "LONG", 1.0, 5, Double.NaN, 0.2)
        val infiniteSl = OrderIntent("BTCUSDT", "bitget", "LONG", 1.0, 5, 0.5, Double.POSITIVE_INFINITY)
        val first = SafetyGate.evaluate(context(nanTp), apply = false)
        val second = SafetyGate.evaluate(context(infiniteSl), apply = false)
        assertFalse(first.allowed)
        assertFalse(second.allowed)
        assertTrue(first.reasons.any { it.contains("Order parameters") })
        assertTrue(second.reasons.any { it.contains("Order parameters") })
    }

    @Test fun rejectsRewardToRiskBelowOne() {
        val intent = OrderIntent("BTCUSDT", "bitget", "LONG", 1.0, 5, 0.1, 0.2)
        val result = SafetyGate.evaluate(context(intent), apply = false)
        assertFalse(result.allowed)
        assertTrue(result.reasons.any { it.contains("Order parameters") })
    }
}
