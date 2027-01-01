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
import androidx.compose.material3.TextButton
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
                TextButton(onClick = { scope.launch { DemoAssessmentStore.refreshNow() } }) { Text("Refresh") }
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
                        Row(Modifier.padding(9.dp), verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text("${position.symbol} ${position.side}", color = TextPrimary, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                Text("Entry ${position.entryPrice} · Qty ${position.quantity} · Notional ${"%.2f".format(position.notionalUsd)} USDT", color = TextSecondary, fontSize = 10.sp)
                                Text("TP ${position.takeProfitPrice ?: "not set"}", color = TextSecondary, fontSize = 10.sp)
                            }
                            CloseTradeButton(busy = position.positionId in closing, label = "Close",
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