package com.scalper.bot.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.trading.ManagedPosition
import com.scalper.bot.trading.PairNet
import com.scalper.bot.trading.TakeProfitLadder
import com.scalper.bot.ui.theme.BearRed
import com.scalper.bot.ui.theme.BullCyan
import com.scalper.bot.ui.theme.CardDark
import com.scalper.bot.ui.theme.TextPrimary
import com.scalper.bot.ui.theme.TextSecondary
import java.util.Locale

/**
 * Compact open-position card. Fee and TP values are explicitly estimates for the paper position model;
 * broker-reported fills/commissions must replace them when an exchange position feed is available.
 */
@Composable
internal fun ForexOpenPositionCard(managed: ManagedPosition, pairNet: PairNet? = null) {
    val p = managed.position
    val initialNotional = managed.initialCapitalUsd * managed.leverage
    val remainingNotional = managed.notionalUsd
    val estimatedTotalCosts = initialNotional * TakeProfitLadder.ROUND_TRIP_PCT / 100.0
    val remainingTpGross = remainingNotional * managed.tpPercent / 100.0
    val projectedNetAtFinalTp = managed.bankedUsd + remainingTpGross - estimatedTotalCosts
    val pnlColor = if (p.unrealizedPnlUsd >= 0.0) BullCyan else BearRed
    Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text("${p.symbol} ${p.side}", color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                Text(String.format(Locale.US, "%+.4f USD", p.unrealizedPnlUsd), color = pnlColor, fontWeight = FontWeight.Bold, fontSize = 12.sp)
            }
            Text("${p.broker} • ${managed.leverage}x • Entry ${String.format(Locale.US, "%.5f", p.entryPrice)} • Mark ${String.format(Locale.US, "%.5f", p.currentPrice)}",
                color = TextSecondary, fontSize = 10.sp)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text("Est. fees + execution/funding costs", color = TextSecondary, fontSize = 10.sp)
                Text(String.format(Locale.US, "%.4f USD", estimatedTotalCosts), color = TextPrimary, fontSize = 10.sp, fontWeight = FontWeight.SemiBold)
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text("Closed net on this pair, after fees + funding", color = TextSecondary, fontSize = 10.sp)
                Text(
                    pairNet?.let { String.format(Locale.US, "%+.4f USD (%d trades)", it.net, it.trades) } ?: "No closed trades yet",
                    color = if (pairNet == null) TextSecondary else if (pairNet.net >= 0.0) BullCyan else BearRed,
                    fontSize = 10.sp, fontWeight = FontWeight.SemiBold
                )
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text("TP target", color = TextSecondary, fontSize = 10.sp)
                Text(String.format(Locale.US, "%.3f%%", managed.tpPercent), color = BullCyan, fontSize = 10.sp, fontWeight = FontWeight.SemiBold)
            }
            if (managed.tpLevel > 0 || managed.bankedUsd > 0.0) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text("TP${managed.tpLevel} profit already booked", color = TextSecondary, fontSize = 10.sp)
                    Text(String.format(Locale.US, "%+.4f USD", managed.bankedUsd), color = BullCyan, fontSize = 10.sp, fontWeight = FontWeight.SemiBold)
                }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text("Projected net profit at final TP", color = TextPrimary, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                Text(String.format(Locale.US, "%+.4f USD", projectedNetAtFinalTp), color = if (projectedNetAtFinalTp >= 0.0) BullCyan else BearRed,
                    fontSize = 11.sp, fontWeight = FontWeight.Bold)
            }
            Text("Estimates include the app's fee, spread, slippage and funding buffers; actual broker charges may differ.",
                color = TextSecondary, fontSize = 9.sp)
        }
    }
}

/** Fee and target estimate for a confirmed Live order tracked by the local execution ledger. */
@Composable
internal fun LivePositionFeeCard(entry: com.scalper.bot.trading.LedgerEntry) {
    val fee = entry.notionalUsd * TakeProfitLadder.ROUND_TRIP_PCT / 100.0
    val grossAtTp = entry.notionalUsd * entry.tpPercent / 100.0
    val netAtTp = grossAtTp - fee
    Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text("${entry.symbol} ${entry.side}", color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                Text("LIVE • CONFIRMED", color = BullCyan, fontWeight = FontWeight.Bold, fontSize = 10.sp)
            }
            Text("${entry.exchange.uppercase(Locale.US)} • ${entry.leverage}x • Notional ${String.format(Locale.US, "%.2f USD", entry.notionalUsd)}",
                color = TextSecondary, fontSize = 10.sp)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text("Est. fees + execution/funding costs", color = TextSecondary, fontSize = 10.sp)
                Text(String.format(Locale.US, "%.4f USD", fee), color = TextPrimary, fontSize = 10.sp, fontWeight = FontWeight.SemiBold)
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text("Projected net at TP", color = TextPrimary, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                Text(String.format(Locale.US, "%+.4f USD", netAtTp), color = if (netAtTp >= 0.0) BullCyan else BearRed,
                    fontSize = 11.sp, fontWeight = FontWeight.Bold)
            }
            Text("Estimate only; exchange-confirmed fees, funding, current mark P&L and TP fill status are not returned by this order-ledger record.",
                color = TextSecondary, fontSize = 9.sp)
        }
    }
}
