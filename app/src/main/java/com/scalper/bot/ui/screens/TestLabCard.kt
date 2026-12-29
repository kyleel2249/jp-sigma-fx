package com.scalper.bot.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.lab.TestCenter
import com.scalper.bot.lab.TestKind
import com.scalper.bot.lab.TestRun
import com.scalper.bot.ui.theme.BearRed
import com.scalper.bot.ui.theme.BullCyan
import com.scalper.bot.ui.theme.CardDark
import com.scalper.bot.ui.theme.TextPrimary
import com.scalper.bot.ui.theme.TextSecondary

private const val TRADES_SHOWN = 20

/** The Backtest and Forward test buttons with the result of each run. */
@Composable
fun TestLabCard() {
    val clipboard = LocalClipboardManager.current
    var show by rememberSaveable { mutableStateOf(TestKind.BACKTEST) }
    var openAt by rememberSaveable { mutableStateOf<Long?>(null) }
    var hidden by rememberSaveable { mutableStateOf(true) }
    val running = TestCenter.running
    val mine = TestCenter.runs.filter { it.kind == show }

    Surface(color = CardDark, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("Strategy testing", color = TextPrimary, fontSize = 14.sp)
            Text(
                "Backtest replays the strategy on past prices. Forward test follows it on new prices from the moment you " +
                    "start; tap again later to update. No orders are placed.",
                color = TextSecondary, fontSize = 11.sp
            )
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                TestCenter.PERIODS.forEach { d ->
                    TextButton(onClick = { TestCenter.days = d }, enabled = running == null) {
                        Text("$d days", fontSize = 11.sp, color = if (TestCenter.days == d) BullCyan else TextSecondary)
                    }
                }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    onClick = { show = TestKind.BACKTEST; hidden = false; openAt = null; TestCenter.runBacktest() },
                    enabled = running == null, modifier = Modifier.weight(1f)
                ) { Text("Backtest", fontSize = 12.sp) }
                Button(
                    onClick = { show = TestKind.FORWARD; hidden = false; openAt = null; TestCenter.runForward() },
                    enabled = running == null, modifier = Modifier.weight(1f)
                ) { Text("Forward test", fontSize = 12.sp) }
            }
            if (running != null) {
                LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                TextButton(onClick = { TestCenter.cancel() }) { Text("Cancel", fontSize = 11.sp) }
            }
            if (TestCenter.status.isNotEmpty()) Text(TestCenter.status, color = TextSecondary, fontSize = 11.sp)
            if (TestCenter.forwardStartMs > 0L) {
                Text("Forward test running since ${TestCenter.time(TestCenter.forwardStartMs)}", color = BullCyan, fontSize = 11.sp)
                TextButton(onClick = { TestCenter.stopForward() }, enabled = running == null) { Text("Stop forward test", fontSize = 11.sp) }
            }

            if (TestCenter.runs.isEmpty()) return@Column
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                TestKind.values().forEach { k ->
                    TextButton(onClick = { show = k; openAt = null; hidden = false }) {
                        Text("${k.label} results", fontSize = 11.sp, color = if (show == k) BullCyan else TextSecondary)
                    }
                }
                TextButton(onClick = { hidden = !hidden }) { Text(if (hidden) "Show" else "Hide", fontSize = 11.sp) }
            }
            if (hidden) return@Column
            val latest = mine.firstOrNull()
            if (latest == null) {
                Text("No ${show.label.lowercase()} result yet.", color = TextSecondary, fontSize = 11.sp)
                return@Column
            }
            RunDetail(latest)
            TextButton(onClick = { clipboard.setText(AnnotatedString(TestCenter.reportLines().joinToString("\n"))) }) {
                Text("Copy results", fontSize = 11.sp)
            }
            if (mine.size > 1) {
                Text("Earlier runs (tap to open)", color = TextPrimary, fontSize = 12.sp)
                mine.drop(1).forEach { r ->
                    val s = r.stats
                    Column(Modifier.fillMaxWidth().clickable { openAt = if (openAt == r.atMs) null else r.atMs }.padding(vertical = 4.dp)) {
                        Text(
                            "${TestCenter.time(r.atMs)}: ${s.trades} trades, net ${String.format(java.util.Locale.US, "%+.2f%%", s.netPct)}",
                            color = TextSecondary, fontSize = 11.sp
                        )
                        if (openAt == r.atMs) RunDetail(r)
                    }
                }
            }
        }
    }
}

@Composable
private fun RunDetail(r: TestRun) {
    val s = r.stats
    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
        TestCenter.summary(r).forEachIndexed { i, line ->
            val color = if (i == 1 && s.trades > 0) (if (s.netPct > 0.0) BullCyan else BearRed) else TextSecondary
            Text(line, color = color, fontSize = 11.sp)
        }
        r.trades.takeLast(TRADES_SHOWN).asReversed().forEach {
            Text(TestCenter.tradeLine(it), color = if (it.netPct > 0.0) BullCyan else BearRed, fontSize = 10.sp)
        }
        if (r.trades.size > TRADES_SHOWN) Text("Newest $TRADES_SHOWN of ${r.trades.size} trades shown.", color = TextSecondary, fontSize = 10.sp)
        Text(
            "Results are price moves after 0.18% round-trip cost, without leverage. News pauses, trailing profit stops and " +
                "liquidation are not simulated.",
            color = TextSecondary, fontSize = 10.sp
        )
    }
}
