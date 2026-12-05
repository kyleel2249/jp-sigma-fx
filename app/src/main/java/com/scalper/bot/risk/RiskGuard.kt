package com.scalper.bot.risk

import java.time.DayOfWeek
import java.time.LocalDate

/** Hard limits applied before any order intent leaves the device. The backend re-validates independently. */
data class RiskLimits(
    val minCapitalUsd: Double = 1.0,
    val maxCapitalUsd: Double = 1000.0,
    val maxLeverage: Int = 50,
    val maxSlPercent: Double = 2.5,
    val minRewardToRisk: Double = 1.0,
    val maxDailyLossUsd: Double = Double.POSITIVE_INFINITY, // profit-first policy: no daily drawdown stop by default
    val blockWeekends: Boolean = false
)

data class OrderIntent(
    val symbol: String,
    val broker: String,
    val side: String,          // "LONG" | "SHORT"
    val capitalUsd: Double,
    val leverage: Int,
    val tpPercent: Double,
    val slPercent: Double,
    /** A closed 15m candle beyond this price invalidates the setup and ends the trade. */
    val invalidationPrice: Double? = null
)

data class RiskVerdict(val allowed: Boolean, val reasons: List<String>)

class RiskGuard(
    private val limits: RiskLimits = RiskLimits(),
    private val today: () -> LocalDate = { LocalDate.now() },
    /** When true the portfolio limits are switched off. Wired only to the Demo guard; the Live guard never sets it. */
    private val bypass: () -> Boolean = { false }
) {
    @Volatile var killSwitch: Boolean = false
    private var realizedTodayUsd: Double = 0.0
    private var realizedDay: LocalDate = today()

    @Synchronized
    fun recordRealized(pnlUsd: Double) {
        if (!pnlUsd.isFinite()) return
        rollDay()
        realizedTodayUsd += pnlUsd
    }

    /**
     * Replaces today's realised figure with an exact one from the Live ledger, so the figure is never the sum of two
     * sources and an imported trade cannot be counted twice.
     */
    @Synchronized
    fun syncRealizedToday(pnlUsd: Double) {
        if (!pnlUsd.isFinite()) return
        rollDay()
        realizedTodayUsd = pnlUsd
    }

    @Synchronized
    fun realizedToday(): Double {
        rollDay()
        return realizedTodayUsd
    }

    @Synchronized
    fun evaluate(intent: OrderIntent): RiskVerdict {
        rollDay()
        val reasons = mutableListOf<String>()
        if (killSwitch) reasons += "Kill switch is engaged."
        if (bypass()) {
            // Only refuse orders that are not computable; every limit below is deactivated.
            if (intent.side != "LONG" && intent.side != "SHORT") reasons += "Side must be LONG or SHORT."
            if (intent.symbol.isBlank()) reasons += "Symbol is required."
            if (!intent.capitalUsd.isFinite() || intent.capitalUsd <= 0.0) reasons += "Capital must be a finite value above 0."
            if (intent.leverage < 1) reasons += "Leverage must be at least 1x."
            if (!intent.slPercent.isFinite() || intent.slPercent <= 0.0) reasons += "Stop-loss must be a finite value above 0%."
            if (!intent.tpPercent.isFinite() || intent.tpPercent <= 0.0) reasons += "Take-profit must be a finite value above 0%."
            return RiskVerdict(reasons.isEmpty(), reasons)
        }
        if (limits.blockWeekends && today().dayOfWeek.let { it == DayOfWeek.SATURDAY || it == DayOfWeek.SUNDAY }) {
            reasons += "Weekend guard: auto-execution is paused on Saturday/Sunday."
        }
        if (intent.side != "LONG" && intent.side != "SHORT") reasons += "Side must be LONG or SHORT."
        if (intent.symbol.isBlank()) reasons += "Symbol is required."
        if (!intent.capitalUsd.isFinite() || intent.capitalUsd < limits.minCapitalUsd) {
            reasons += "Capital must be at least $${limits.minCapitalUsd}."
        }
        if (intent.capitalUsd > limits.maxCapitalUsd) reasons += "Capital exceeds the $${limits.maxCapitalUsd} per-trade cap."
        if (intent.leverage < 1 || intent.leverage > limits.maxLeverage) {
            reasons += "Leverage must be between 1x and ${limits.maxLeverage}x."
        }
        if (!intent.slPercent.isFinite() || intent.slPercent <= 0.0 || intent.slPercent > limits.maxSlPercent) {
            reasons += "Stop-loss must be above 0% and at most ${limits.maxSlPercent}%."
        }
        if (!intent.tpPercent.isFinite() || intent.tpPercent <= 0.0) reasons += "Take-profit must be a finite value above 0%."
        if (intent.slPercent.isFinite() && intent.slPercent > 0.0 && intent.tpPercent.isFinite() && intent.tpPercent > 0.0 && intent.tpPercent / intent.slPercent < limits.minRewardToRisk) {
            reasons += "Reward-to-risk must be at least ${limits.minRewardToRisk}."
        }
        if (limits.maxDailyLossUsd.isFinite() && realizedTodayUsd <= -limits.maxDailyLossUsd) {
            reasons += "Daily loss limit of $${limits.maxDailyLossUsd} reached."
        }
        return RiskVerdict(reasons.isEmpty(), reasons)
    }

    private fun rollDay() {
        val d = today()
        if (d != realizedDay) {
            realizedDay = d
            realizedTodayUsd = 0.0
        }
    }
}
