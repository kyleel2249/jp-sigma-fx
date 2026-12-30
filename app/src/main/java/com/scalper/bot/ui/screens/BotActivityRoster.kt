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
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import android.provider.Settings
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

/** Track position from real activity only: 0 Scan, 1 Setup, 2 Order, 3 Position. A close resets the track. */
internal fun botStage(closed: Boolean, orderState: String?, signal: Boolean): Int = when {
    closed -> 0
    orderState != null -> if (orderState == "CONFIRMED") 3 else 2
    signal -> 1
    else -> 0
}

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
    val context = LocalContext.current
    val animate = remember { Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) > 0f }
    val motion = rememberInfiniteTransition(label = "bots")
    // Scalpers sweep faster than day traders, matching how often each one looks at the market.
    val fast = motion.animateFloat(0f, 1f, infiniteRepeatable(tween(1100, easing = LinearEasing)), label = "scalp")
    val slow = motion.animateFloat(0f, 1f, infiniteRepeatable(tween(2600, easing = LinearEasing)), label = "day")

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
                val stage = botStage(
                    latest?.kind == FloorEventKind.POSITION_CLOSED,
                    order?.state?.name,
                    latest?.text?.contains("SIGNAL") == true
                )
                // Glides between stops instead of jumping.
                val progress = key(bot.id) { animateFloatAsState(stage.toFloat(), tween(if (animate) 700 else 0), label = bot.id) }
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
                        Text(latest?.let { "$status  ${((now - it.atMs) / 1000L).coerceAtLeast(0L)}s ago" } ?: status, color = tint, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                    }
                    Canvas(Modifier.fillMaxWidth().height(28.dp)) {
                        val step = size.width / STAGES.size
                        val y = size.height / 2f
                        val x = List(STAGES.size) { step * (it + 0.5f) }
                        val at = progress.value
                        val head = Offset(x.first() + step * at, y)
                        drawLine(SurfacePill, Offset(x.first(), y), Offset(x.last(), y), 3.dp.toPx())
                        drawLine(tint.copy(alpha = 0.55f), Offset(x.first(), y), head, 3.dp.toPx())
                        x.forEachIndexed { i, px ->
                            drawCircle(if (working && i <= at + 0.05f) tint else SurfacePill, 4.dp.toPx(), Offset(px, y))
                        }
                        if (!working) return@Canvas
                        if (!animate) {
                            drawCircle(tint, 7.dp.toPx(), Offset(x[stage], y), style = Stroke(1.5.dp.toPx()))
                            return@Canvas
                        }
                        val t = if (bot.scalper) fast.value else slow.value
                        // Energy flowing along the completed part of the track.
                        if (at > 0f) drawLine(
                            TextPrimary.copy(alpha = 0.7f), Offset(x.first(), y), head, 1.dp.toPx(),
                            pathEffect = PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 10.dp.toPx()), -t * 28.dp.toPx())
                        )
                        val here = Offset(x[stage], y)
                        val r = 9.dp.toPx()
                        val corner = Offset(here.x - r, here.y - r)
                        val box = Size(r * 2f, r * 2f)
                        when (stage) {
                            // Scan: radar sweep.
                            0 -> {
                                drawArc(tint.copy(alpha = 0.3f), t * 360f - 100f, 100f, true, corner, box)
                                drawArc(tint, t * 360f - 30f, 30f, false, corner, box, style = Stroke(2.dp.toPx()))
                            }
                            // Setup: rotating lock-on brackets.
                            1 -> for (k in 0..3) drawArc(tint, t * 180f + k * 90f, 45f, false, corner, box, style = Stroke(2.dp.toPx()))
                            // Order sent: rings closing in while awaiting confirmation.
                            2 -> for (k in 0..1) {
                                val p = (t + k * 0.5f) % 1f
                                drawCircle(tint.copy(alpha = p), (13f - 8f * p).dp.toPx(), here, style = Stroke(1.5.dp.toPx()))
                            }
                            // Position open: double heartbeat.
                            else -> for (k in 0..1) {
                                val p = (t + k * 0.3f) % 1f
                                drawCircle(tint.copy(alpha = 1f - p), (4f + 9f * p).dp.toPx(), here, style = Stroke(2.dp.toPx()))
                            }
                        }
                        // A comet runs toward the next stop.
                        if (stage < STAGES.lastIndex) repeat(6) { k ->
                            val p = (t - k * 0.045f).coerceAtLeast(0f)
                            drawCircle(tint.copy(alpha = (1f - k * 0.16f) * (1f - p * 0.5f)), (3.5f - k * 0.4f).dp.toPx(), Offset(here.x + step * p, y))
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
