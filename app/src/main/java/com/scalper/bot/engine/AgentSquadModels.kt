package com.scalper.bot.engine

enum class MarketRegime {
    TRENDING_EXPANSION,
    RANGE_COMPRESSION,
    HIGH_VOLATILITY_CHOP,
    LOW_LIQUIDITY_QUIET
}

data class EconomicEventContext(
    val minutesToNextHighImpactEvent: Int,
    val eventTitle: String,
    val blackoutWindowMinutes: Int = 15
) {
    val isHighRiskWindow: Boolean
        get() = minutesToNextHighImpactEvent in 0..blackoutWindowMinutes
}

data class PositionRiskContext(
    val currentOpenPositions: Int,
    val maxOpenPositions: Int = 3,
    val dailyRealizedPnlPct: Float,
    val maxDailyLossLimitPct: Float = -2.0f,
    val proposedRiskPerTradePct: Float = 0.5f,
    val maxRiskPerTradePct: Float = 1.0f
) {
    val isWithinRiskLimits: Boolean
        get() = currentOpenPositions < maxOpenPositions &&
            dailyRealizedPnlPct > maxDailyLossLimitPct &&
            proposedRiskPerTradePct <= maxRiskPerTradePct
}

data class SessionOpeningRange(
    val sessionName: String,
    val rangeHigh: Float,
    val rangeLow: Float,
    val isBreakoutConfirmed: Boolean
)

enum class AlphaAgentPersona(
    val agentName: String,
    val specialization: String,
    val preferredTimeframe: String,
    val defaultTpPipsOrPct: String,
    val defaultSlPipsOrPct: String,
    val accentHex: Long
) {
    ATLAS(
        agentName = "Atlas",
        specialization = "Multi-timeframe structure alignment across 1m, 5m & 15m swings",
        preferredTimeframe = "5m",
        defaultTpPipsOrPct = "24",
        defaultSlPipsOrPct = "11",
        accentHex = 0xFF60A5FA
    ),
    LYRA(
        agentName = "Lyra",
        specialization = "Session opening range (ORB) breakout & reclaim scalps",
        preferredTimeframe = "1m",
        defaultTpPipsOrPct = "20",
        defaultSlPipsOrPct = "10",
        accentHex = 0xFF34D399
    ),
    KESTREL(
        agentName = "Kestrel",
        specialization = "Directional EMA trend continuation anchored to intraday VWAP",
        preferredTimeframe = "1m",
        defaultTpPipsOrPct = "0.35%",
        defaultSlPipsOrPct = "0.15%",
        accentHex = 0xFFFBBF24
    ),
    MORPHEUS(
        agentName = "Morpheus",
        specialization = "Counter-trend reversal triggers at RSI/StochRSI extremes & exhaustion",
        preferredTimeframe = "3m",
        defaultTpPipsOrPct = "18",
        defaultSlPipsOrPct = "9",
        accentHex = 0xFFC084FC
    ),
    ORACLE(
        agentName = "Oracle",
        specialization = "Economic event calendar risk filter & news-volatility guard",
        preferredTimeframe = "1m",
        defaultTpPipsOrPct = "15",
        defaultSlPipsOrPct = "8",
        accentHex = 0xFFF43F5E
    ),
    TITAN(
        agentName = "Titan",
        specialization = "Position risk sizing, max open slots & daily drawdown circuit-breaker",
        preferredTimeframe = "1m",
        defaultTpPipsOrPct = "0.30%",
        defaultSlPipsOrPct = "0.12%",
        accentHex = 0xFFFB923C
    ),
    SOLSTICE(
        agentName = "Solstice",
        specialization = "Market regime suitability (trend vs range vs high-vol chop detection)",
        preferredTimeframe = "5m",
        defaultTpPipsOrPct = "0.28%",
        defaultSlPipsOrPct = "0.14%",
        accentHex = 0xFF2DD4BF
    ),
    MERIDIAN(
        agentName = "Meridian",
        specialization = "Cross-market confirmation across correlated pairs, indices & metals",
        preferredTimeframe = "1m",
        defaultTpPipsOrPct = "22",
        defaultSlPipsOrPct = "10",
        accentHex = 0xFF818CF8
    )
}

data class AlphaAgentDecision(
    val agent: AlphaAgentPersona,
    val signal: TradeSignalType,
    val confidence: Int,
    val regime: MarketRegime,
    val reason: String,
    val executionApproved: Boolean
)
