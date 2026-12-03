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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.trading.AutoTradeController
import com.scalper.bot.trading.DepartmentStore
import com.scalper.bot.trading.ManagedPosition
import com.scalper.bot.trading.PairUniverse
import com.scalper.bot.trading.TradingDept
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
                        Text(dept.pairs.joinToString(" · ") { it.removeSuffix("USDT") }, color = BullCyan, fontSize = 11.sp)
                        Text(dept.focus, color = TextSecondary, fontSize = 10.sp)
                    }
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Department strategies on Live", color = TextPrimary, fontSize = 12.sp)
                        Text(
                            if (cfg.liveDepartmentStrategies) "Real orders may be placed by these untested strategies."
                            else "Off: Live trades these pairs only through the full agent and veto pipeline.",
                            color = if (cfg.liveDepartmentStrategies) BearRed else TextSecondary, fontSize = 10.sp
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
    Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text("${p.symbol} • ${p.side} (${m.dept?.label ?: p.botName})", color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp, modifier = Modifier.weight(1f))
                Text(String.format(Locale.US, "%+.4f USDT", p.unrealizedPnlUsd), color = if (p.unrealizedPnlUsd >= 0) BullCyan else BearRed, fontWeight = FontWeight.Bold, fontSize = 13.sp)
            }
            Text("Cap: $${String.format(Locale.US, "%.2f", p.allocatedCapitalUsd)} x${m.leverage} | Entry: ${price(p.entryPrice)} | Mark: ${price(p.currentPrice)}", color = TextSecondary, fontSize = 11.sp)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text("SL: ${price(p.stopLossPrice)} | TP: ${price(p.takeProfitPrice)}", color = BullCyan, fontSize = 11.sp)
                Chip("Close", false) { AutoTradeController.closePositionManually(p.id) }
            }
        }
    }
}
