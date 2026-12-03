package com.scalper.bot.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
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
import com.scalper.bot.agents.CycleDecision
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
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private val pairs = listOf(
    Triple("BTCUSDT", "Bitget", "Cipher"),
    Triple("ETHUSDT", "Bitget", "Cipher"),
    Triple("SOLUSDT", "Bitget", "Cipher")
)

private fun fmtTime(ms: Long): String = SimpleDateFormat("MM-dd HH:mm", Locale.US).format(Date(ms))
private fun f2(d: Double): String = String.format(Locale.US, "%.2f", d)

@Composable
fun AgentsScreen() {
    val hub = AppGraph.hub
    val scope = rememberCoroutineScope()
    var pairIdx by remember { mutableIntStateOf(0) }
    val rev = hub.revision                       // read so the lists below refresh after each cycle/trade
    val report = hub.lastReport
    val book = remember(rev) { hub.book.snapshot().sortedBy { it.status.ordinal } }
    val ledger = remember(rev) { hub.ledger.entries().asReversed().take(40) }

    LazyColumn(
        modifier = Modifier.fillMaxSize().background(BgBlack),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item {
            Card("Agent Lab") {
                Text(
                    "Each cycle: Research → Code → Gates → Critic → Breaker (sealed data, 2x costs) → 4 independent analysts → Trade → Review. Strategies are sandboxed rules, not executable code.",
                    color = TextSecondary, fontSize = 12.sp
                )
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
                        val p = pairs[pairIdx]
                        scope.launch { hub.runCycle(p.first, p.second, 10.0, 10, p.third, allowSimulated = true) }
                    },
                    enabled = !hub.running,
                    colors = ButtonDefaults.buttonColors(containerColor = Color.White, contentColor = BgBlack),
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier.fillMaxWidth()
                ) { Text(if (hub.running) "Running..." else "Run agent cycle", fontWeight = FontWeight.Bold) }
                Text(hub.status, color = TextSecondary, fontSize = 12.sp)
                Button(onClick = { hub.opportunityMode = !hub.opportunityMode }, colors = ButtonDefaults.buttonColors(containerColor = if (hub.opportunityMode) BearRed else SurfacePill, contentColor = TextPrimary), modifier = Modifier.fillMaxWidth()) { Text(if (hub.opportunityMode) "Opportunity mode ON • looser gates / higher risk" else "Opportunity mode OFF • standard gates") }
                Text(if (hub.opportunityMode) "Lower research thresholds can admit more setups. Sealed 2x-cost Breaker, positive-net checks, risk guard and Live PROVEN-only gate remain enforced." else "Standard research thresholds prioritize stronger statistical evidence.", color = TextSecondary, fontSize = 10.sp)
                Text(
                    "Uses real candles when a backend URL is configured; otherwise labelled SIMULATED candles. Nothing is ordered from this button.",
                    color = TextSecondary, fontSize = 11.sp
                )
            }
        }

        if (report != null) {
            item {
                val color = when (report.decision) { CycleDecision.TRADE -> BullCyan; CycleDecision.BLOCKED -> BearRed; else -> TextPrimary }
                Card("Latest cycle • ${report.decision} • ${report.dataLabel}") {
                    Text(
                        "${fmtTime(report.atMs)} • sealed ${report.sealedBars} candles${report.side?.let { " • $it" } ?: ""}",
                        color = color, fontSize = 12.sp, fontWeight = FontWeight.SemiBold
                    )
                    report.phases.forEach { p -> Phase(p.role, p.text) }
                }
            }
            report.panel?.let { panel ->
                item {
                    Card("Analyst panel • ${if (panel.approved) "APPROVED" else "NOT APPROVED"}") {
                        Text("Each analyst saw only raw data, never another analyst's note. ${panel.summary}", color = TextSecondary, fontSize = 11.sp)
                        panel.notes.forEach { n ->
                            val c = when { n.veto -> BearRed; n.stance == Stance.SUPPORT -> BullCyan; n.stance == Stance.OPPOSE -> BearRed; else -> TextSecondary }
                            Text("${n.agent} • ${n.stance}${if (n.veto) " • VETO" else ""}", color = c, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                            n.reasons.forEach { Text("• $it", color = TextPrimary, fontSize = 11.sp) }
                        }
                    }
                }
            }
            report.breaker?.let { b ->
                item {
                    Card("Breaker • ${if (b.passed) "SURVIVED" else "BROKEN"} (last strategy tested)") {
                        Text("Sealed ${b.sealedBars} candles at 2x fees and slippage.", color = TextSecondary, fontSize = 11.sp)
                        Metric("Sealed 2x costs", b.sealed2x)
                        b.worstVolatility?.let { Metric("Most volatile window", it) }
                        b.worstDrawdown?.let { Metric("Steepest drawdown window", it) }
                        b.reasons.forEach { Text("• $it", color = BearRed, fontSize = 11.sp) }
                    }
                }
            }
            if (report.criticChanges.isNotEmpty()) {
                item {
                    Card("Critic rewrites") {
                        report.criticChanges.forEach { ch ->
                            Text(ch.parentId, color = TextPrimary, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                            Text("Changed only ${ch.ruleDescription}: ${ch.before} → ${ch.after}", color = TextSecondary, fontSize = 11.sp)
                            Text("Avoids ${ch.avoidedLosers} of its ${ch.targeted.size} worst losing trades; PF ${f2(ch.pfBefore)} → ${f2(ch.pfAfter)}", color = BullCyan, fontSize = 11.sp)
                        }
                    }
                }
            }
        }

        item {
            Card("Strategy memory (${book.size})") {
                if (book.isEmpty()) Text("No strategy has survived every stage yet.", color = TextSecondary, fontSize = 12.sp)
                book.forEach { e ->
                    val r = BacktestResult.of(e.outcomes)
                    val c = when (e.status) { StrategyStatus.PROVEN -> BullCyan; StrategyStatus.DEMOTED -> BearRed; else -> TextPrimary }
                    Text("${e.spec.id} • ${e.status}", color = c, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                    Text("Realised ${r.trades} trades, PF ${f2(r.profitFactor)}, net ${f2(r.netPct)}%", color = TextSecondary, fontSize = 11.sp)
                }
            }
        }

        item {
            Card("Hypothesis ledger (${hub.ledger.entries().size} failed ideas)") {
                Text("Agents check this before proposing, so the same bad idea is not tested twice in the same symbol and regime.", color = TextSecondary, fontSize = 11.sp)
                if (ledger.isEmpty()) Text("Empty.", color = TextSecondary, fontSize = 12.sp)
                ledger.forEach { l ->
                    Text("${l.stage} • ${l.symbol} • ${l.regime} • ${fmtTime(l.atMs)}", color = BearRed, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                    Text("${l.specId}: ${l.reason}", color = TextSecondary, fontSize = 11.sp)
                }
            }
        }

        item { TradeHistoryCard() }

        item {
            Card("Trade reports (${hub.tradeReports.size})") {
                if (hub.tradeReports.isEmpty()) Text("A report is written after every closed trade.", color = TextSecondary, fontSize = 12.sp)
                hub.tradeReports.take(30).forEach { r ->
                    val c = if (r.pnlUsd > 0) BullCyan else BearRed
                    Text("${fmtTime(r.atMs)} • ${r.symbol} ${r.side} • ${r.exitReason} • ${r.executionMode} • ${r.dataMode}", color = c, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                    Text("PnL ${String.format(Locale.US, "%+.4f", r.pnlUsd)} USDT (${String.format(Locale.US, "%+.3f", r.pnlPct)}%) • ${r.strategyId ?: "no strategy"}", color = TextPrimary, fontSize = 11.sp)
                    r.notes.forEach { Text("• $it", color = TextSecondary, fontSize = 11.sp) }
                    r.panel.forEach { Text("▫ $it", color = TextSecondary, fontSize = 10.sp) }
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
