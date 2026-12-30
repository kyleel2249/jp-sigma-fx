package com.scalper.bot.ui.screens

import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.agents.AgentActivityBus
import com.scalper.bot.agents.FloorEventKind
import com.scalper.bot.data.TradingModeStore
import com.scalper.bot.trading.AutoTradeController
import com.scalper.bot.trading.DepartmentStore
import com.scalper.bot.trading.OrderLedger
import com.scalper.bot.ui.theme.*
import kotlinx.coroutines.delay

private data class Bot(val name: String, val id: String, val gold: Boolean, val scalper: Boolean)

private val BOTS = listOf(
    Bot("GBP Day Trader", "gbp_day", gold = false, scalper = false),
    Bot("Momentum Scalper", "scalp_momentum", gold = false, scalper = true),
    Bot("Gold Day Trader", "gold_day", gold = true, scalper = false),
    Bot("Gold Scalper", "gold_scalper", gold = true, scalper = true)
)
private val STAGES = listOf("Scan", "Setup", "Order", "Position")
private const val FRESH_MS = 90_000L

private fun isMarket(symbol: String, gold: Boolean): Boolean {
    val s = symbol.uppercase()
    return if (gold) s.contains("XAU") || s.contains("GOLD") else s.contains("GBP")
}

/** The four trading bots, each on its own Scan, Setup, Order, Position track. Only real activity advances a bot. */
@Composable
internal fun BotActivityRoster() {
    val events = AgentActivityBus.events
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) { while (true) { delay(1_000L); now = System.currentTimeMillis() } }
    val live = OrderLedger.all().filter { it.mode == TradingModeStore.LIVE && it.active }
    val scanning = AutoTradeController.isScanning
    val cfg = DepartmentStore.config
    val motion = rememberInfiniteTransition(label = "bots")
    // Scalpers sweep faster than day traders, matching how often each one looks at the market.
    val fast by motion.animateFloat(0f, 1f, infiniteRepeatable(tween(1100, easing = LinearEasing)), label = "scalp")
    val slow by motion.animateFloat(0f, 1f, infiniteRepeatable(tween(2600, easing = LinearEasing)), label = "day")

    Surface(color = CardDark, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Text("Trading bots", color = TextPrimary, fontSize = 14.sp, fontWeight = FontWeight.Bold)
            BOTS.forEach { bot ->
                val enabled = scanning && if (bot.scalper) cfg.scalpingEnabled else cfg.dayEnabled
                // An event naming this bot wins; otherwise a market-wide event that names no bot.
                val latest = events.lastOrNull { e ->
                    now - e.atMs < FRESH_MS && isMarket(e.symbol, bot.gold) &&
                        (e.text.contains("[${bot.id}]") || BOTS.none { e.text.contains("[${it.id}]") })
                }
                val order = live.lastOrNull { isMarket(it.symbol, bot.gold) && it.botName.contains("Scalp", true) == bot.scalper }
                val stage = when {
                    latest?.kind == FloorEventKind.POSITION_CLOSED -> 0
                    order != null -> if (order.state.name == "CONFIRMED") 3 else 2
                    latest != null && latest.text.contains("SIGNAL") -> 1
                    else -> 0
                }
                val working = enabled || order != null
                val status = when {
                    order != null -> "${order.side} ${if (stage == 3) "open" else "order sent"}"
                    !enabled -> "Paused"
                    stage == 1 -> "Setup found"
                    else -> "Scanning"
                }
                val tint = if (!working) TextSecondary else if (order?.side?.toString()?.uppercase() == "SHORT") BearRed else BullCyan
                Column(Modifier.semantics(mergeDescendants = true) { contentDescription = "${bot.name}: $status" }) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(bot.name, color = TextPrimary, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                        Text(status, color = tint, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                    }
                    Canvas(Modifier.fillMaxWidth().height(28.dp)) {
                        val step = size.width / STAGES.size
                        val y = size.height / 2f
                        val x = List(STAGES.size) { step * (it + 0.5f) }
                        drawLine(SurfacePill, Offset(x.first(), y), Offset(x.last(), y), 2.dp.toPx())
                        drawLine(tint, Offset(x.first(), y), Offset(x[stage], y), 2.dp.toPx())
                        x.forEachIndexed { i, px ->
                            drawCircle(if (working && i <= stage) tint else SurfacePill, 4.dp.toPx(), Offset(px, y))
                        }
                        if (!working) return@Canvas
                        val t = if (bot.scalper) fast else slow
                        if (stage == 3) {
                            // Position open: a ring pulses on the last stop.
                            drawCircle(tint.copy(alpha = 1f - t), (4f + 9f * t).dp.toPx(), Offset(x[3], y))
                        } else {
                            // A comet runs to the next stop.
                            repeat(4) { k ->
                                val p = (t - k * 0.06f).coerceAtLeast(0f)
                                drawCircle(tint.copy(alpha = 1f - k * 0.24f), (3.5f - k * 0.5f).dp.toPx(), Offset(x[stage] + step * p, y))
                            }
                        }
                    }
                    Row(Modifier.fillMaxWidth()) {
                        STAGES.forEachIndexed { i, label ->
                            Text(label, color = if (working && i == stage) TextPrimary else TextSecondary,
                                fontSize = 9.sp, textAlign = TextAlign.Center, modifier = Modifier.weight(1f))
                        }
                    }
                    latest?.let { Text(it.text, color = TextSecondary, fontSize = 10.sp, maxLines = 2) }
                }
            }
        }
    }
}
