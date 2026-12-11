package com.scalper.bot.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.data.AutoRefill
import com.scalper.bot.data.DemoEntryKind
import com.scalper.bot.data.DemoWallet
import com.scalper.bot.data.TradingModeStore
import com.scalper.bot.trading.AutoTradeController
import com.scalper.bot.trading.LiquidationRisk
import com.scalper.bot.ui.theme.*
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

enum class DemoMove { REFILL, WITHDRAW }

private fun usd(v: Double): String = String.format(Locale.US, "%,.2f", v)
private fun signed(v: Double): String = String.format(Locale.US, "%+,.2f", v)
private fun parseAmount(text: String): Double = text.trim().replace(",", "").toDoubleOrNull() ?: Double.NaN

/** Tappable "Refill" link that opens the refill dialog; shown next to Demo balances. */
@Composable
fun DemoRefillLink() {
    var open by remember { mutableStateOf(false) }
    Text("Refill Demo funds", color = BullCyan, fontSize = 12.sp, fontWeight = FontWeight.SemiBold,
        modifier = Modifier.clickable { open = true }.padding(vertical = 6.dp))
    if (open) DemoMoveDialog(DemoMove.REFILL) { open = false }
}

@Composable
fun DemoMoveDialog(move: DemoMove, onClose: () -> Unit) {
    var text by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    val wallet = TradingModeStore.demoWallet()
    val title = if (move == DemoMove.REFILL) "Refill Demo funds" else "Withdraw Demo funds"
    fun apply(amount: Double) {
        error = if (move == DemoMove.REFILL) AutoTradeController.refillDemo(amount) else AutoTradeController.withdrawDemo(amount)
        if (error == null) onClose()
    }
    AlertDialog(
        onDismissRequest = onClose,
        containerColor = CardDark,
        title = { Text(title, color = TextPrimary, fontWeight = FontWeight.Bold) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("Paper money only. Your Bitget account is not touched.", color = TextSecondary, fontSize = 12.sp)
                Text(
                    if (move == DemoMove.REFILL) "Balance ${usd(wallet.balanceUsd)} USDT" else "Free ${usd(wallet.availableUsd(AutoTradeController.demoLockedUsd))} USDT",
                    color = TextPrimary, fontSize = 13.sp
                )
                if (move == DemoMove.REFILL) {
                    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        DemoWallet.PRESETS_USD.forEach { preset ->
                            TextButton(onClick = { apply(preset) }, contentPadding = PaddingValues(horizontal = 8.dp)) {
                                Text("+${preset.toInt()}", color = BullCyan, fontSize = 13.sp)
                            }
                        }
                    }
                }
                OutlinedTextField(
                    value = text, onValueChange = { text = it; error = null }, singleLine = true,
                    label = { Text("Amount (USDT)") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    modifier = Modifier.fillMaxWidth()
                )
                error?.let { Text(it, color = BearRed, fontSize = 12.sp) }
            }
        },
        confirmButton = {
            Button(onClick = { apply(parseAmount(text)) }, enabled = text.isNotBlank(),
                colors = ButtonDefaults.buttonColors(containerColor = BullCyan, contentColor = BgBlack)) {
                Text(if (move == DemoMove.REFILL) "Refill" else "Withdraw", fontWeight = FontWeight.Bold)
            }
        },
        dismissButton = { TextButton(onClick = onClose) { Text("Cancel", color = TextSecondary) } }
    )
}

/** The Demo account's own assets: money, open paper positions and the movement history. */
@Composable
fun DemoAssetsPanel(hide: Boolean, onToggleHide: () -> Unit, onOpenTradeTab: () -> Unit) {
    val wallet = TradingModeStore.demoWallet()
    val positions = AutoTradeController.openPositions
    val locked = AutoTradeController.demoLockedUsd
    val unrealized = positions.sumOf { it.position.unrealizedPnlUsd }
    var move by remember { mutableStateOf<DemoMove?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    var confirmReset by remember { mutableStateOf(false) }
    var target by remember { mutableStateOf(wallet.auto.targetUsd.toLong().toString()) }
    fun money(v: Double) = if (hide) "****" else usd(v)
    fun pnl(v: Double) = if (hide) "****" else signed(v)

    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(if (hide) "Demo equity (hidden, tap to show)" else "Demo equity (tap to hide)", color = TextSecondary, fontSize = 13.sp,
                modifier = Modifier.clickable { onToggleHide() })
            Text("${money(wallet.equityUsd(unrealized))} USDT", color = TextPrimary, fontSize = 30.sp, fontWeight = FontWeight.Bold)
            Text("Paper money owned by this app. Separate from your Bitget account.", color = TextSecondary, fontSize = 12.sp)
        }

        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Button(onClick = { move = DemoMove.REFILL }, shape = RoundedCornerShape(22.dp), modifier = Modifier.weight(1f),
                colors = ButtonDefaults.buttonColors(containerColor = BullCyan, contentColor = BgBlack)) { Text("Refill", fontWeight = FontWeight.Bold) }
            Button(onClick = { move = DemoMove.WITHDRAW }, shape = RoundedCornerShape(22.dp), modifier = Modifier.weight(1f),
                colors = ButtonDefaults.buttonColors(containerColor = SurfacePill, contentColor = TextPrimary)) { Text("Withdraw") }
            Button(onClick = { confirmReset = true }, shape = RoundedCornerShape(22.dp), modifier = Modifier.weight(1f),
                colors = ButtonDefaults.buttonColors(containerColor = SurfacePill, contentColor = TextPrimary)) { Text("Reset") }
        }
        notice?.let { Text(it, color = BearRed, fontSize = 12.sp) }

        DemoCard {
            DemoRow("Wallet balance", "${money(wallet.balanceUsd)} USDT")
            DemoRow("Free for new trades", "${money(wallet.availableUsd(locked))} USDT")
            DemoRow("Margin in open trades", "${money(locked)} USDT")
            DemoRow("Unrealised PnL", "${pnl(unrealized)} USDT")
            DemoRow("Realised trading PnL", "${pnl(wallet.realizedUsd)} USDT")
            DemoRow("Funds added", "${money(wallet.depositedUsd)} USDT")
            DemoRow("Funds withdrawn", "${money(wallet.withdrawnUsd)} USDT")
            if (wallet.writtenOffUsd > 0.0) DemoRow("Losses beyond an empty wallet", "${money(wallet.writtenOffUsd)} USDT")
        }

        DemoCard {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("Auto refill", color = TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                    Text("When free funds cannot cover the next Demo trade, top them up. Every top-up is listed below and never counted as profit.", color = TextSecondary, fontSize = 11.sp)
                }
                Switch(checked = wallet.auto.enabled, onCheckedChange = { TradingModeStore.setDemoAutoRefill(AutoRefill(it, wallet.auto.targetUsd)) })
            }
            OutlinedTextField(
                value = target,
                onValueChange = { next ->
                    target = next
                    val v = parseAmount(next)
                    if (v >= DemoWallet.MIN_TARGET_USD && v <= DemoWallet.MAX_REFILL_USD) TradingModeStore.setDemoAutoRefill(AutoRefill(wallet.auto.enabled, v))
                },
                singleLine = true, label = { Text("Top free funds up to (USDT, ${DemoWallet.MIN_TARGET_USD.toInt()} or more)") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.fillMaxWidth()
            )
        }

        Text("Demo positions", color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 16.sp)
        if (positions.isEmpty()) Text("No open Demo positions.", color = TextSecondary, fontSize = 12.sp)
        positions.forEach { m ->
            val p = m.position
            Row(modifier = Modifier.fillMaxWidth().clickable { onOpenTradeTab() }, horizontalArrangement = Arrangement.SpaceBetween) {
                Column {
                    Text(p.symbol, color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                    Text("${p.side} • ${m.leverage}x • margin ${money(p.allocatedCapitalUsd)}", color = TextSecondary, fontSize = 11.sp)
                    LiquidationRisk.view(p.side, p.entryPrice, p.currentPrice, m.leverage)?.let { v ->
                        Text("Liquidation ${LiquidationRisk.describe(v)}", color = if (v.level == LiquidationRisk.Level.SAFE) TextSecondary else BearRed, fontSize = 10.sp)
                    }
                }
                Text("${pnl(p.unrealizedPnlUsd)} USDT", color = if (p.unrealizedPnlUsd >= 0.0) BullCyan else BearRed, fontSize = 13.sp)
            }
        }

        Text("Funding history", color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 16.sp)
        if (wallet.entries.isEmpty()) Text("No refills or withdrawals yet.", color = TextSecondary, fontSize = 12.sp)
        val stamp = remember { SimpleDateFormat("d MMM HH:mm", Locale.US) }
        wallet.entries.take(15).forEach { e ->
            val sign = when (e.kind) { DemoEntryKind.WITHDRAW -> "-"; DemoEntryKind.RESET -> "= "; else -> "+" }
            DemoRow("${e.kind.label} • ${stamp.format(Date(e.atMs))}", "$sign${money(e.amountUsd)} → ${money(e.balanceAfterUsd)}")
        }
    }

    move?.let { DemoMoveDialog(it) { move = null } }
    if (confirmReset) {
        AlertDialog(
            onDismissRequest = { confirmReset = false },
            containerColor = CardDark,
            title = { Text("Reset Demo wallet?", color = TextPrimary, fontWeight = FontWeight.Bold) },
            text = { Text("The balance returns to ${DemoWallet.START_USD.toInt()} USDT and the money totals restart. Trade history is kept.", color = TextSecondary, fontSize = 12.sp) },
            confirmButton = { TextButton(onClick = { confirmReset = false; notice = AutoTradeController.resetDemoWallet() }) { Text("Reset", color = BearRed) } },
            dismissButton = { TextButton(onClick = { confirmReset = false }) { Text("Cancel", color = TextSecondary) } }
        )
    }
}

@Composable
private fun DemoCard(content: @Composable ColumnScope.() -> Unit) {
    Surface(color = CardDark, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp), content = content)
    }
}

@Composable
private fun DemoRow(title: String, value: String) {
    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        Text(title, color = TextSecondary, fontSize = 12.sp, modifier = Modifier.weight(1f))
        Text(value, color = TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 12.sp)
    }
}
