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
        // The final device-side boundary: GBP/USD accepts only the GBPUSD Multi-Timeframe Strategy.
        GbpUsdStrategyLock.refusal(symbol, strategyId)?.let { return it }
        return instrumentAndSessionRefusal(symbol, session, nowMs)
    }

    /** Instrument, session and market-hours checks shared by every automated entry, whatever strategy sends it. */
    private fun instrumentAndSessionRefusal(symbol: String, session: String?, nowMs: Long?): String? {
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
     * FX market is trading. Open positions are managed regardless. It does not name a strategy, so the GBP/USD
     * strategy lock is applied where the strategy id is known ([refusal], [ExecutionRepository]).
     */
    fun entryRefusal(symbol: String, nowMs: Long = System.currentTimeMillis()): String? =
        instrumentAndSessionRefusal(symbol, SessionSchedule.status(nowMs).open.firstOrNull()?.name, nowMs)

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
