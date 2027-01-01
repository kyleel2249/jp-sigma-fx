package com.scalper.bot.ui.screens

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.sp
import com.scalper.bot.data.DemoAssessmentSnapshot
import com.scalper.bot.data.DemoAssessmentStore
import com.scalper.bot.ui.theme.CardDark
import com.scalper.bot.ui.theme.TextPrimary
import com.scalper.bot.ui.theme.TextSecondary
import kotlinx.coroutines.launch

/** Reset and restore for the Demo history. Live history is not affected. */
@Composable
fun DemoHistoryControls(snapshot: DemoAssessmentSnapshot) {
    var confirm by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    fun send(restore: Boolean) {
        saving = true
        problem = null
        scope.launch {
            try {
                problem = DemoAssessmentStore.resetHistory(restore)
            } finally {
                saving = false
            }
        }
    }

    Column {
        Row {
            ColorTextButton(Tone.DANGER, enabled = !saving, onClick = { confirm = true }) { Text("Reset history", fontSize = 12.sp) }
            if (snapshot.historyCleared) {
                ColorTextButton(Tone.GO, enabled = !saving, onClick = { send(restore = true) }) { Text("Restore history", fontSize = 12.sp) }
            }
        }
        problem?.let { Text(it, color = Color(0xFFF6465D), fontSize = 11.sp) }
    }

    if (confirm) {
        AlertDialog(
            onDismissRequest = { confirm = false },
            containerColor = CardDark,
            title = { Text("Reset Demo history?", color = TextPrimary) },
            text = { Text("Past Demo trades, orders and fills are cleared from view and reports. Open positions and the wallet stay. You can restore the history later. Live is not affected.", color = TextSecondary, fontSize = 12.sp) },
            confirmButton = { ColorTextButton(Tone.DANGER, onClick = { confirm = false; send(restore = false) }) { Text("Reset history") } },
            dismissButton = { ColorTextButton(Tone.PLAIN, onClick = { confirm = false }) { Text("Cancel") } }
        )
    }
}
