package com.scalper.bot.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.data.DemoAssessmentStore
import com.scalper.bot.data.DemoPositionSummary
import com.scalper.bot.trading.AutoTradeController
import com.scalper.bot.ui.theme.CardDark
import com.scalper.bot.ui.theme.TextPrimary
import com.scalper.bot.ui.theme.TextSecondary
import kotlinx.coroutines.launch

/** Demo-only assessment content. It never changes Live orders, positions or engine state. */
@Composable
fun DemoAssessmentPanel() {
    val snapshot by DemoAssessmentStore.snapshot.collectAsState()
    val scope = rememberCoroutineScope()
    val closing by DemoAssessmentStore.closing.collectAsState()
    val closeProblem by DemoAssessmentStore.closeProblem.collectAsState()
    Surface(color = CardDark, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Text("DEMO ACCOUNT · SIMULATED", color = Color(0xFFF0B90B), fontSize = 11.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                ColorTextButton(Tone.INFO, onClick = { scope.launch { DemoAssessmentStore.refreshNow() } }) { Text("Refresh") }
            }
            Text(
                when {
                    AutoTradeController.isRunning -> "Live auto is on: its orders are also mirrored here."
                    AutoTradeController.isDemoRunning -> "Demo auto is on: simulated orders only."
                    else -> "Demo auto is off. Use the Auto switch on this page to start it."
                }, color = TextSecondary, fontSize = 11.sp
            )
            if (!snapshot.available) {
                Text(snapshot.problem, color = TextSecondary, fontSize = 12.sp)
            } else {
                DemoWalletSection(snapshot)
                Text("${snapshot.openPositions} open positions · ${snapshot.closedTrades} closed trades · ${snapshot.recentOrders} orders · ${snapshot.recentFills} simulated fills", color = TextSecondary, fontSize = 11.sp)
                closeProblem?.let { Text(it, color = Color(0xFFF6465D), fontSize = 11.sp) }
                if (snapshot.positions.isEmpty()) Text("No open Demo positions.", color = TextSecondary, fontSize = 12.sp)
                else CloseAllButton(count = snapshot.positions.size, busy = closing.isNotEmpty()) { DemoAssessmentStore.closeAll() }
                snapshot.positions.forEach { position ->
                    Surface(color = Color(0xFF202329), shape = RoundedCornerShape(8.dp), modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(9.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text("${position.symbol} ${position.side} · DEMO", color = TextPrimary, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                            PositionFigures(demoFigures(position))
                            Text("Simulated. Demo positions have no stop and are never liquidated; the liquidation price is indicative.",
                                color = TextSecondary, fontSize = 9.sp)
                            CloseTradeButton(busy = position.positionId in closing, label = "Close", modifier = Modifier.fillMaxWidth(),
                                what = "${position.symbol} ${position.side} Demo") { DemoAssessmentStore.close(position.positionId) }
                        }
                    }
                }
                if (snapshot.trades.isNotEmpty()) {
                    Spacer(Modifier.height(2.dp))
                    Text("RECENT DEMO TRADES", color = TextSecondary, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                    snapshot.trades.take(5).forEach { trade ->
                        Text("${trade.symbol} ${trade.side} · ${trade.entryPrice} → ${trade.exitPrice} · net ${"%.4f".format(trade.realisedPnlUsdt)} USDT", color = if (trade.realisedPnlUsdt >= 0) Color(0xFF00C087) else Color(0xFFF6465D), fontSize = 11.sp)
                    }
                }
                DemoHistoryControls(snapshot)
            }
        }
    }
}

private fun demoFigures(p: DemoPositionSummary): List<Figure> {
    val direction = if (p.side == "SHORT") -1.0 else 1.0
    // Net if the take-profit fills, using the same open fee and closing-cost rate as the current valuation.
    val mark = p.markPrice
    val closingRate = if (mark != null && mark > 0.0 && p.closeFeeUsd != null && p.slippageUsd != null)
        (p.closeFeeUsd + p.slippageUsd) / (mark * p.quantity) else null
    val netAtTp = p.takeProfitPrice?.let { tp -> closingRate?.let { (tp - p.entryPrice) * p.quantity * direction - (p.openFeeUsd ?: 0.0) - tp * p.quantity * it } }
    val costs = if (p.grossUsd != null && p.netUsd != null) p.grossUsd - p.netUsd else null
    return listOf(
        Figure("Net profit", figureSigned(p.netUsd), FigureColors.signedValue(p.netUsd)),
        Figure("Return on margin", figureRoe(p.netUsd, p.marginUsd), FigureColors.signedValue(p.netUsd)),
        Figure("Open P&L (before costs)", figureSigned(p.grossUsd), FigureColors.signedValue(p.grossUsd)),
        Figure("All deductions", figureUsd(costs), FigureColors.cost),
        Figure("Entry fee paid", figureUsd(p.openFeeUsd), FigureColors.cost),
        Figure("Est. closing fee", figureUsd(p.closeFeeUsd), FigureColors.cost),
        Figure("Est. slippage", figureUsd(p.slippageUsd), FigureColors.cost),
        Figure("Margin", figureUsd(p.marginUsd), FigureColors.margin),
        Figure("Entry price", figurePrice(p.entryPrice), FigureColors.entry),
        Figure("Current price", figurePrice(p.markPrice), FigureColors.price),
        Figure("Quantity", figureQty(p.quantity), FigureColors.size),
        Figure("Notional at entry", figureUsd(p.notionalUsd), FigureColors.size),
        Figure("Leverage", figureLeverage(p.leverage), FigureColors.size),
        Figure("Break-even price", figurePrice(p.breakEvenPrice), FigureColors.warn),
        Figure("Take-profit (TP)", p.takeProfitPrice?.let { figurePrice(it) } ?: "not set", FigureColors.profit),
        Figure("Net if TP fills", figureSigned(netAtTp), FigureColors.signedValue(netAtTp)),
        Figure("Stop (SL)", "not set", FigureColors.loss),
        Figure("Est. liquidation price", p.liquidationPrice?.let { figurePrice(it) } ?: "none at this leverage", FigureColors.warn)
    )
}
