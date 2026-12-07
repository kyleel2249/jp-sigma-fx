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
import com.scalper.bot.trading.GoldAgent
import com.scalper.bot.trading.GoldStore
import com.scalper.bot.ui.theme.BullCyan
import com.scalper.bot.ui.theme.CardDark
import com.scalper.bot.ui.theme.SurfacePill
import com.scalper.bot.ui.theme.TextPrimary
import com.scalper.bot.ui.theme.TextSecondary

@Composable
private fun Toggle(on: Boolean, label: String, onClick: () -> Unit) {
    Surface(color = SurfacePill, shape = RoundedCornerShape(6.dp), modifier = Modifier.clickable(role = Role.Switch, onClickLabel = label) { onClick() }) {
        Text(if (on) "ON" else "OFF", color = if (on) BullCyan else TextSecondary, fontSize = 11.sp, fontWeight = FontWeight.Bold,
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp))
    }
}

@Composable
private fun SwitchRow(title: String, detail: String, on: Boolean, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(title, color = TextPrimary, fontSize = 12.sp, fontWeight = FontWeight.Bold)
            Text(detail, color = TextSecondary, fontSize = 10.sp)
        }
        Toggle(on, title, onClick)
    }
}

/** Switches and live status for the Gold break-and-retest agents inside the trading universe. */
@Composable
fun GoldCard() {
    com.scalper.bot.trading.PairStore.selection // recompose when the pair selection changes
    Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("GOLD BREAK & RETEST AGENTS", color = Color(0xFFF0B90B), fontSize = 12.sp, fontWeight = FontWeight.Bold)
            SwitchRow("Gold agents (Demo and Live)", "15m impulse → zone → close outside → retest → rejection, filtered by the 1h trend.", GoldStore.enabled) {
                GoldStore.setEnabledAll(!GoldStore.enabled)
            }
            if (!GoldStore.enabled) return@Column
            val demo = com.scalper.bot.data.TradingModeStore.current() == com.scalper.bot.data.TradingModeStore.DEMO
            val tradable = GoldAgent.values().filter { com.scalper.bot.trading.TradingUniverse.allowsGold(it.contract, demo) }
            if (demo) Text("Demo: every gold agent paper trades the Bitget XAUTUSDT contract even if it is not ticked in Pairs to trade. Currency rates come from the approved data providers. Press Start on Auto.", color = TextSecondary, fontSize = 10.sp)
            tradable.forEach { a ->
                val target = when {
                    a.spot -> "spot gold; orders ${a.contract}"
                    a.isCross -> "synthetic cross; proxy order on ${a.contract}"
                    else -> "orders ${a.contract}"
                }
                SwitchRow("${a.symbol} • $target", GoldStore.status[a] ?: "Waiting for Auto to run.", GoldStore.agentOn(a)) { GoldStore.toggle(a) }
            }
            if (tradable.any { it.isCross }) {
                SwitchRow("Cross-agent proxy orders",
                    "XAUAUD, XAUEUR and XAUJPY signals order XAUTUSDT (gold in USD), which does not carry the currency leg. Off: signals only.",
                    GoldStore.crossProxyOrders) { GoldStore.setCrossProxy(!GoldStore.crossProxyOrders) }
            }
        }
    }
}
