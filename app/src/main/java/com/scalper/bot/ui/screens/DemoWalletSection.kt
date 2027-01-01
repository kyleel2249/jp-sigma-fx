package com.scalper.bot.ui.screens

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.data.DemoAssessmentSnapshot
import com.scalper.bot.data.DemoAssessmentStore
import com.scalper.bot.data.DemoWalletEdit
import com.scalper.bot.data.DemoWalletInput
import com.scalper.bot.ui.theme.CardDark
import com.scalper.bot.ui.theme.TextPrimary
import com.scalper.bot.ui.theme.TextSecondary
import kotlinx.coroutines.launch

private val Amber = Color(0xFFF0B90B)
private val Problem = Color(0xFFF6465D)

/** Demo equity and wallet figures with edit and reset controls. Nothing here can reach the Live account. */
@Composable
fun DemoWalletSection(snapshot: DemoAssessmentSnapshot) {
    var editing by rememberSaveable { mutableStateOf<DemoWalletEdit?>(null) }

    fun money(value: Double?): String = value?.let(DemoWalletInput::text) ?: "—"

    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text("Equity: ${money(snapshot.equityUsdt)} USDT", color = TextPrimary, fontSize = 18.sp, fontWeight = FontWeight.Bold)
        Text("Wallet: ${money(snapshot.balanceUsdt)} · Available: ${money(snapshot.availableUsdt)} USDT", color = TextPrimary, fontSize = 12.sp)
        Text(
            "Open P&L: ${money(snapshot.unrealisedPnlUsdt)} · Margin in use: ${money(snapshot.reservedMarginUsdt)} · Starting: ${money(snapshot.initialBalanceUsdt)}",
            color = TextSecondary, fontSize = 11.sp
        )
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
            TextButton(onClick = { editing = DemoWalletEdit.EQUITY }) { Text("Edit equity", color = Amber, fontSize = 12.sp) }
            TextButton(onClick = { editing = DemoWalletEdit.BALANCE }) { Text("Edit wallet", color = Amber, fontSize = 12.sp) }
            TextButton(onClick = { editing = DemoWalletEdit.RESET }) { Text("Reset", color = Problem, fontSize = 12.sp) }
        }
    }

    editing?.let { edit ->
        val initial = when (edit) {
            DemoWalletEdit.EQUITY -> snapshot.equityUsdt
            DemoWalletEdit.BALANCE -> snapshot.balanceUsdt
            DemoWalletEdit.RESET -> snapshot.initialBalanceUsdt
        }
        DemoWalletDialog(edit, initial?.takeIf { it >= DemoWalletInput.MIN_USDT }?.let(DemoWalletInput::text).orEmpty()) { editing = null }
    }
}

@Composable
private fun DemoWalletDialog(edit: DemoWalletEdit, initialText: String, onClose: () -> Unit) {
    var text by rememberSaveable(edit) { mutableStateOf(initialText) }
    var problem by remember(edit) { mutableStateOf<String?>(null) }
    var saving by remember(edit) { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val amount = DemoWalletInput.parse(text)

    AlertDialog(
        onDismissRequest = { if (!saving) onClose() },
        containerColor = CardDark,
        title = { Text(edit.title, color = TextPrimary, fontWeight = FontWeight.Bold) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(edit.help, color = TextSecondary, fontSize = 12.sp)
                OutlinedTextField(
                    value = text,
                    onValueChange = { text = it; problem = null },
                    label = { Text("Amount (USDT)") },
                    singleLine = true,
                    enabled = !saving,
                    isError = text.isNotBlank() && amount == null,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    modifier = Modifier.fillMaxWidth()
                )
                Row(Modifier.horizontalScroll(rememberScrollState())) {
                    DemoWalletInput.PRESETS.forEach { preset ->
                        TextButton(enabled = !saving, onClick = { text = DemoWalletInput.text(preset); problem = null }) {
                            Text("%,d".format(preset.toLong()), color = Amber, fontSize = 12.sp)
                        }
                    }
                }
                if (text.isNotBlank() && amount == null) Text(DemoWalletInput.failure("demo_amount_invalid", 422, Double.NaN), color = Problem, fontSize = 11.sp)
                problem?.let { Text(it, color = Problem, fontSize = 11.sp) }
            }
        },
        confirmButton = {
            TextButton(
                enabled = amount != null && !saving,
                onClick = {
                    saving = true
                    scope.launch {
                        val failure = DemoAssessmentStore.changeWallet(edit, amount)
                        saving = false
                        if (failure == null) onClose() else problem = failure
                    }
                }
            ) { Text(if (saving) "Saving…" else if (edit == DemoWalletEdit.RESET) "Reset" else "Save", color = if (edit == DemoWalletEdit.RESET) Problem else Amber) }
        },
        dismissButton = { TextButton(enabled = !saving, onClick = onClose) { Text("Cancel", color = TextSecondary) } }
    )
}
