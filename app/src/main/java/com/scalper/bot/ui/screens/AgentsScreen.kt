package com.scalper.bot.ui.screens

import com.scalper.bot.accounting.JournalLine
import com.scalper.bot.accounting.JournalTotals
import com.scalper.bot.accounting.LiveAccounting
import java.time.ZoneId
import com.scalper.bot.history.ExportRange
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.weight
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.AppGraph
import com.scalper.bot.agents.AgentRole
import com.scalper.bot.agents.Critic
import com.scalper.bot.agents.CriticDesk
import com.scalper.bot.agents.SessionRuntime
import com.scalper.bot.agents.AgentActivityBus
import com.scalper.bot.engine.AlphaAgentPersona
import com.scalper.bot.engine.ScalperBotPersona
import com.scalper.bot.data.TradingModeStore
import com.scalper.bot.trading.AutoTradeController
import com.scalper.bot.trading.DayTradingBotPersona
import com.scalper.bot.trading.DepartmentStore
import com.scalper.bot.trading.OrderLedger
import com.scalper.bot.trading.SessionSchedule
import com.scalper.bot.agents.CycleDecision
import com.scalper.bot.history.TradeHistory
import com.scalper.bot.history.JournalEvent
import com.scalper.bot.history.EventType
import com.scalper.bot.agents.Stance
import com.scalper.bot.agents.StrategyStatus
import com.scalper.bot.strategy.BacktestResult
import com.scalper.bot.ui.theme.BearRed
import com.scalper.bot.ui.theme.BgBlack
import com.scalper.bot.ui.theme.BullCyan
import com.scalper.bot.ui.theme.CardDark
import com.scalper.bot.ui.theme.SurfacePill
import com.scalper.bot.ui.theme.TextPrimary
import com.scalper.bot.ui.theme.TextSecondary
import kotlinx.coroutines.launch
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private fun fmtTime(ms: Long): String = SimpleDateFormat("MM-dd HH:mm", Locale.US).format(Date(ms))
private fun f2(d: Double): String = String.format(Locale.US, "%.2f", d)

@Composable
fun AgentsScreen() {
    val hub = AppGraph.hub
    val pairs = com.scalper.bot.trading.PairStore.selection.all
        .map { Triple(it, "Bitget", "Cipher") }
    val scope = rememberCoroutineScope()
    var pairIdx by remember { mutableIntStateOf(0) }
    val rev = hub.revision                       // read so the lists below refresh after each cycle/trade
    val report = hub.lastReport
    val book = remember(rev) { hub.book.snapshot().sortedBy { it.status.ordinal } }
    var ledgerPeriod by rememberSaveable { mutableStateOf(ExportRange.TODAY) }
    var reportPeriod by rememberSaveable { mutableStateOf(ExportRange.TODAY) }
    val zone = ZoneId.systemDefault()
    val ledgerAll = remember(rev) { hub.ledger.entries().asReversed() }
    val ledgerInPeriod = ledgerAll.filter { ledgerPeriod.contains(it.atMs, zone) }
    val ledger = ledgerInPeriod.take(40)
    val journal = remember(rev) { hub.fullJournal().sortedByDescending { it.atMs } }
    val reportsInPeriod = journal.filter { reportPeriod.contains(it.atMs, zone) }

    LazyColumn(
        modifier = Modifier.fillMaxSize().background(BgBlack),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item { SessionCard() }
        item { SessionReportList() }
        item { CompactAgentRoster() }

        item {
            Card("Agent Lab") {
                Text("Run a research cycle for the selected Forex pair. This is analysis only; this button does not place orders.", color = TextSecondary, fontSize = 11.sp)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    pairs.forEachIndexed { i, p ->
                        val sel = i == pairIdx
                        Surface(
                            color = if (sel) BullCyan else SurfacePill,
                            shape = RoundedCornerShape(8.dp),
                            modifier = Modifier.clickable { pairIdx = i }
                        ) {
                            Text(
                                "${p.first} • ${p.second}", color = if (sel) BgBlack else TextPrimary,
                                fontSize = 12.sp, fontWeight = FontWeight.Bold,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)
                            )
                        }
                    }
                }
                Button(
                    onClick = {
                        pairs.getOrNull(pairIdx)?.let { p ->
                            scope.launch { hub.runCycle(p.first, p.second, 10.0, 10, p.third) }
                        }
                    },
                    enabled = !hub.running && pairs.isNotEmpty(),
                    colors = ButtonDefaults.buttonColors(containerColor = Color.White, contentColor = BgBlack),
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier.fillMaxWidth()
                ) { Text(if (hub.running) "Running..." else "Run agent cycle", fontWeight = FontWeight.Bold) }
                Text(hub.status, color = TextSecondary, fontSize = 12.sp)
                Button(onClick = { hub.opportunityMode = !hub.opportunityMode }, colors = ButtonDefaults.buttonColors(containerColor = if (hub.opportunityMode) BearRed else SurfacePill, contentColor = TextPrimary), modifier = Modifier.fillMaxWidth()) { Text(if (hub.opportunityMode) "Opportunity mode ON • looser gates / higher risk" else "Opportunity mode OFF • standard gates") }
                Text(if (hub.opportunityMode) "More permissive research filters; execution safeguards remain enforced." else "Standard evidence thresholds are active.", color = TextSecondary, fontSize = 10.sp)
            }
        }

        if (report != null) {
            item {
                val color = when (report.decision) {
                    CycleDecision.TRADE -> BullCyan
                    CycleDecision.BLOCKED -> BearRed
                    else -> TextPrimary
                }
                Card("Latest agent cycle") {
                    Text(
                        "${report.decision} • ${report.intent?.symbol ?: "No qualified pair"} • ${report.dataLabel}",
                        color = color, fontSize = 12.sp, fontWeight = FontWeight.Bold
                    )
                    Text(
                        "${fmtTime(report.atMs)} • ${report.session?.name ?: "Outside session"} • ${if (report.sessionGate?.allowed == true) "Gate passed" else "Execution gated"}",
                        color = TextSecondary, fontSize = 10.sp
                    )
                }
            }
        }

    }
}

@Composable
private fun Card(title: String, content: @Composable () -> Unit) {
    Surface(color = CardDark, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(title, color = TextPrimary, fontSize = 14.sp, fontWeight = FontWeight.Bold)
            content()
        }
    }
}

@Composable
private fun Phase(role: AgentRole, text: String) {
    Column {
        Text(role.label, color = BullCyan, fontSize = 11.sp, fontWeight = FontWeight.Bold)
        Text(text, color = TextPrimary, fontSize = 12.sp)
    }
}

@Composable
private fun Metric(label: String, r: BacktestResult) {
    val c = if (r.netPct > 0) BullCyan else BearRed
    Text(
        "$label: ${r.trades} trades, PF ${f2(r.profitFactor)}, net ${f2(r.netPct)}%, max DD ${f2(r.maxDrawdownPct)}%",
        color = c, fontSize = 11.sp
    )
}


/** Four strategy-owned bots. Motion is driven by the live activity stream, not simulated work. */
@Composable
private fun CompactAgentRoster() {
    val events = AgentActivityBus.events
    val cfg = DepartmentStore.config
    val mode = TradingModeStore.current()
    val liveOrders = OrderLedger.all().filter { it.mode == TradingModeStore.LIVE && it.active }
    val transition = rememberInfiniteTransition(label = "bot-activity")
    val pulse by transition.animateFloat(initialValue = 0.38f, targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(920, easing = FastOutSlowInEasing), RepeatMode.Reverse),
        label = "activity-pulse")
    val bots = listOf(
        Triple("GBP Day Trader", "gbp_day", "GBP"),
        Triple("GBP Scalper", "scalp_momentum", "GBP"),
        Triple("Gold Day Trader", "gold_day", "GOLD"),
        Triple("Gold Scalper", "gold_scalper", "GOLD")
    )
    val active = AutoTradeController.isScanning && cfg.dayEnabled
    Card("Trading bots • 4 active") {
        Text("Each bot owns its instrument strategy and both directional setups. No separate critic, audit or execution bot is registered.", color = TextSecondary, fontSize = 10.sp)
        bots.forEach { (name, id, asset) ->
            val latest = events.lastOrNull {
                val symbol = it.symbol.uppercase()
                if (asset == "GBP") symbol.contains("GBP") else symbol.contains("GOLD") || symbol.contains("XAU")
            }
            val recentlyActive = latest != null && System.currentTimeMillis() - latest.atMs < 90_000L
            val hasOpen = liveOrders.any { order ->
                val symbol = order.symbol.uppercase()
                if (asset == "GBP") symbol.contains("GBP") else symbol.contains("GOLD") || symbol.contains("XAU")
            }
            val status = when {
                hasOpen -> "POSITION OPEN"
                recentlyActive -> latest?.kind?.name?.replace('_', ' ') ?: "ACTIVE"
                active -> "SCANNING"
                else -> "PAUSED"
            }
            val tint = if (hasOpen || recentlyActive || active) BullCyan else TextSecondary
            Row(modifier = Modifier.fillMaxWidth().padding(top = 8.dp, bottom = 3.dp),
                horizontalArrangement = Arrangement.SpaceBetween) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(name, color = TextPrimary, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                    Text(latest?.takeIf { recentlyActive }?.text ?: "$asset strategy • LONG / SHORT",
                        color = TextSecondary, fontSize = 10.sp, maxLines = 2)
                }
                Text("●  $status", color = tint.copy(alpha = if (hasOpen || recentlyActive) pulse else 0.72f),
                    fontSize = 10.sp, fontWeight = FontWeight.Bold)
            }
            Surface(color = SurfacePill, shape = RoundedCornerShape(99.dp),
                modifier = Modifier.fillMaxWidth().height(3.dp)) {
                Surface(color = tint.copy(alpha = if (recentlyActive || hasOpen) pulse else 0.42f),
                    modifier = Modifier.fillMaxWidth(if (hasOpen) 1f else if (recentlyActive) 0.82f else if (active) 0.48f else 0.12f)) {}
            }
        }
        Text(if (mode == TradingModeStore.LIVE) "LIVE execution • ${liveOrders.size} open positions"
            else "Scanner ${if (active) "running" else "paused"} • execution remains strategy and risk controlled",
            color = if (mode == TradingModeStore.LIVE && liveOrders.isNotEmpty()) BullCyan else TextSecondary, fontSize = 10.sp)
    }
}
private data class ActivityRow(
    val atMs: Long,
    val title: String,
    val symbol: String,
    val text: String,
    val color: Color
)
