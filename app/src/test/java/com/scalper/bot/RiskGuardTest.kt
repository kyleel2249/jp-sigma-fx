package com.scalper.bot

import com.scalper.bot.risk.OrderIntent
import com.scalper.bot.risk.RiskGuard
import com.scalper.bot.risk.RiskLimits
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

class RiskGuardTest {
    private val weekday = LocalDate.of(2026, 12, 2) // Wednesday
    private val saturday = LocalDate.of(2026, 12, 5)

    private fun intent(capital: Double = 10.0, lev: Int = 10, tp: Double = 0.45, sl: Double = 0.2, side: String = "LONG") =
        OrderIntent("BTCUSDT", "Bybit", side, capital, lev, tp, sl)

    @Test fun allowsValidIntentOnWeekday() {
        assertTrue(RiskGuard(today = { weekday }).evaluate(intent()).allowed)
    }

    @Test fun blocksWeekend() {
        val v = RiskGuard(today = { saturday }).evaluate(intent())
        assertFalse(v.allowed)
        assertTrue(v.reasons.any { it.contains("Weekend") })
    }

    @Test fun blocksBelowMinimumCapital() {
        assertFalse(RiskGuard(today = { weekday }).evaluate(intent(capital = 0.5)).allowed)
    }

    @Test fun blocksExcessiveLeverageAndCapital() {
        val v = RiskGuard(RiskLimits(maxCapitalUsd = 100.0, maxLeverage = 20), today = { weekday }).evaluate(intent(capital = 500.0, lev = 50))
        assertFalse(v.allowed)
        assertEquals(2, v.reasons.size)
    }

    @Test fun blocksPoorRewardToRiskAndWideStop() {
        assertFalse(RiskGuard(today = { weekday }).evaluate(intent(tp = 0.1, sl = 0.2)).allowed)
        assertFalse(RiskGuard(today = { weekday }).evaluate(intent(tp = 5.0, sl = 3.0)).allowed)
    }

    @Test fun killSwitchBlocks() {
        val g = RiskGuard(today = { weekday })
        g.killSwitch = true
        assertFalse(g.evaluate(intent()).allowed)
    }

    @Test fun dailyLossLimitBlocksThenResetsNextDay() {
        var day = weekday
        val g = RiskGuard(RiskLimits(maxDailyLossUsd = 10.0), today = { day })
        g.recordRealized(-10.0)
        assertFalse(g.evaluate(intent()).allowed)
        day = weekday.plusDays(1)
        assertTrue(g.evaluate(intent()).allowed)
        assertEquals(0.0, g.realizedToday(), 0.0)
    }

    @Test fun defaultProfitFirstPolicyDoesNotApplyDailyDrawdownStop() {
        val g = RiskGuard(today = { weekday })
        g.recordRealized(-1_000_000.0)
        assertTrue(g.evaluate(intent()).allowed)
        assertEquals(-1_000_000.0, g.realizedToday(), 0.0)
    }

    @Test fun blocksNonFiniteTakeProfitAndStopLoss() {
        val g = RiskGuard(today = { weekday })
        assertFalse(g.evaluate(intent(tp = Double.NaN)).allowed)
        assertFalse(g.evaluate(intent(tp = Double.POSITIVE_INFINITY)).allowed)
        assertFalse(g.evaluate(intent(sl = Double.NaN)).allowed)
        assertFalse(g.evaluate(intent(sl = Double.NEGATIVE_INFINITY)).allowed)
    }

    @Test fun ignoresNonFiniteRealizedPnl() {
        val g = RiskGuard(today = { weekday })
        g.recordRealized(Double.NaN)
        g.recordRealized(Double.POSITIVE_INFINITY)
        assertEquals(0.0, g.realizedToday(), 0.0)
    }

    @Test fun rejectsInvalidSide() {
        assertFalse(RiskGuard(today = { weekday }).evaluate(intent(side = "FLAT")).allowed)
    }
}
