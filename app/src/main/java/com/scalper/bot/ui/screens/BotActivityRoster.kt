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
import kotlin.math.sin
import kotlin.math.cos
import kotlin.math.abs
import kotlin.math.PI
import com.scalper.bot.trading.AgentSwitch
import com.scalper.bot.trading.AgentControls
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.Alignment
import androidx.compose.foundation.background

private data class Bot(val name: String, val id: String, val gold: Boolean, val scalper: Boolean)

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
    val isGold = s.contains("XAU") || s.contains("GOLD")
    // Non-gold bots trade whichever forex pairs are selected, not only GBP.
    return isGold == gold
}

/** One tile per bot in the permission roster: hexagons for day traders, triangles for scalpers.
 *  The lit outline is the real stage: Scan, Setup, Order, Position. */
@Composable
internal fun BotActivityRoster() {
    val bots = AgentControls.roster().map { (id, name) ->
        Bot(name, id, gold = id.startsWith("gold"), scalper = id.contains("scalp"))
    }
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
            bots.chunked(2).forEach { pair ->
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    pair.forEach { bot ->
                        val tileWeight = Modifier.weight(1f)
                val enabled = scanning && if (bot.scalper) cfg.scalpingEnabled else cfg.dayEnabled
                // An event naming this bot wins; otherwise a market-wide event that names no bot.
                val latest = events.lastOrNull { e ->
                    now - e.atMs < FRESH_MS && isMarket(e.symbol, bot.gold) &&
                        (e.text.contains("[${bot.id}]") || bots.none { e.text.contains("[${it.id}]") })
                }
                val order = live.lastOrNull { isMarket(it.symbol, bot.gold) && it.botName.contains("Scalp", true) == bot.scalper }
                val stage = botStage(
                    latest?.kind == FloorEventKind.POSITION_CLOSED,
                    order?.state?.name,
                    latest?.text?.contains("SIGNAL") == true
                )
                // Glides between stops instead of jumping.
                val progress = key(bot.id) { animateFloatAsState(stage.toFloat(), tween(if (animate) 700 else 0), label = bot.id) }
                val working = (enabled && AgentControls.state(bot.id).switch != AgentSwitch.OFF) || order != null
                val status = when {
                    AgentControls.state(bot.id).switch == AgentSwitch.OFF && order == null -> "Off"
                    order != null -> "${order.side} ${if (stage == 3) "open" else "order sent"}"
                    !enabled -> "Paused"
                    stage == 1 -> "Setup found"
                    else -> "Scanning"
                }
                val tint = if (!working) TextSecondary else if (order?.side?.toString()?.uppercase() == "SHORT") BearRed else BullCyan
                        Column(
                            tileWeight.background(SurfacePill.copy(alpha = 0.35f), RoundedCornerShape(10.dp)).padding(8.dp)
                                .semantics(mergeDescendants = true) { contentDescription = "${bot.name}: $status, stage ${STAGES[stage]}" },
                            horizontalAlignment = Alignment.CenterHorizontally
                        ) {
                            Text(bot.name, color = TextPrimary, fontSize = 11.sp, fontWeight = FontWeight.Bold, maxLines = 1)
                            Canvas(Modifier.fillMaxWidth().height(84.dp)) {
                                val t = if (!animate || !working) 0f else if (bot.scalper) fast.value else slow.value
                                val sides = if (bot.scalper) 3 else 6
                                val c = Offset(size.width / 2f, size.height / 2f + if (bot.scalper) 6.dp.toPx() else 0f)
                                val r = 34.dp.toPx()
                                val corners = List(sides + 1) { k ->
                                    val a = (-90f + k * 360f / sides) * PI.toFloat() / 180f
                                    Offset(c.x + r * cos(a), c.y + r * sin(a))
                                }
                                fun along(f: Float): Offset {
                                    val x = (f.coerceIn(0f, 1f) * sides)
                                    val k = x.toInt().coerceAtMost(sides - 1)
                                    return corners[k] + (corners[k + 1] - corners[k]) * (x - k)
                                }
                                fun trace(to: Float, color: Color, width: Float) {
                                    var previous = corners[0]
                                    for (step in 1..36) {
                                        val next = along(to * step / 36f)
                                        drawLine(color, previous, next, width, StrokeCap.Round)
                                        previous = next
                                    }
                                }
                                trace(1f, SurfacePill, 3.dp.toPx())
                                if (!working) return@Canvas
                                trace((progress.value + 1f) / STAGES.size, tint, 4.dp.toPx())
                                if (animate) drawCircle(TextPrimary, 3.dp.toPx(), along(t))
                                val u = 1.dp.toPx()
                                when (stage) {
                                    // Scan: equaliser bars reading the market.
                                    0 -> for (k in -2..2) {
                                        val tall = (6f + 9f * abs(sin((t * 2f + k * 0.21f) * PI.toFloat()))) * u
                                        drawLine(tint, c + Offset(k * 6f * u, -tall / 2f), c + Offset(k * 6f * u, tall / 2f), 3f * u, StrokeCap.Round)
                                    }
                                    // Setup: crosshair tightening on the zone.
                                    1 -> {
                                        val gap = (14f - 9f * abs(sin(t * PI.toFloat()))) * u
                                        for (d in listOf(Offset(1f, 0f), Offset(-1f, 0f), Offset(0f, 1f), Offset(0f, -1f))) {
                                            drawLine(tint, c + d * gap, c + d * (gap + 6f * u), 2f * u, StrokeCap.Round)
                                        }
                                        drawCircle(tint, 2.5f * u, c)
                                    }
                                    // Order sent: chevrons travel in the order's direction.
                                    2 -> for (k in 0..2) {
                                        val p = (t + k / 3f) % 1f
                                        val up = if (order?.side?.toString()?.uppercase() == "SHORT") -1f else 1f
                                        val y = c.y + up * (14f - 28f * p) * u
                                        val color = tint.copy(alpha = 1f - abs(p - 0.5f) * 1.6f)
                                        drawLine(color, Offset(c.x - 8f * u, y + up * 5f * u), Offset(c.x, y), 2.5f * u, StrokeCap.Round)
                                        drawLine(color, Offset(c.x, y), Offset(c.x + 8f * u, y + up * 5f * u), 2.5f * u, StrokeCap.Round)
                                    }
                                    // Position open: a live waveform (motion only, not price data).
                                    else -> {
                                        var previous = c + Offset(-18f * u, 0f)
                                        for (k in 1..24) {
                                            val x = -18f + 36f * k / 24f
                                            val y = 8f * sin((k / 8f + t * 2f) * PI.toFloat()) * sin(k / 24f * PI.toFloat())
                                            val next = c + Offset(x * u, y * u)
                                            drawLine(tint, previous, next, 2f * u, StrokeCap.Round)
                                            previous = next
                                        }
                                    }
                                }
                            }
                            Text(STAGES[stage], color = if (working) TextPrimary else TextSecondary, fontSize = 10.sp, fontWeight = FontWeight.SemiBold)
                            Text(latest?.let { "$status, ${((now - it.atMs) / 1000L).coerceAtLeast(0L)}s ago" } ?: status, color = tint, fontSize = 10.sp, maxLines = 1)
                            latest?.let { Text(it.text, color = TextSecondary, fontSize = 9.sp, maxLines = 2) }
                        }
                    }
                }
            }
        }
    }
}
