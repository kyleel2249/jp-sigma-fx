package com.scalper.bot.ui.screens

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.trading.AutoTradeController
import com.scalper.bot.trading.DepartmentStore
import com.scalper.bot.trading.DeptRecords
import com.scalper.bot.trading.NewsBlackout
import com.scalper.bot.trading.PromotionGate
import com.scalper.bot.trading.TagScorecard
import com.scalper.bot.trading.TradeStats
import com.scalper.bot.trading.TradingDept
import com.scalper.bot.ui.theme.BearRed
import com.scalper.bot.ui.theme.BullCyan
import com.scalper.bot.ui.theme.CardDark
import com.scalper.bot.ui.theme.SurfacePill
import com.scalper.bot.ui.theme.TextPrimary
import com.scalper.bot.ui.theme.TextSecondary
import java.util.Locale

@Composable
private fun Action(text: String, onClick: () -> Unit) {
    Surface(color = SurfacePill, shape = RoundedCornerShape(6.dp), modifier = Modifier.clickable(role = Role.Button) { onClick() }) {
        Text(text, color = BullCyan, fontSize = 11.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp))
    }
}

@Composable
private fun Heading(text: String) = Text(text, color = TextSecondary, fontSize = 10.sp, fontWeight = FontWeight.Bold)

@Composable
private fun EquityCurve(values: List<Double>) {
    if (values.size < 2) return
    val points = values.runningFold(0.0) { a, b -> a + b }
    val low = points.minOrNull() ?: 0.0
    val span = ((points.maxOrNull() ?: 0.0) - low).takeIf { it > 0.0 } ?: 1.0
    val color = if (points.last() >= 0.0) BullCyan else BearRed
    val label = String.format(Locale.US, "Equity curve, net %+.2f percent", points.last())
    Canvas(Modifier.fillMaxWidth().height(56.dp).semantics { contentDescription = label }) {
        val step = size.width / (points.size - 1)
        for (i in 1 until points.size) {
            drawLine(color,
                Offset((i - 1) * step, size.height - ((points[i - 1] - low) / span).toFloat() * size.height),
                Offset(i * step, size.height - ((points[i] - low) / span).toFloat() * size.height), strokeWidth = 3f)
        }
    }
}

/** Results, promotion status, signal inputs, sessions, open risk, backtests and news pauses. */
@Composable
fun DeptDashboard() {
    var open by remember { mutableStateOf(false) }
    Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("DEPARTMENT DASHBOARD", color = Color(0xFFF0B90B), fontSize = 12.sp, fontWeight = FontWeight.Bold)
            Action(if (open) "Hide" else "Show results, backtests and news pause") { open = !open }
            if (!open) return@Column
            val trades = DeptRecords.trades
            val positions = AutoTradeController.openPositions
            val longs = positions.filter { it.position.side == "LONG" }.sumOf { it.notionalUsd }
            val shorts = positions.filter { it.position.side == "SHORT" }.sumOf { it.notionalUsd }
            Text(String.format(Locale.US, "Open Demo risk: long %.0f USDT • short %.0f USDT", longs, shorts), color = TextPrimary, fontSize = 11.sp)

            val settings = DepartmentStore.config
            Action(if (settings.dayRequiresPromotion) "Day squad Live: promotion required (tap to relax)" else "Day squad Live: trades now, demoted if losing (tap to require promotion)") {
                DepartmentStore.update(settings.copy(dayRequiresPromotion = !settings.dayRequiresPromotion))
            }

            TradingDept.values().forEach { dept ->
                val mine = trades.filter { it.dept == dept }
                Heading(dept.label.uppercase(Locale.US))
                Text("Demo: " + TradeStats.of(mine.filter { !it.live }.map { it.netPct }).describe(), color = TextPrimary, fontSize = 11.sp)
                Text("Live: " + TradeStats.of(mine.filter { it.live }.map { it.netPct }).describe(), color = TextPrimary, fontSize = 11.sp)
                EquityCurve(mine.filter { !it.live }.map { it.netPct })
                dept.pairs.forEach { symbol ->
                    val verdict = PromotionGate.judge(trades, dept, symbol)
                    Text("${symbol.removeSuffix("USDT")}: ${if (PromotionGate.liveRefusal(trades, dept, symbol, dept == TradingDept.SCALPING || DepartmentStore.config.dayRequiresPromotion) == null) "LIVE ELIGIBLE" else "Demo"} • ${verdict.reason}",
                        color = if (verdict.promoted) BullCyan else TextSecondary, fontSize = 10.sp)
                }
                mine.groupBy { it.session }.forEach { (session, list) ->
                    Text("$session: " + TradeStats.of(list.map { it.netPct }).describe(), color = TextSecondary, fontSize = 10.sp)
                }
                val paused = TagScorecard.paused(trades, dept, System.currentTimeMillis())
                TagScorecard.stats(trades, dept).forEach { (tag, s) ->
                    Text("${tag.replace('_', ' ')}${if (tag in paused) " (paused)" else ""}: ${s.describe()}", color = if (tag in paused) BearRed else TextSecondary, fontSize = 10.sp)
                }
            }

            Heading("BACKTEST")
            Action("Run backtest on department pairs") { DeptRecords.runBacktests() }
            if (DeptRecords.backtestStatus.isNotEmpty()) Text(DeptRecords.backtestStatus, color = TextSecondary, fontSize = 10.sp)
            DeptRecords.backtests.forEach { r ->
                Text("${r.dept.label} ${r.symbol.removeSuffix("USDT")} (${r.bars} bars): ${r.stats.describe()}",
                    color = if (r.stats.netPct > 0) BullCyan else TextSecondary, fontSize = 10.sp)
            }
            Text("Up to 1000 candles per pair. Scalping replays have no order book or tape history. Backtests do not promote pairs.", color = TextSecondary, fontSize = 9.sp)

            Heading("NEWS PAUSE")
            val blackout = DeptRecords.blackout(System.currentTimeMillis())
            Text(blackout ?: "No blackout active", color = if (blackout != null) BearRed else TextSecondary, fontSize = 11.sp)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Action("Pause 30 min") { DeptRecords.pauseFor(30 * 60_000L) }
                Action("Pause 2 h") { DeptRecords.pauseFor(2 * 60 * 60_000L) }
                Action("Resume") { DeptRecords.pauseFor(0L) }
            }
            OutlinedTextField(
                value = DeptRecords.newsText, onValueChange = { DeptRecords.setNews(it) },
                label = { Text("Scheduled releases (UTC)") }, placeholder = { Text("2026-12-10 13:30 US CPI") },
                modifier = Modifier.fillMaxWidth(), minLines = 2
            )
            Text("${NewsBlackout.parse(DeptRecords.newsText).size} event(s) read. Entries pause 30 minutes either side.", color = TextSecondary, fontSize = 10.sp)
        }
    }
}
