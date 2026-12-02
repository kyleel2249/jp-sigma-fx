package com.scalper.bot.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.trading.AdvancedIntelligenceEngines
import java.util.Locale

@Composable
fun AdvancedIntelligenceScreen() {
    val s = AdvancedIntelligenceEngines.snapshot
    LazyColumn(Modifier.fillMaxSize().background(Color(0xFF080B10)).padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item { Text("INSTITUTIONAL INTELLIGENCE", color = Color.White, fontSize = 18.sp); Text(s.symbol + " • " + s.exchange, color = Color.LightGray) }
        item { IntelligencePanel("LIQUIDITY INTELLIGENCE", listOf("Nearest pool: " + (s.liquidity?.nearestPool ?: "Waiting for data"), "Buy-side: " + (s.liquidity?.buySideLiquidity?.toString() ?: "—"), "Sell-side: " + (s.liquidity?.sellSideLiquidity?.toString() ?: "—"), "Sweep: " + (s.liquidity?.sweepDetected?.toString() ?: "—"))) }
        item { IntelligencePanel("ADAPTIVE MARKET REGIME", listOf("Regime: " + (s.regime?.regime ?: "Waiting for candles"), "Volatility: " + (s.regime?.volatilityPct?.let { String.format(Locale.US, "%.3f%%", it) } ?: "—"), "Trend efficiency: " + (s.regime?.trendEfficiency?.toString() ?: "—"))) }
        item { IntelligencePanel("CORRELATION & LEAD-LAG", if (s.correlations.isEmpty()) listOf("Timestamp-aligned peer data unavailable.") else s.correlations.map { it.symbol + " • r=" + String.format(Locale.US, "%+.3f", it.correlation) + " • lag=" + it.leadLagBars + " bars • n=" + it.samples }) }
        item { IntelligencePanel("SMART EXECUTION OPTIMIZER", listOf("Method: " + (s.execution?.method ?: "Waiting for order book"), "Imbalance: " + (s.execution?.bookImbalancePct?.toString() ?: "—"), "Spread: " + (s.execution?.spreadBps?.toString() ?: "—") + " bps", "Depth: " + (s.execution?.depthUsd?.toString() ?: "—") + " USDT", "Quality: " + (s.execution?.quality?.toString() ?: "—") + "/100")) }
        item { IntelligencePanel("PORTFOLIO-WIDE RISK", listOf("Open positions: " + (s.portfolio?.activePositions?.toString() ?: "—"), "Gross notional: " + (s.portfolio?.grossNotionalUsd?.toString() ?: "—") + " USDT", "Largest symbol share: " + (s.portfolio?.largestSymbolSharePct?.toString() ?: "—") + "%") + (s.portfolio?.warnings ?: emptyList())) }
        item { IntelligencePanel("STRATEGY LEARNING & VALIDATION", listOf("Walk-forward signal samples: " + (s.validation?.samples?.toString() ?: "0"), "Status: " + (s.validation?.status ?: "Waiting for validated history"), "Out-of-sample win rate: " + (s.validation?.winRatePct?.toString() ?: "—"), "Expectancy: " + (s.validation?.expectancyPct?.toString() ?: "—"), "Max drawdown: " + (s.validation?.maxDrawdownPct?.toString() ?: "—"), "Historical candle-signal proxy, not realized trade PnL. No automatic tuning without sufficient out-of-sample evidence.")) }
        if (s.dataWarnings.isNotEmpty()) item { IntelligencePanel("DATA QUALITY", s.dataWarnings) }
    }
}

@Composable
private fun IntelligencePanel(title: String, lines: List<String>) {
    Column(Modifier.fillMaxWidth().background(Color(0xFF151B24)).padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(title, color = Color(0xFF63D7E6), fontSize = 12.sp)
        lines.forEach { Text(it, color = Color.White, fontSize = 12.sp) }
    }
}
