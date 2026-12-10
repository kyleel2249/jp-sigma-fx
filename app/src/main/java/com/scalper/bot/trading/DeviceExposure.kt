package com.scalper.bot.trading

/** Portfolio check for automated orders sent from the phone, made against the positions the exchange reports. */
object DeviceExposure {
    /** Why the order must not be sent, or null. [positions] is null when the account could not be read. */
    fun refusal(positions: List<ExchangePosition>?, symbol: String, notionalUsd: Double, config: RiskConfig, gold: Boolean): String? {
        if (positions == null) return "Open positions could not be read from Bitget, so the order was not sent."
        val open = positions.filter { it.size > 0.0 }
        val onSymbol = open.filter { it.symbol == symbol }
        if (gold && onSymbol.isNotEmpty()) return "$symbol already has an open position; the retest strategy allows one position per contract."
        if (open.size >= config.maxOpenPositions) return "${open.size} positions are open on the account, limit ${config.maxOpenPositions}."
        if (open.sumOf { it.notionalUsd } + notionalUsd > config.maxTotalExposureUsd) return "Account exposure would exceed ${config.maxTotalExposureUsd} USDT."
        if (onSymbol.sumOf { it.notionalUsd } + notionalUsd > config.maxSymbolExposureUsd) return "Exposure on $symbol would exceed ${config.maxSymbolExposureUsd} USDT."
        return null
    }
}
