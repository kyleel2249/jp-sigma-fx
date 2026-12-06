package com.scalper.bot.ui.screens

import com.scalper.bot.accounting.JournalLine
import com.scalper.bot.accounting.JournalTotals
import com.scalper.bot.accounting.LiveAccounting
import java.time.ZoneId
import com.scalper.bot.history.ExportRange
import androidx.compose.runtime.saveable.rememberSaveable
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
        .ifEmpty { com.scalper.bot.trading.TradingUniverse.defaultSymbols }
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
        item { FullAgentRoster() }
        item { LiveAgentActivityTimeline() }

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
                        val p = pairs[pairIdx.coerceIn(0, pairs.lastIndex)]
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
                Card("Session strategy gate • ${report.session?.name ?: "OUTSIDE SESSION"}") {
                    Text("Assigned bots: ${SessionRuntime.agents(report.session).joinToString()}", color = TextSecondary, fontSize = 11.sp)
                    Text("Strategy version: ${report.strategyVersion ?: "none"} • Holdout fingerprint: ${report.holdoutFingerprint?.take(16) ?: "not available"}", color = TextSecondary, fontSize = 10.sp)
                    Text("Gate: ${if (report.sessionGate?.allowed == true) "PASS" else "BLOCKED"} • ${report.sessionGate?.executionMode ?: "no execution"}", color = if (report.sessionGate?.allowed == true) BullCyan else BearRed, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                    report.sessionGate?.reasons?.forEach { Text("• $it", color = BearRed, fontSize = 10.sp) }
                    report.sessionGate?.evidence?.let { e ->
                        Text("15m bias ${e.bias ?: "unknown"} • sweep ${e.sweep} • displacement ${e.displacement} • FVG ${e.fvg} • retest ${e.retest}", color = TextSecondary, fontSize = 10.sp)
                        Text("CVD ${e.cvdConfirmed} • tape ${e.tapeAggressionConfirmed} • spread ${e.spreadBps ?: "unknown"} bps • slippage ${e.expectedSlippageBps ?: "unknown"} bps", color = TextSecondary, fontSize = 10.sp)
                    }
                }
            }
            item {
                val brief = CriticDesk.brief(hub.fullJournal(), report.intent?.symbol ?: "", report.chosen?.spec?.id)
                Card("Independent Strategy Auditor • session-isolated") {
                    Text("Critic Lab budget: ${com.scalper.bot.agents.CriticLab.MAX_EXPERIMENTS_PER_LOSS} candidate experiments per losing-trade review. Rejections are retained in the permanent ledger; approvals do not transfer between sessions.", color = TextSecondary, fontSize = 10.sp)
                    Critic.competingHypotheses().forEach { h ->
                        Text("${h.id} • ${h.title}", color = TextPrimary, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                        Text(h.falsificationTest, color = TextSecondary, fontSize = 10.sp)
                    }
                    brief.lines.forEach { Text(it, color = TextSecondary, fontSize = 10.sp) }
                }
            }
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
            Card("Hypothesis ledger (${ledgerInPeriod.size} of ${ledgerAll.size} failed ideas)") {
                PeriodChips(ledgerPeriod) { ledgerPeriod = it }
                Text("Agents check this before proposing, so the same bad idea is not tested twice in the same symbol and regime.", color = TextSecondary, fontSize = 11.sp)
                if (ledger.isEmpty()) Text("No failed ideas for ${ledgerPeriod.label.lowercase(Locale.US)}.", color = TextSecondary, fontSize = 12.sp)
                if (ledgerInPeriod.size > ledger.size) Text("Showing the newest ${ledger.size}. Use History and downloads for the rest.", color = TextSecondary, fontSize = 10.sp)
                ledger.forEach { l ->
                    Text("${l.stage} • ${l.symbol} • ${l.regime} • ${fmtTime(l.atMs)}", color = BearRed, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                    Text("${l.specId}: ${l.reason}", color = TextSecondary, fontSize = 11.sp)
                }
            }
        }

        item { TradeHistoryCard() }

        item {
            Card("Trade reports (${reportsInPeriod.size} of ${journal.size})") {
                PeriodChips(reportPeriod) { reportPeriod = it }
                JournalTotals.of(reportsInPeriod.map { JournalLine(it.executionMode, it.pnlUsd) }).forEach { t ->
                    Text(
                        "${t.mode} totals • ${t.trades} trades • wins ${t.wins}/${t.trades} • net ${String.format(Locale.US, "%+.4f", t.net)} USDT • profit ${String.format(Locale.US, "%.4f", t.grossProfit)} / loss ${String.format(Locale.US, "%.4f", t.grossLoss)} • PF ${t.profitFactor?.let { String.format(Locale.US, "%.2f", it) } ?: "n/a"}",
                        color = if (t.net >= 0.0) BullCyan else BearRed, fontSize = 11.sp, fontWeight = FontWeight.Bold
                    )
                }
                val liveBooks = LiveAccounting.snapshot()
                if (liveBooks.lastSyncAtMs > 0L) Text(
                    "LIVE Bitget ledger since import • ${liveBooks.closedTrades} closed trades net ${String.format(Locale.US, "%+.4f", liveBooks.closedTradesNet)} USDT • open-position fees/funding ${String.format(Locale.US, "%+.4f", liveBooks.openPositionNet)} • realised profit ${String.format(Locale.US, "%+.4f", liveBooks.allTime?.netRealized ?: 0.0)} USDT",
                    color = TextSecondary, fontSize = 10.sp
                )
                if (journal.isEmpty()) Text("A report is written after every closed trade.", color = TextSecondary, fontSize = 12.sp)
                else if (reportsInPeriod.isEmpty()) Text("No trade reports for ${reportPeriod.label.lowercase(Locale.US)}.", color = TextSecondary, fontSize = 12.sp)
                else if (reportsInPeriod.size > 30) Text("Showing the newest 30. Use History and downloads for the rest.", color = TextSecondary, fontSize = 10.sp)
                reportsInPeriod.take(30).forEach { r ->
                    val c = if (r.pnlUsd > 0) BullCyan else BearRed
                    Text("${fmtTime(r.atMs)} • ${r.symbol} ${r.side} • ${r.exitReason} • ${r.executionMode} • ${r.dataMode} • entry ${r.entrySession} → exit ${r.exitSession}", color = c, fontSize = 12.sp, fontWeight = FontWeight.Bold)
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


/** Complete roster: strategy personas are distinguished from the workflow agents that actually emit cycle events. */
@Composable
private fun FullAgentRoster() {
    val events = AgentActivityBus.events
    val cfg = DepartmentStore.config
    val mode = TradingModeStore.current()
    val liveOrders = OrderLedger.all().filter { it.mode == TradingModeStore.LIVE && it.active }
    val demoPositions = AutoTradeController.openPositions
    val reportRevision = AppGraph.hub.revision
    val allReports = remember(reportRevision) { AppGraph.hub.fullJournal() }
    val sessionOpen = SessionSchedule.status(System.currentTimeMillis()).canTrade

    Card("All agents & specialist bots • 35") {
        Text("14 workflow agents • 8 Alpha personas • 8 Scalping bots • 5 Day Trading bots. Every persona reports a directional, low-confidence or neutral 15m state; only dedicated Day bots submit Day-department orders.", color = TextSecondary, fontSize = 10.sp)

        Text("WORKFLOW AGENTS • 14", color = BullCyan, fontSize = 11.sp, fontWeight = FontWeight.Bold)
        AgentRole.values().forEach { role ->
            val last = events.lastOrNull { it.role == role }
            val activity = last?.let { "${fmtTime(it.atMs)} • ${it.text}" } ?: "No in-memory activity this app run"
            Text("${role.label} • ${if (last == null) "IDLE" else "RECORDED"}", color = TextPrimary, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
            Text(activity, color = TextSecondary, fontSize = 10.sp)
        }

        Text("ALPHA AGENT PERSONAS • 8", color = BullCyan, fontSize = 11.sp, fontWeight = FontWeight.Bold)
        AlphaAgentPersona.values().forEach { bot ->
            val key = "agent_${bot.agentName.lowercase(Locale.US)}"
            val last = events.lastOrNull { it.text.contains(key) }
            Text("${bot.agentName} • ${bot.preferredTimeframe}", color = TextPrimary, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
            Text(bot.specialization, color = TextSecondary, fontSize = 10.sp)
            Text(last?.let { "${fmtTime(it.atMs)} • ${it.text}" } ?: "Awaiting a qualified 15m advisory vote", color = TextSecondary, fontSize = 10.sp)
        }

        Text("SCALPING SQUAD • 8", color = BullCyan, fontSize = 11.sp, fontWeight = FontWeight.Bold)
        ScalperBotPersona.values().forEach { bot ->
            val key = "bot_${bot.botName.lowercase(Locale.US)}"
            val last = events.lastOrNull { it.text.contains(key) }
            Text("${bot.botName} • ${bot.preferredTimeframe}", color = TextPrimary, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
            Text(bot.specialization, color = TextSecondary, fontSize = 10.sp)
            Text(last?.let { "${fmtTime(it.atMs)} • ${it.text}" } ?: "Awaiting a qualified 15m advisory vote", color = TextSecondary, fontSize = 10.sp)
        }

        Text("DAY TRADING SQUAD • 5", color = BullCyan, fontSize = 11.sp, fontWeight = FontWeight.Bold)
        DayTradingBotPersona.values().forEach { bot ->
            val liveOpen = liveOrders.count { it.strategyId?.startsWith("DEPT:DAY:${bot.botId}") == true }
            val demoOpen = demoPositions.count { it.strategyId?.contains(bot.botId) == true }
            val status = when {
                !cfg.dayEnabled -> "DEPARTMENT OFF"
                !AutoTradeController.isRunning -> "AUTO-TRADER PAUSED"
                mode == TradingModeStore.LIVE && !cfg.liveDaySquadEnabled -> "LIVE GATED"
                mode == TradingModeStore.LIVE && liveOpen > 0 -> "LIVE OPEN • $liveOpen"
                !sessionOpen -> "OUTSIDE SESSION • WAITING"
                mode == TradingModeStore.LIVE -> "LIVE SCANNING"
                demoOpen > 0 -> "DEMO OPEN • $demoOpen"
                else -> "DEMO SCANNING"
            }
            val last = events.lastOrNull { it.text.contains(bot.botId) || it.text.contains(bot.displayName) }
            val closed = allReports.filter { it.strategyId?.contains(bot.botId) == true }
            val wins = closed.count { it.pnlUsd > 0.0 }
            val net = closed.sumOf { it.pnlUsd }
            val grossWins = closed.filter { it.pnlUsd > 0.0 }.sumOf { it.pnlUsd }
            val grossLoss = -closed.filter { it.pnlUsd < 0.0 }.sumOf { it.pnlUsd }
            val profitFactor = if (grossLoss > 0.0) String.format(Locale.US, "%.2f", grossWins / grossLoss) else if (grossWins > 0.0) "∞" else "n/a"
            val demoClosed = closed.count { it.executionMode.equals("DEMO", true) }
            val liveClosed = closed.count { it.executionMode.equals("LIVE", true) }
            Text("${bot.displayName} • $status", color = if (status.contains("OPEN")) BullCyan else TextPrimary, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
            Text("${bot.strategy} • SL ≤ ${bot.maxStopPct}% • min R:R ${bot.minRewardRisk} • max open ${bot.maxConcurrentPositions} • daily loss cap ${bot.maxDailyLossR}R", color = TextSecondary, fontSize = 10.sp)
            Text(
                if (closed.isEmpty()) "Closed-trade record: collecting data"
                else "Closed: ${closed.size} • wins ${wins}/${closed.size} • PF $profitFactor • net ${String.format(Locale.US, "%+.4f", net)} USDT • Demo $demoClosed / Live $liveClosed",
                color = if (net >= 0.0) BullCyan else BearRed, fontSize = 10.sp
            )
            Text(last?.let { "${fmtTime(it.atMs)} • ${it.text}" } ?: "Awaiting a qualifying 15m setup", color = TextSecondary, fontSize = 10.sp)
        }
    }
}

private data class ActivityRow(
    val atMs: Long,
    val title: String,
    val symbol: String,
    val text: String,
    val color: Color
)

/** Recent persistent session archive plus the newest in-memory events, with duplicates removed. */
@Composable
private fun LiveAgentActivityTimeline() {
    var archived by remember { mutableStateOf<List<JournalEvent>>(emptyList()) }
    LaunchedEffect(Unit) {
        while (true) {
            val now = System.currentTimeMillis()
            archived = withContext(Dispatchers.IO) { TradeHistory.eventsBetween(now - 24L * 60 * 60 * 1000, now) }
            delay(10_000)
        }
    }
    val archivedKeys = archived.mapTo(HashSet<String>()) { "${it.atMs}|${it.summary}" }
    val rows = buildList {
        archived.takeLast(200).forEach { event ->
            val title = event.summary.substringBefore(":").takeIf { it.length <= 40 } ?: event.type.name
            val color = when (event.type) {
                EventType.DISCARDED -> BearRed
                EventType.APPROVED, EventType.ENTRY -> BullCyan
                else -> TextPrimary
            }
            add(ActivityRow(event.atMs, title, event.symbol, event.summary, color))
        }
        AgentActivityBus.events.filterNot { "${it.atMs}|${it.title}: ${it.text}" in archivedKeys }.forEach { event ->
            val color = when {
                event.decision == CycleDecision.BLOCKED || event.text.contains("VETO", true) || event.text.contains("REJECT", true) -> BearRed
                event.decision == CycleDecision.TRADE || event.text.contains("ACCEPTED", true) || event.kind.name.contains("OPENED") -> BullCyan
                else -> TextPrimary
            }
            add(ActivityRow(event.atMs, event.title, event.symbol, event.text, color))
        }
    }.sortedByDescending { it.atMs }.take(200)
    Card("Agent activity timeline • newest first") {
        Text("Live event stream plus the saved session journal. Session PDFs retain the complete session history.", color = TextSecondary, fontSize = 10.sp)
        if (rows.isEmpty()) {
            Text("No activity yet. Start Auto in the Trade tab to stream scanner, strategy, risk and execution events.", color = TextSecondary, fontSize = 11.sp)
        } else {
            rows.forEach { row ->
                Text("${fmtTime(row.atMs)} • ${row.title} • ${row.symbol}", color = row.color, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                Text(row.text, color = TextSecondary, fontSize = 10.sp)
            }
        }
    }
}
