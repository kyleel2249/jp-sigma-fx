package com.scalper.bot.ui.screens

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
            TextButton(enabled = !saving, onClick = { confirm = true }) { Text("Reset history", color = Color(0xFFF6465D), fontSize = 12.sp) }
            if (snapshot.historyCleared) {
                TextButton(enabled = !saving, onClick = { send(restore = true) }) { Text("Restore history", color = Color(0xFFF0B90B), fontSize = 12.sp) }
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
            confirmButton = { TextButton(onClick = { confirm = false; send(restore = false) }) { Text("Reset history", color = Color(0xFFF6465D)) } },
            dismissButton = { TextButton(onClick = { confirm = false }) { Text("Cancel", color = TextSecondary) } }
        )
    }
}
