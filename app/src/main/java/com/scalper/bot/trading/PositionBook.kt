package com.scalper.bot.trading

import com.scalper.bot.engine.ActiveScalpPosition

/** One open Demo position together with the exit rules it was opened with. */
data class ManagedPosition(
    val position: ActiveScalpPosition,
    val tpPercent: Double,
    val slPercent: Double,
    val strategyId: String?,
    val leverage: Int,
    val trailing: TrailingStopState? = null,
    /** Null for scanner and manual positions. */
    val dept: TradingDept? = null,
    val openedAtMs: Long = 0L,
    /** Profit already booked by a partial exit, and whether it happened. */
    val bankedUsd: Double = 0.0,
    val partialTaken: Boolean = false,
    val initialCapitalUsd: Double = position.allocatedCapitalUsd,
    /** Take-profit levels already booked, and the level whose breach ends the trade. */
    val tpLevel: Int = 0,
    val invalidationPrice: Double? = null,
    /** The net-profit stop in force (null until the price has moved far enough), and the user's own choice for it. */
    val profitStopPrice: Double? = null,
    val wantedStopPrice: Double? = null
) {
    val notionalUsd: Double get() = position.allocatedCapitalUsd * leverage

    fun expired(nowMs: Long): Boolean = dept != null && openedAtMs > 0L && nowMs - openedAtMs >= dept.maxHoldMs
}

/** Rules for holding several positions at once. Pure Kotlin. */
object PositionRules {
    /** Null when the position may be opened, otherwise why not. One position per symbol per department. */
    fun refusal(open: List<ManagedPosition>, symbol: String, dept: TradingDept?, cfg: DepartmentConfig): String? {
        if (open.any { it.dept == dept && it.position.symbol == symbol }) return "$symbol already has an open ${dept?.label ?: "scanner"} position"
        // Day-style tests have their own limit and must not use up the scanner slots.
        val count = open.count { it.dept == dept && !DayStyle.owns(it.strategyId) }
        val max = if (dept == null) cfg.maxScanner else cfg.maxFor(dept)
        if (count >= max) return "${dept?.label ?: "Scanner"} position limit reached ($count/$max)"
        return null
    }

    /** Demo money check and portfolio exposure ceilings. [limits] is null while the risk gateway is switched off. */
    fun exposureRefusal(
        open: List<ManagedPosition>, symbol: String, capitalUsd: Double, leverage: Int, balanceUsd: Double, limits: RiskConfig?
    ): String? {
        val used = open.sumOf { it.position.allocatedCapitalUsd }
        if (used + capitalUsd > balanceUsd + 1e-9) return "Demo equity is fully allocated (${"%.2f".format(used)} of ${"%.2f".format(balanceUsd)} USDT in use)"
        if (limits == null) return null
        val notional = capitalUsd * leverage
        if (open.sumOf { it.notionalUsd } + notional > limits.maxTotalExposureUsd) return "total exposure would exceed ${limits.maxTotalExposureUsd} USDT"
        if (open.filter { it.position.symbol == symbol }.sumOf { it.notionalUsd } + notional > limits.maxSymbolExposureUsd) {
            return "$symbol exposure would exceed ${limits.maxSymbolExposureUsd} USDT"
        }
        return null
    }
}
