package com.scalper.bot.trading

import com.scalper.bot.data.ForexMarketUniverse

/**
 * Shared final-entry policy for autonomous orders initiated on the Android device.
 * This guard is required because Device execution signs orders locally and bypasses
 * the Cloudflare Pages order endpoint.
 */
object ForexAutoTradePolicy {
    fun refusal(symbol: String, strategyId: String?, session: String?, nowMs: Long? = null): String? {
        // A null strategy id is a user-initiated/manual order, not an autonomous entry.
        if (strategyId == null) return null
        if (ForexStrategyAssignments.isDedicatedPair(symbol) && strategyId != ForexStrategyAssignments.STRATEGY_ID) {
            return "GBPUSD/GBPUSDT automated entries are restricted to the GBPUSD Multi-Timeframe Breakout and Retest strategy."
        }
        if (!ForexMarketUniverse.isForexCurrencyPair(symbol)) {
            return "Automated trading is restricted to Forex pairs; $symbol is not an eligible Forex instrument."
        }
        if (session?.uppercase() !in setOf("ASIA", "LONDON", "NEW_YORK")) {
            return "Automated Forex entries wait while the FX market is closed."
        }
        if (nowMs != null) FxMarketHours.refusal(nowMs)?.let { return it }
        return null
    }

    /**
     * The gate for every bot or agent entry, Demo and Live alike: a forex pair, in any session, while the
     * FX market is trading. Open positions are managed regardless.
     */
    fun entryRefusal(symbol: String, nowMs: Long = System.currentTimeMillis()): String? =
        refusal(symbol, if (ForexStrategyAssignments.isDedicatedPair(symbol)) ForexStrategyAssignments.STRATEGY_ID else "AGENT", SessionSchedule.status(nowMs).open.firstOrNull()?.name, nowMs)

    /** True when the clock (not the pair) allows a bot or agent entry. */
    fun windowOpen(nowMs: Long): Boolean = SessionSchedule.status(nowMs).canTrade && FxMarketHours.refusal(nowMs) == null

    /** The next minute at which bots and agents may enter, or [nowMs] when they may now. Null if none within a week. */
    fun nextWindow(nowMs: Long): Long? {
        if (windowOpen(nowMs)) return nowMs
        var t = (nowMs / 60_000L + 1) * 60_000L
        val end = nowMs + 7 * 24 * 60 * 60_000L
        while (t <= end) {
            if (windowOpen(t)) return t
            t += 60_000L
        }
        return null
    }
}
