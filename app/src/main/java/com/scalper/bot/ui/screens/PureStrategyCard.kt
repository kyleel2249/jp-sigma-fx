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
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.data.TradingModeStore
import com.scalper.bot.trading.AutoTradeController
import com.scalper.bot.trading.PureStrategyStore
import com.scalper.bot.trading.Score
import com.scalper.bot.ui.theme.BearRed
import com.scalper.bot.ui.theme.BullCyan
import com.scalper.bot.ui.theme.CardDark
import com.scalper.bot.ui.theme.TextPrimary
import com.scalper.bot.ui.theme.TextSecondary
import java.util.Locale

/** Demo-only switch for the Pure Strategy Test, with its scoreboard. */
@Composable
fun PureStrategyCard(canChange: Boolean) {
    val enabled = PureStrategyStore.enabled
    val stats = PureStrategyStore.stats
    Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("Pure Strategy Test (Demo)", color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                    Text(
                        if (enabled) "RISK GATEWAY OFF • strategies and indicators decide" else "Risk gateway and veto layers on",
                        color = if (enabled) BearRed else TextSecondary, fontSize = 10.sp
                    )
                }
                Switch(checked = enabled, enabled = canChange, onCheckedChange = {
                    PureStrategyStore.updateEnabled(it)
                    AutoTradeController.log("[PURE STRATEGY TEST] " + if (it) "ON: risk gateway deactivated for Demo." else "OFF: Demo risk gateway restored.")
                })
            }
            val pf = stats.profitFactor?.let { String.format(Locale.US, "%.2f", it) } ?: "n/a"
            Text("Trades ${line(stats.total)} • profit factor $pf", color = TextPrimary, fontSize = 11.sp)
            Text(
                String.format(Locale.US, "Max drawdown %.2f • est. fees %.2f • liquidations %d", stats.maxDrawdownUsd, stats.feesUsd, stats.liquidations),
                color = TextSecondary, fontSize = 10.sp
            )
            stats.byBot.entries.sortedByDescending { it.value.netUsd }.forEach { (bot, score) ->
                Text("$bot: ${line(score)}", color = if (score.netUsd >= 0.0) BullCyan else BearRed, fontSize = 10.sp)
            }
            if (stats.byStrategy.isNotEmpty()) Text("By strategy (each trade counts for every strategy that voted for it)", color = TextSecondary, fontSize = 9.sp)
            stats.byStrategy.entries.sortedByDescending { it.value.netUsd }.forEach { (id, score) ->
                Text("$id: ${line(score)}", color = TextSecondary, fontSize = 9.sp)
            }
            TextButton(enabled = canChange, onClick = {
                PureStrategyStore.resetStats()
                TradingModeStore.resetDemoBalance()
                AutoTradeController.log("[PURE STRATEGY TEST] Scoreboard cleared and Demo equity reset to 1000 USDT.")
            }) { Text("Reset test (stats and Demo equity)", color = BullCyan, fontSize = 11.sp) }
        }
    }
}

private fun line(s: Score): String = String.format(Locale.US, "%d • win %.1f%% • net %+.2f USDT", s.trades, s.winRatePct, s.netUsd)
