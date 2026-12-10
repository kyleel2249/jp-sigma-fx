package com.scalper.bot.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import kotlinx.coroutines.launch
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.AppGraph
import com.scalper.bot.trading.AutoTradeController
import com.scalper.bot.trading.DepartmentStore
import com.scalper.bot.trading.EntryStopPolicy
import com.scalper.bot.trading.ManagedPosition
import com.scalper.bot.trading.OrderLedger
import com.scalper.bot.trading.PairUniverse
import com.scalper.bot.trading.TradingDept
import com.scalper.bot.trading.DayTradingBotPersona
import com.scalper.bot.data.TradingModeStore
import com.scalper.bot.desk.AgentStyle
import com.scalper.bot.desk.DeskRuntime
import com.scalper.bot.ui.theme.BearRed
import com.scalper.bot.ui.theme.BullCyan
import com.scalper.bot.ui.theme.CardDark
import com.scalper.bot.ui.theme.SurfacePill
import com.scalper.bot.ui.theme.TextPrimary
import com.scalper.bot.ui.theme.TextSecondary
import java.util.Locale

@Composable
private fun Chip(text: String, selected: Boolean, onClick: () -> Unit) {
    Surface(
        color = SurfacePill,
        shape = RoundedCornerShape(6.dp),
        modifier = Modifier.clickable(role = Role.Button) { onClick() }
    ) {
        Text(text, color = if (selected) BullCyan else TextSecondary, fontSize = 11.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp))
    }
}

/** Department switches, pair lists and position limits. */
@Composable
fun DepartmentCard() {
    com.scalper.bot.trading.PairStore.selection // recompose when the pair selection changes
    val cfg = DepartmentStore.config
    val departments = cfg.universe == PairUniverse.DEPARTMENTS
    Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("TRADING DEPARTMENTS", color = Color(0xFFF0B90B), fontSize = 12.sp, fontWeight = FontWeight.Bold)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Chip("Department pairs", departments) { DepartmentStore.update(cfg.copy(universe = PairUniverse.DEPARTMENTS)) }
                Chip("Full scanner", !departments) { DepartmentStore.update(cfg.copy(universe = PairUniverse.FULL_SCANNER)) }
            }
            if (departments) {
                DayTradingSquadCard()
                TradingDept.values().forEach { dept ->
                    val on = cfg.enabled(dept)
                    val max = cfg.maxFor(dept)
                    val open = AutoTradeController.openPositions.count { it.dept == dept }
                    fun setMax(n: Int) = DepartmentStore.update(if (dept == TradingDept.SCALPING) cfg.copy(maxScalping = n) else cfg.copy(maxDay = n))
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Text("${dept.label} • $open/$max open", color = TextPrimary, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                Chip("−", false) { setMax(max - 1) }
                                Chip("+", false) { setMax(max + 1) }
                                Chip(if (on) "ON" else "OFF", on) {
                                    DepartmentStore.update(if (dept == TradingDept.SCALPING) cfg.copy(scalpingEnabled = !on) else cfg.copy(dayEnabled = !on))
                                }
                            }
                        }
                        Text(dept.pairs.joinToString(" · ") { it.removeSuffix("USDT") }.ifEmpty { "No pairs selected" }, color = BullCyan, fontSize = 11.sp)
                        Text(dept.focus, color = TextSecondary, fontSize = 10.sp)
                    }
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Scalping department strategies on Live", color = TextPrimary, fontSize = 12.sp)
                        Text(
                            if (cfg.liveDepartmentStrategies) "On: a pair places real orders once it passes the promotion gate."
                            else "Off: Live uses only the agent and veto pipeline.",
                            color = TextSecondary, fontSize = 10.sp
                        )
                    }
                    Chip(if (cfg.liveDepartmentStrategies) "ON" else "OFF", cfg.liveDepartmentStrategies) {
                        DepartmentStore.update(cfg.copy(liveDepartmentStrategies = !cfg.liveDepartmentStrategies))
                    }
                }
            } else {
                Text("The bots rank every Bitget USDT perpetual. Up to ${cfg.maxScanner} Demo positions.", color = TextSecondary, fontSize = 11.sp)
            }
        }
    }
}

private fun price(v: Double): String = String.format(Locale.US, if (v >= 1000.0) "%.2f" else if (v >= 1.0) "%.4f" else "%.6f", v)

/** One open Demo position with its own close button. */
@Composable
fun OpenPositionCard(m: ManagedPosition) {
    val p = m.position
    val scope = rememberCoroutineScope()
    var closeNote by remember(p.id) { mutableStateOf<String?>(null) }
    val dayBot = DayTradingBotPersona.values().firstOrNull { m.strategyId?.contains(it.botId) == true }
    Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text("${p.symbol} • ${p.side} (${m.dept?.label ?: p.botName}${dayBot?.let { " · ${it.displayName}" } ?: ""})", color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp, modifier = Modifier.weight(1f))
                Text(String.format(Locale.US, "%+.4f USDT", p.unrealizedPnlUsd), color = if (p.unrealizedPnlUsd >= 0) BullCyan else BearRed, fontWeight = FontWeight.Bold, fontSize = 13.sp)
            }
            Text("Cap: $${String.format(Locale.US, "%.2f", p.allocatedCapitalUsd)} x${m.leverage} | Entry: ${price(p.entryPrice)} | Mark: ${price(p.currentPrice)}", color = TextSecondary, fontSize = 11.sp)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                val profitLock = EntryStopPolicy.isProfitLock(p.side, p.entryPrice, p.stopLossPrice)
                Text((if (profitLock) "Trailing profit SL: ${price(p.stopLossPrice)}" else "SL: none (trailing arms in profit)") + " | TP: ${price(p.takeProfitPrice)}", color = BullCyan, fontSize = 11.sp)
                Chip("Close", false) { scope.launch { closeNote = AutoTradeController.closePositionManually(p.id) } }
            }
            closeNote?.let { Text(it, color = BearRed, fontSize = 11.sp) }
        }
    }
}


/** Separate Day Trading squad roster, execution gate and forward-paper performance records. */
@Composable
fun DayTradingSquadCard() {
    val cfg = DepartmentStore.config
    val mode = TradingModeStore.current()
    val board = DeskRuntime.view.board
    // Read the observable report-list size so the card refreshes as real Demo/Live trades close.
    val reportRevision = AppGraph.hub.tradeReports.size
    val allReports = remember(reportRevision) { AppGraph.hub.fullJournal() }
    val styles = mapOf(
        DayTradingBotPersona.ATLAS to AgentStyle.TREND_FOLLOWING,
        DayTradingBotPersona.VEGA to AgentStyle.SMC,
        DayTradingBotPersona.VECTOR to AgentStyle.BREAKOUT,
        DayTradingBotPersona.LYRA to AgentStyle.SESSION,
        DayTradingBotPersona.SAGE to AgentStyle.PULLBACK
    )
    Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("DAY TRADING SQUAD • 5 BOTS", color = Color(0xFFF0B90B), fontSize = 12.sp, fontWeight = FontWeight.Bold)
            Text(
                if (!cfg.dayEnabled) "Department disabled"
                else if (!AutoTradeController.isRunning) "Auto-trader stopped • squad is ready but not scanning"
                else if (mode == TradingModeStore.LIVE && cfg.liveDaySquadEnabled) "Live gate ON • signals pass the shared Live risk and execution pipeline"
                else if (mode == TradingModeStore.LIVE) "Live gate OFF • Day squad cannot place Live orders"
                else "Demo scanning • Live eligibility is configured separately",
                color = if (mode == TradingModeStore.LIVE && cfg.liveDaySquadEnabled && cfg.dayEnabled) BullCyan else TextSecondary,
                fontSize = 10.sp
            )
            DayTradingBotPersona.values().forEach { bot ->
                val style = styles[bot]
                val record = board.firstOrNull { it.agent.style == style }
                val p = record?.performance
                val executed = allReports.filter { it.strategyId?.contains(bot.botId) == true }
                val wins = executed.count { it.pnlUsd > 0.0 }
                val netPct = executed.sumOf { it.pnlPct }
                val grossWins = executed.filter { it.pnlUsd > 0.0 }.sumOf { it.pnlUsd }
                val grossLoss = -executed.filter { it.pnlUsd < 0.0 }.sumOf { it.pnlUsd }
                val pf = if (grossLoss > 0.0) String.format(Locale.US, "%.2f", grossWins / grossLoss) else if (grossWins > 0.0) "∞" else "n/a"
                val demoTrades = executed.count { it.executionMode.equals("DEMO", true) }
                val liveTrades = executed.count { it.executionMode.equals("LIVE", true) }
                val liveOpen = OrderLedger.all().count { it.mode == TradingModeStore.LIVE && it.active && it.strategyId?.startsWith("DEPT:DAY:${bot.botId}") == true }
                val demoOpen = AutoTradeController.openPositions.count { it.strategyId?.contains(bot.botId) == true }
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text(bot.displayName, color = TextPrimary, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                        Text(
                            when {
                                !cfg.dayEnabled -> "OFF"
                                !AutoTradeController.isRunning -> "PAUSED"
                                mode == TradingModeStore.LIVE && !cfg.liveDaySquadEnabled -> "LIVE GATED"
                                mode == TradingModeStore.LIVE && liveOpen > 0 -> "LIVE OPEN $liveOpen"
                                mode == TradingModeStore.LIVE -> "LIVE SCANNING"
                                demoOpen > 0 -> "DEMO OPEN $demoOpen"
                                else -> "DEMO SCANNING"
                            },
                            color = if (mode == TradingModeStore.LIVE && cfg.liveDaySquadEnabled && cfg.dayEnabled) BullCyan else TextSecondary,
                            fontSize = 9.sp,
                            fontWeight = FontWeight.Bold
                        )
                    }
                    Text(bot.strategy, color = TextSecondary, fontSize = 10.sp)
                    Text(
                        "Risk: SL ≤ ${String.format(Locale.US, "%.2f", bot.maxStopPct)}% • min R:R ${String.format(Locale.US, "%.1f", bot.minRewardRisk)} • max ${bot.maxConcurrentPositions} open • daily cap ${bot.maxDailyLossR}R",
                        color = BullCyan, fontSize = 10.sp
                    )
                    Text(
                        if (executed.isEmpty()) "Execution record: no closed trades yet"
                        else "Execution: ${executed.size} closed • ${String.format(Locale.US, "%.1f", wins * 100.0 / executed.size)}% wins • PF $pf • net ${String.format(Locale.US, "%+.2f", netPct)}% • Demo $demoTrades / Live $liveTrades",
                        color = TextSecondary, fontSize = 9.sp
                    )
                    Text(
                        if (p == null) "Shadow research: collecting separate 5m paper data"
                        else "Shadow research (5m): ${p.trades} trades • ${String.format(Locale.US, "%.1f", p.winRatePct)}% wins • ${record?.agent?.status?.name ?: "UNPROVEN"}",
                        color = TextSecondary, fontSize = 9.sp
                    )
                }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("Day Trading squad on Live", color = TextPrimary, fontSize = 12.sp)
                    Text("Independent from the Scalping Live switch. Each bot keeps its own setup and stop/R:R policy.", color = TextSecondary, fontSize = 10.sp)
                }
                Chip(if (cfg.liveDaySquadEnabled) "ON" else "OFF", cfg.liveDaySquadEnabled) {
                    DepartmentStore.update(cfg.copy(liveDaySquadEnabled = !cfg.liveDaySquadEnabled))
                }
            }
        }
    }
}
