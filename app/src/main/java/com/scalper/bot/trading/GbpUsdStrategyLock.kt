package com.scalper.bot.trading

/**
 * GBP/USD runs one strategy only: the GBPUSD Multi-Timeframe Strategy ([ForexStrategyAssignments.STRATEGY_ID], the
 * H4 bias/zones -> H1 close break -> M5 retest/rejection model in [ForexMultiTimeframeBreakRetest]).
 *
 * Every other strategy and every other instrument is disabled for this dedicated system: the 15m strategy cycle, the Day
 * and Scalping departments, the FX break-and-retest agents, the CFD retest engine and the Forex scalp runner cannot open
 * exposure. Retired strategy implementations may remain in source for migration compatibility but are not executable.
 *
 * GBPUSD spot may be used only as contextual price data. GBPUSDT is a legacy alias for the GBPUSDUSDT perpetual;
 * it is never a second trading instrument. All execution and backtest paths require the canonical perpetual.
 * The server applies the same instrument and strategy boundary in backend/functions/_lib/forex-policy.js.
 */
object GbpUsdStrategyLock {
    const val STRATEGY_ID = ForexStrategyAssignments.STRATEGY_ID
    const val STRATEGY_NAME = "GBPUSD Multi-Timeframe Strategy"
    /** The exact Bitget perpetual for GBP/USD; "GBPUSDT" is canonicalised to this before any exchange call. */
    const val PERPETUAL = "GBPUSDUSDT"

    private val MARKET_NAMES = setOf("GBPUSD", "GBPUSDT", "GBPUSDUSDT")

    /** True for GBPUSD, GBPUSDT, GBPUSDUSDT and Bitget CFD forms such as "GBPUSD.s" or "gbpusd.pro". */
    fun isGbpUsd(symbol: String?): Boolean =
        symbol != null && symbol.trim().uppercase().substringBefore('.') in MARKET_NAMES

    /** True when [strategyId] may open a position on [symbol]. Non-GBP/USD symbols and manual orders are never limited here. */
    fun allows(symbol: String?, strategyId: String?): Boolean =
        !isGbpUsd(symbol) || strategyId == null || strategyId == STRATEGY_ID

    /**
     * True when a scanner/strategy that is NOT the GBPUSD Multi-Timeframe Strategy must stay away from [symbol].
     * Use at the top of every other strategy's per-symbol loop so it neither evaluates nor spends a request on GBP/USD.
     */
    fun disabledFor(symbol: String?): Boolean = isGbpUsd(symbol)

    fun refusal(symbol: String?, strategyId: String?): String? =
        if (allows(symbol, strategyId)) null
        else "${symbol?.take(24)} trades only the $STRATEGY_NAME; strategy ${strategyId?.take(40)} is disabled for GBPUSD and GBPUSDT."

    /** Same rule for an automated order that carries an agent but no strategy id (an agent order must name the one strategy). */
    fun automatedRefusal(symbol: String?, strategyId: String?, automated: Boolean): String? =
        if (!isGbpUsd(symbol) || !automated) null
        else if (strategyId == STRATEGY_ID) null
        else "${symbol?.take(24)} trades only the $STRATEGY_NAME; automated orders without that strategy are disabled for GBPUSD and GBPUSDT."

    /** The contract to use for exchange calls: the legacy "GBPUSDT" alias is the GBPUSDUSDT perpetual; everything else is unchanged. */
    fun canonicalSymbol(symbol: String): String =
        if (symbol.trim().uppercase() == "GBPUSDT") PERPETUAL else symbol
}
