package com.scalper.bot.ui.screens

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.accounting.LedgerTrade
import com.scalper.bot.ui.theme.*
import java.util.Locale

private fun money(d: Double) = String.format(Locale.US, "%+.4f USD", d)

/** Order button: gradient fill, travelling arrow, and a spring squeeze while pressed. */
@Composable
internal fun TradeActionButton(label: String, up: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val scale by animateFloatAsState(if (pressed) 0.94f else 1f, spring(dampingRatio = 0.45f), label = "press")
    val drift by rememberInfiniteTransition(label = "arrow").animateFloat(
        0f, 1f, infiniteRepeatable(tween(900), RepeatMode.Reverse), label = "drift")
    val base = if (up) BullCyan else BearRed
    val ink = if (up) BgBlack else Color.White
    Button(
        onClick = onClick, enabled = enabled, interactionSource = source,
        colors = ButtonDefaults.buttonColors(containerColor = Color.Transparent, disabledContainerColor = SurfacePill),
        contentPadding = PaddingValues(0.dp), shape = RoundedCornerShape(14.dp),
        modifier = Modifier.fillMaxWidth().height(46.dp).graphicsLayer { scaleX = scale; scaleY = scale }
    ) {
        Row(
            Modifier.fillMaxSize().background(if (enabled) Brush.horizontalGradient(listOf(base, base.copy(alpha = 0.7f))) else Brush.horizontalGradient(listOf(SurfacePill, SurfacePill))),
            horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically
        ) {
            Text(if (up) "▲" else "▼", color = ink, fontSize = 11.sp,
                modifier = Modifier.graphicsLayer { translationY = (if (up) -1f else 1f) * drift * 3.dp.toPx() })
            Spacer(Modifier.width(8.dp))
            Text(label, color = ink, fontWeight = FontWeight.Bold, fontSize = 13.sp)
        }
    }
}

/** Net profit at a glance: open positions after estimated fees, and realised results after all costs. */
@Composable
internal fun NetProfitBanner(openNet: Double?, today: Double, allTime: Double, wins: Int, total: Int) {
    val headline = (openNet ?: 0.0) + today
    val shown by animateFloatAsState(headline.toFloat(), tween(700), label = "net")
    val tint by animateColorAsState(if (headline >= 0.0) BullCyan else BearRed, tween(500), label = "tint")
    val rate by animateFloatAsState(if (total > 0) wins.toFloat() / total else 0f, tween(900), label = "rate")
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp))
            .background(Brush.verticalGradient(listOf(tint.copy(alpha = 0.24f), CardDark)))
            .padding(14.dp)
            .semantics(mergeDescendants = true) { contentDescription = "Net profit ${money(headline)}" }
    ) {
        Text("Net profit, open plus today", color = TextSecondary, fontSize = 11.sp)
        Text(money(shown.toDouble()), color = tint, fontSize = 26.sp, fontWeight = FontWeight.Bold)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text("Open ${openNet?.let { money(it) } ?: "waiting for data"}", color = TextPrimary, fontSize = 10.sp)
            Text("Today ${money(today)}", color = TextPrimary, fontSize = 10.sp)
            Text("All ${money(allTime)}", color = TextPrimary, fontSize = 10.sp)
        }
        Spacer(Modifier.height(8.dp))
        Canvas(Modifier.fillMaxWidth().height(5.dp)) {
            val y = size.height / 2f
            drawLine(if (total > 0) BearRed else SurfacePill, Offset(0f, y), Offset(size.width, y), size.height, StrokeCap.Round)
            if (rate > 0f) drawLine(BullCyan, Offset(0f, y), Offset(size.width * rate, y), size.height, StrokeCap.Round)
        }
        Text(if (total > 0) "$wins of $total closed trades profitable after costs" else "No closed trades yet", color = TextSecondary, fontSize = 9.sp)
    }
}

/** Where the price sits between stop, entry and take-profit; the live marker glides and pulses. */
@Composable
internal fun TpslGauge(entry: Double, mark: Double?, tp: Double?, stop: Double?, long: Boolean) {
    val levels = listOfNotNull(entry, mark, tp, stop)
    val min = levels.min()
    val span = (levels.max() - min).takeIf { it > 0.0 } ?: (entry * 0.001)
    // Loss is always on the left and profit on the right, for longs and shorts alike.
    fun at(p: Double): Float = ((p - min) / span).toFloat().let { if (long) it else 1f - it }
    val marker by animateFloatAsState(at(mark ?: entry), tween(600), label = "mark")
    val pulse by rememberInfiniteTransition(label = "pulse").animateFloat(0f, 1f, infiniteRepeatable(tween(1200)), label = "p")
    val winning = mark != null && (if (long) mark >= entry else mark <= entry)
    Column {
        Canvas(Modifier.fillMaxWidth().height(22.dp).padding(horizontal = 10.dp)) {
            val y = size.height / 2f
            fun x(f: Float) = size.width * f
            drawLine(SurfacePill, Offset(0f, y), Offset(size.width, y), 5.dp.toPx(), StrokeCap.Round)
            if (stop != null) drawLine(BearRed.copy(alpha = 0.6f), Offset(x(at(stop)), y), Offset(x(at(entry)), y), 5.dp.toPx())
            if (tp != null) drawLine(BullCyan.copy(alpha = 0.6f), Offset(x(at(entry)), y), Offset(x(at(tp)), y), 5.dp.toPx())
            fun tick(p: Double, color: Color) = drawLine(color, Offset(x(at(p)), y - 8.dp.toPx()), Offset(x(at(p)), y + 8.dp.toPx()), 2.dp.toPx())
            tick(entry, TextSecondary)
            stop?.let { tick(it, BearRed) }
            tp?.let { tick(it, BullCyan) }
            if (mark != null) {
                val c = Offset(x(marker), y)
                val color = if (winning) BullCyan else BearRed
                drawCircle(color.copy(alpha = 1f - pulse), (5f + 7f * pulse).dp.toPx(), c)
                drawCircle(Color.White, 4.dp.toPx(), c)
            }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(if (stop != null) "Stop" else "No stop", color = BearRed, fontSize = 9.sp)
            Text("Entry tick, white dot is price", color = TextSecondary, fontSize = 9.sp)
            Text(if (tp != null) "Take-profit" else "No take-profit", color = BullCyan, fontSize = 9.sp)
        }
    }
}

/** All / Wins / Losses filter for the results list. */
@Composable
internal fun ResultFilter(selected: String, trades: List<LedgerTrade>, onSelect: (String) -> Unit) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        listOf("All" to trades.size, "Wins" to trades.count { it.net >= 0 }, "Losses" to trades.count { it.net < 0 }).forEach { (name, count) ->
            val on = name == selected
            val fill by animateColorAsState(if (on) (if (name == "Losses") BearRed else BullCyan) else SurfacePill, label = name)
            Text("$name ($count)", color = if (on) BgBlack else TextPrimary, fontSize = 11.sp, fontWeight = FontWeight.Bold,
                modifier = Modifier.clip(RoundedCornerShape(20.dp)).background(fill).clickable { onSelect(name) }.padding(horizontal = 14.dp, vertical = 8.dp))
        }
    }
}
