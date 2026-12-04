package com.scalper.bot.ui.screens

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.desk.AgentStatus
import com.scalper.bot.desk.DeskRuntime
import com.scalper.bot.desk.RankedAgent
import com.scalper.bot.desk.StyleParams
import com.scalper.bot.ui.theme.BearRed
import com.scalper.bot.ui.theme.BullCyan
import com.scalper.bot.ui.theme.CardDark
import com.scalper.bot.ui.theme.TextPrimary
import com.scalper.bot.ui.theme.TextSecondary
import java.util.Locale

private fun ruleText(p: StyleParams?): String =
    if (p == null) "no tuned rules yet" else String.format(
        Locale.US, "fast %d | slow %d | threshold %.2f | stop %.2f%% | target %.2f%% | max %d bars", p.fast, p.slow, p.thr, p.slPct, p.tpPct, p.maxBars
    )

@Composable
private fun Curve(points: List<Double>, modifier: Modifier = Modifier) {
    val up = (points.lastOrNull() ?: 0.0) >= 0.0
    val color = if (up) BullCyan else BearRed
    Canvas(modifier.fillMaxWidth().height(44.dp)) {
        if (points.size < 2) return@Canvas
        val lo = minOf(points.min(), 0.0)
        val hi = maxOf(points.max(), 0.0)
        val span = (hi - lo).takeIf { it > 1e-9 } ?: 1.0
        fun y(v: Double) = (size.height * (1.0 - (v - lo) / span)).toFloat()
        drawLine(Color.Gray.copy(alpha = 0.35f), Offset(0f, y(0.0)), Offset(size.width, y(0.0)), 1f)
        val path = Path()
        points.forEachIndexed { i, v ->
            val x = size.width * i / (points.size - 1)
            if (i == 0) path.moveTo(x, y(v)) else path.lineTo(x, y(v))
        }
        drawPath(path, color, style = Stroke(width = 3f))
    }
}

@Composable
private fun RegimeStrip(stamps: List<com.scalper.bot.desk.RegimeStamp>) {
    Canvas(Modifier.fillMaxWidth().height(10.dp)) {
        if (stamps.isEmpty()) return@Canvas
        val w = size.width / stamps.size
        stamps.forEachIndexed { i, s -> drawRect(regimeColor(s.regime), Offset(i * w, 0f), Size(w + 0.5f, size.height)) }
    }
}

@Composable
private fun Card(content: @Composable () -> Unit) {
    Surface(color = CardDark, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) { content() }
    }
}

@Composable
private fun AgentCard(r: RankedAgent) {
    val v = DeskRuntime.view
    var open by remember { mutableStateOf(false) }
    val a = r.agent
    Card {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(r.rank?.let { "#$it" } ?: "-", color = TextSecondary, fontSize = 11.sp, fontWeight = FontWeight.Bold)
            Text(
                a.style.label + (a.partner?.let { " + ${it.label}" } ?: ""),
                color = TextPrimary, fontSize = 13.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f)
            )
            DeskChip(a.status.name, statusColor(a.status))
        }
        Curve(v.curves[a.id].orEmpty())
        Text(perfText(r.performance), color = TextSecondary, fontSize = 10.sp)
        val w = v.allocations[a.id] ?: 0.0
        Text(
            String.format(Locale.US, "Live size weight %.0f%% (only ACTIVE agents carry weight)", w * 100.0),
            color = if (w > 0.0) BullCyan else TextSecondary, fontSize = 10.sp
        )
        DeskChip(if (open) "Hide rules" else "Show rules and notes", TextPrimary) { open = !open }
        if (open) {
            Text(a.style.description, color = TextSecondary, fontSize = 10.sp)
            Text("Rules: ${ruleText(a.params)}", color = TextPrimary, fontSize = 10.sp)
            a.partner?.let { Text("Confirmed by ${it.label}: ${ruleText(a.partnerParams)}", color = TextPrimary, fontSize = 10.sp) }
            a.regimeParams.forEach { (reg, p) -> Text("${reg.name.lowercase()} markets: ${ruleText(p)}", color = regimeColor(reg), fontSize = 10.sp) }
            Text("Variants tried so far: ${a.trials} (raises the promotion bar)", color = TextSecondary, fontSize = 10.sp)
            val inv = v.investigations[a.id]
            if (a.status == AgentStatus.SUSPENDED && inv != null) {
                Text("Why suspended: ${inv.hypothesis}. Next: ${inv.recommendation}", color = BearRed, fontSize = 10.sp)
            } else {
                Text(a.note, color = TextSecondary, fontSize = 10.sp)
            }
        }
    }
}

/** Full trading-desk tab: regimes over time, every agent's verified equity curve and rules, the trade journal, and replay. */
@Composable
fun DeskScreen() {
    val v = DeskRuntime.view
    LazyColumn(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item {
            Card {
                Text("TRADING DESK", color = Amber, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                Text(v.status + if (v.updatedMs > 0L) " | updated ${clock(v.updatedMs)} UTC" else "", color = TextSecondary, fontSize = 10.sp)
                Text(v.lastAdvice, color = TextPrimary, fontSize = 10.sp)
                Text(v.cloud, color = TextSecondary, fontSize = 10.sp)
                Text(
                    "Live trades ask the desk for a size adjustment (x0.60 to x1.15, never above your configured capital). The desk cannot block an order; the risk gate still decides.",
                    color = TextSecondary, fontSize = 9.sp
                )
                DeskChip("Re-run research", BullCyan) { DeskRuntime.requestResearch() }
            }
        }
        if (v.quality.isNotEmpty()) item {
            Card {
                Text("DATA QUALITY: SYMBOLS SKIPPED THIS PASS", color = Amber, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                v.quality.forEach { (s, why) -> Text("$s: $why", color = TextSecondary, fontSize = 10.sp) }
            }
        }
        item {
            Card {
                Text("MARKET REGIME OVER TIME (latest on the right)", color = TextSecondary, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                if (v.regimeTimeline.isEmpty()) Text("Waiting for the first readings.", color = TextSecondary, fontSize = 10.sp)
                v.regimeTimeline.entries.take(12).forEach { (symbol, stamps) ->
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(symbol, color = TextPrimary, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                        Text(stamps.lastOrNull()?.regime?.name?.replace('_', ' ') ?: "", color = stamps.lastOrNull()?.let { regimeColor(it.regime) } ?: TextSecondary, fontSize = 10.sp)
                    }
                    RegimeStrip(stamps)
                }
                Text("Trending, ranging, volatile, low liquidity", color = TextSecondary, fontSize = 9.sp)
            }
        }
        item {
            Card {
                Text("DEPARTMENTS", color = TextSecondary, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                v.departments.forEach { d ->
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(d.department.label, color = TextPrimary, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                        Text(
                            if (d.verifiedTrades == 0) "no verified trades" else String.format(Locale.US, "%d tr | net %+.2f%%", d.verifiedTrades, d.netPct),
                            color = if (d.netPct >= 0.0) BullCyan else BearRed, fontSize = 10.sp
                        )
                    }
                }
                if (v.fills.isNotEmpty()) {
                    val f = v.fills.values
                    Text(
                        String.format(Locale.US, "Paper fills use the live book: avg slippage %.3f%%, funding %.3f%% per 8h (%d symbols).", f.map { it.slipPct }.average(), f.map { it.fundingPctPer8h }.average(), f.size),
                        color = TextSecondary, fontSize = 9.sp
                    )
                }
            }
        }
        items(v.board, key = { it.agent.id }) { AgentCard(it) }
        item {
            Card {
                Text("PAPER TRADE JOURNAL (newest first)", color = TextSecondary, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                if (v.journal.isEmpty()) Text("No closed paper trades yet.", color = TextSecondary, fontSize = 10.sp)
                v.journal.take(25).forEach { o ->
                    Text(
                        String.format(Locale.US, "%s  %s  %+.2f%%  %s  %s", clock(o.atMs), o.agentId, o.pct, o.exitReason, o.regime.name.lowercase()),
                        color = if (o.pct >= 0) BullCyan else BearRed, fontSize = 10.sp
                    )
                }
            }
        }
        item {
            Card {
                Text("REPLAY", color = TextSecondary, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                Text("Re-run the desk over the last 1000 candles on a copy, faster than real time. The live desk is not touched.", color = TextSecondary, fontSize = 10.sp)
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf("BTCUSDT", "ETHUSDT", "SOLUSDT").forEach { s -> DeskChip(s, BullCyan) { DeskRuntime.replay(s) } }
                }
                if (v.replay.running) Text("Replaying...", color = Amber, fontSize = 10.sp)
                v.replay.error?.let { Text(it, color = BearRed, fontSize = 10.sp) }
                v.replay.summary?.let { r ->
                    Text(String.format(Locale.US, "%s: %d candles stepped, %d trades opened, %d closed, net %+.2f%%", r.symbol, r.steps, r.opened, r.closed, r.netPct), color = TextPrimary, fontSize = 10.sp)
                    r.agents.take(10).forEach { Text(String.format(Locale.US, "%s: %d tr | WR %.0f%% | net %+.2f%%", it.agentId, it.trades, it.winRatePct, it.netPct), color = TextSecondary, fontSize = 10.sp) }
                    Text(r.note, color = Amber, fontSize = 9.sp)
                }
            }
        }
        item { androidx.compose.foundation.layout.Spacer(Modifier.height(16.dp)) }
    }
}
