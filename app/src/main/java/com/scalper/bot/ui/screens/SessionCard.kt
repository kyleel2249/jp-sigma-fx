package com.scalper.bot.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.agents.LossQueue
import com.scalper.bot.trading.AutoTradeController
import com.scalper.bot.trading.SessionSchedule
import com.scalper.bot.trading.SessionStore
import com.scalper.bot.trading.TradingSession
import com.scalper.bot.ui.theme.BullCyan
import com.scalper.bot.ui.theme.CardDark
import com.scalper.bot.ui.theme.TextPrimary
import com.scalper.bot.ui.theme.TextSecondary
import kotlinx.coroutines.delay
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** Session clock, the sessions-only switch and what the study hour found. */
@Composable
fun SessionCard() {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) { while (true) { delay(15_000); now = System.currentTimeMillis() } }
    val status = SessionSchedule.status(now)
    val clock = remember { DateTimeFormatter.ofPattern("HH:mm") }
    fun local(ms: Long) = clock.format(Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault()))
    Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("Trading sessions", color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                    Text(if (SessionStore.sessionsOnly) status.label else "Session limit off: entries at any hour", color = BullCyan, fontSize = 11.sp)
                }
                Switch(checked = SessionStore.sessionsOnly, onCheckedChange = {
                    SessionStore.updateSessionsOnly(it)
                    AutoTradeController.log("[SESSION] Sessions-only trading " + if (it) "ON." else "OFF.")
                })
            }
            TradingSession.values().forEach { s ->
                val next = SessionSchedule.nextOpen(s, now)
                val open = SessionSchedule.isOpen(s, now)
                Text("${s.label}: ${if (open) "open now" else "opens ${local(next)}, study from ${local(next - SessionSchedule.STUDY_LEAD_MS)}"}", color = TextSecondary, fontSize = 10.sp)
            }
            Text("Losses queued for the Critic: ${LossQueue.size()}", color = TextSecondary, fontSize = 10.sp)
            SessionStore.opportunities.take(5).forEach { Text("${it.symbol}: ${it.note}", color = TextPrimary, fontSize = 10.sp) }
        }
    }
}
