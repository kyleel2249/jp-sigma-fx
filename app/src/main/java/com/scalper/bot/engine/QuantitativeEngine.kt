package com.scalper.bot.engine

import kotlin.math.max
import kotlin.math.min

object QuantitativeEngine {

    data class EngineOutput(
        val analyzedCandles: List<CandleAnalysis>,
        val fvgAndObZones: List<ChartZone>,
        val structureLines: List<StructureLine>,
        val supportLevels: List<Float>,
        val resistanceLevels: List<Float>,
        val rolling24hHigh: Float,
        val rolling24hLow: Float
    )

    fun processMarketData(
        rawCandles: List<CandleAnalysis>,
        activeEngines: Set<EngineSuite>,
        enabledModules: Set<StrategyModule>,
        intel: LiquidityIntelSnapshot
    ): EngineOutput {
        if (rawCandles.size < 5) {
            return EngineOutput(rawCandles, emptyList(), emptyList(), emptyList(), emptyList(), 0f, 0f)
        }

        val zones = mutableListOf<ChartZone>()
        val structureLines = mutableListOf<StructureLine>()
        val enriched = rawCandles.toMutableList()

        val rollingHigh = rawCandles.maxOf { it.high }
        val rollingLow = rawCandles.minOf { it.low }

        if (StrategyModule.ROLLING_24H_HL in enabledModules) {
            structureLines.add(StructureLine(0, rawCandles.lastIndex, rollingHigh, "24H HIGH", false))
            structureLines.add(StructureLine(0, rawCandles.lastIndex, rollingLow, "24H LOW", true))
        }
        if (StrategyModule.SESSION_HL_FORECAST in enabledModules) {
            val latestAtr = rawCandles.last().atr
            structureLines.add(StructureLine(rawCandles.lastIndex - 4, rawCandles.lastIndex, rawCandles.last().close + latestAtr * 2.2f, "SESS EST H", false))
            structureLines.add(StructureLine(rawCandles.lastIndex - 4, rawCandles.lastIndex, rawCandles.last().close - latestAtr * 2.2f, "SESS EST L", true))
        }

        for (i in 2 until rawCandles.size) {
            val c0 = rawCandles[i - 2]
            val c2 = rawCandles[i]

            if (StrategyModule.FVG in enabledModules && c0.high < c2.low) {
                zones.add(
                    ChartZone(
                        startIndex = i - 1,
                        endIndex = min(rawCandles.lastIndex, i + 5),
                        topPrice = c2.low,
                        bottomPrice = c0.high,
                        label = "FVG+",
                        isBullish = true,
                        isFvg = true
                    )
                )
                if (StrategyModule.ORDER_BLOCK in enabledModules && c0.close < c0.open) {
                    zones.add(
                        ChartZone(
                            startIndex = i - 2,
                            endIndex = min(rawCandles.lastIndex, i + 6),
                            topPrice = c0.open,
                            bottomPrice = c0.low,
                            label = "OB+",
                            isBullish = true,
                            isFvg = false
                        )
                    )
                }
            }

            if (StrategyModule.FVG in enabledModules && c0.low > c2.high) {
                zones.add(
                    ChartZone(
                        startIndex = i - 1,
                        endIndex = min(rawCandles.lastIndex, i + 5),
                        topPrice = c0.low,
                        bottomPrice = c2.high,
                        label = "FVG-",
                        isBullish = false,
                        isFvg = true
                    )
                )
                if (StrategyModule.ORDER_BLOCK in enabledModules && c0.close > c0.open) {
                    zones.add(
                        ChartZone(
                            startIndex = i - 2,
                            endIndex = min(rawCandles.lastIndex, i + 6),
                            topPrice = c0.high,
                            bottomPrice = c0.open,
                            label = "OB-",
                            isBullish = false,
                            isFvg = false
                        )
                    )
                }
            }

            if (c2.low < c0.low && c2.close > c0.low && StrategyModule.LIQUIDITY_SWEEP in enabledModules) {
                structureLines.add(StructureLine(i - 2, i, c0.low, "LIQ SWEEP", true))
            }
            if (c2.high > c0.high && c2.close > c0.high) {
                val tag = if (c2.ema20 > c2.ema50) "BOS" else "CHoCH/MSS"
                if (StrategyModule.BOS in enabledModules || StrategyModule.CHOCH in enabledModules || StrategyModule.MSS in enabledModules) {
                    structureLines.add(StructureLine(i - 2, i, c0.high, tag, true))
                }
            }

            var bullScore = 0
            var bearScore = 0

            if (c2.close > c2.ema20 && c2.ema20 > c2.ema50) bullScore += 20 else bearScore += 20
            if (c2.close > c2.vwap) bullScore += 15 else bearScore += 15

            if (c2.rsi < 35f || c2.stochRsiK < 25f) bullScore += 20
            if (c2.rsi > 65f || c2.stochRsiK > 75f) bearScore += 20
            if (c2.macdHist > 0f) bullScore += 15 else bearScore += 15

            if (c2.rvol > 1.3f && c2.close > c2.open) bullScore += 15
            if (c2.rvol > 1.3f && c2.close < c2.open) bearScore += 15
            if (intel.orderBookImbalancePct > 10f) bullScore += 15
            if (intel.orderBookImbalancePct < -10f) bearScore += 15

            val signal = when {
                EngineSuite.GAINZ_ALPHA in activeEngines && bullScore >= 80 -> TradeSignalType.ALPHA_BUY
                EngineSuite.GAINZ_ALPHA in activeEngines && bearScore >= 80 -> TradeSignalType.ALPHA_SELL
                EngineSuite.GAINZ_V2 in activeEngines && bullScore >= 65 -> TradeSignalType.BUY
                EngineSuite.GAINZ_V2 in activeEngines && bearScore >= 65 -> TradeSignalType.SELL
                EngineSuite.LIQUIDITY_FVG in activeEngines && c2.low < c0.low && c2.close > c0.low -> TradeSignalType.LIQ_SWEEP_LONG
                else -> TradeSignalType.NONE
            }

            enriched[i] = c2.copy(
                signal = signal,
                confidenceScore = max(bullScore, bearScore).coerceAtMost(99)
            )
        }

        val supports = if (StrategyModule.SUPPORT_RESISTANCE in enabledModules) listOf(rollingLow + (rollingHigh - rollingLow) * 0.18f) else emptyList()
        val resistances = if (StrategyModule.SUPPORT_RESISTANCE in enabledModules) listOf(rollingHigh - (rollingHigh - rollingLow) * 0.18f) else emptyList()

        return EngineOutput(
            analyzedCandles = enriched,
            fvgAndObZones = zones,
            structureLines = structureLines,
            supportLevels = supports,
            resistanceLevels = resistances,
            rolling24hHigh = rollingHigh,
            rolling24hLow = rollingLow
        )
    }
}
