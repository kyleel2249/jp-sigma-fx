package com.scalper.bot.trading

/** The two trading departments and the pairs each one is allowed to trade (Bitget USDT-margined perpetuals). */
enum class TradingDept(
    val label: String,
    val interval: String,
    val candles: Int,
    val scanEveryMs: Long,
    val maxHoldMs: Long,
    val focus: String,
    val pairs: List<String>
) {
    SCALPING(
        "Scalping", "1m", 300, 5_000L, 20 * 60_000L,
        "Liquidity sweeps, bid/ask aggression, absorption, CVD, order-book imbalance, rapid execution",
        listOf("BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT", "DOGEUSDT")
    ),
    DAY(
        "Day Trading", "15m", 600, 60_000L, 24 * 60 * 60_000L,
        "Higher-timeframe liquidity, session ranges, BOS/CHoCH, FVG, volume profile, VWAP",
        listOf("BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT", "BNBUSDT", "LINKUSDT", "SUIUSDT", "XAUTUSDT", "SOPHUSDT")
    );

    companion object {
        val allPairs: List<String> get() = values().flatMap { it.pairs }.distinct()
    }
}

/** Which markets the auto-trader looks at. */
enum class PairUniverse { DEPARTMENTS, FULL_SCANNER }

data class DepartmentConfig(
    val universe: PairUniverse = PairUniverse.DEPARTMENTS,
    val scalpingEnabled: Boolean = true,
    val dayEnabled: Boolean = true,
    val maxScalping: Int = 5,
    val maxDay: Int = 9,
    /** Open-position ceiling for the full-universe scanner and manual Demo orders. */
    val maxScanner: Int = 5,
    /** Department strategies have no backtest or forward record yet, so they place Live orders only when this is on. */
    val liveDepartmentStrategies: Boolean = false,
    /** The dedicated Day Trading squad is independently eligible for Live execution. */
    val liveDaySquadEnabled: Boolean = true
) {
    fun sanitized(): DepartmentConfig = copy(
        maxScalping = maxScalping.coerceIn(1, TradingDept.SCALPING.pairs.size),
        maxDay = maxDay.coerceIn(1, TradingDept.DAY.pairs.size),
        maxScanner = maxScanner.coerceIn(1, 20)
    )

    fun enabled(d: TradingDept): Boolean = if (d == TradingDept.SCALPING) scalpingEnabled else dayEnabled
    fun maxFor(d: TradingDept): Int = if (d == TradingDept.SCALPING) maxScalping else maxDay

    /** Pairs of the enabled departments. */
    fun activePairs(): Set<String> = TradingDept.values().filter { enabled(it) }.flatMap { it.pairs }.toSet()

    fun encode(): String = listOf(universe.name, scalpingEnabled, dayEnabled, maxScalping, maxDay, maxScanner, liveDepartmentStrategies, liveDaySquadEnabled).joinToString(",")

    companion object {
        fun decode(text: String?): DepartmentConfig {
            if (text.isNullOrBlank()) return DepartmentConfig()
            return try {
                val f = text.split(',')
                DepartmentConfig(
                    PairUniverse.valueOf(f[0]), f[1].toBooleanStrict(), f[2].toBooleanStrict(),
                    f[3].toInt(), f[4].toInt(), f[5].toInt(), f[6].toBooleanStrict(),
                    f.getOrNull(7)?.toBooleanStrictOrNull() ?: true
                ).sanitized()
            } catch (_: RuntimeException) {
                DepartmentConfig()
            }
        }
    }
}
