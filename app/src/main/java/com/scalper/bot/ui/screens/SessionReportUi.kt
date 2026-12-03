package com.scalper.bot.ui.screens

import android.content.Context
import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import com.scalper.bot.trading.SessionReportCenter
import com.scalper.bot.ui.theme.BullCyan
import com.scalper.bot.ui.theme.TextPrimary
import com.scalper.bot.ui.theme.TextSecondary
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Returns a function that asks where to save a stored report and copies it there. */
@Composable
private fun rememberReportSaver(onResult: (name: String, ok: Boolean, message: String) -> Unit): (String) -> Unit {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var wanted by rememberSaveable { mutableStateOf("") }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/pdf")) { uri ->
        val name = wanted
        if (uri != null && name.isNotEmpty()) scope.launch {
            try {
                withContext(Dispatchers.IO) {
                    val source = SessionReportCenter.file(name) ?: error("The report is no longer on this phone")
                    val out = context.contentResolver.openOutputStream(uri, "wt") ?: error("The chosen location cannot be written")
                    out.use { o -> source.inputStream().use { it.copyTo(o) } }
                }
                onResult(name, true, "Report saved.")
            } catch (e: Exception) { onResult(name, false, "Download failed: ${e.message ?: e.javaClass.simpleName}") }
        }
    }
    return { name ->
        wanted = name
        try { launcher.launch(name) } catch (e: Exception) { onResult(name, false, "No file picker available; use Share instead.") }
    }
}

private fun shareReport(context: Context, name: String): String = try {
    val file = SessionReportCenter.file(name) ?: error("The report is no longer on this phone")
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
    val send = Intent(Intent.ACTION_SEND).setType("application/pdf").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    context.startActivity(Intent.createChooser(send, "Session report"))
    ""
} catch (e: Exception) { "Share failed: ${e.message ?: e.javaClass.simpleName}" }

/** Pop-up shown over any screen while a new session report is waiting. */
@Composable
fun SessionReportPopup() {
    val context = LocalContext.current
    var status by remember { mutableStateOf("") }
    val save = rememberReportSaver { name, ok, message ->
        status = if (ok) "" else message
        if (ok) SessionReportCenter.dismiss(name)
    }
    val name = SessionReportCenter.pending.firstOrNull() ?: return
    AlertDialog(
        onDismissRequest = { SessionReportCenter.dismiss(name) },
        title = { Text("Session report ready") },
        text = {
            Column {
                Text(SessionReportCenter.title(name))
                Text("Full PDF: results, every trade and its strategies, Critic rewrites, discarded and new ideas.", fontSize = 12.sp)
                if (SessionReportCenter.pending.size > 1) Text("${SessionReportCenter.pending.size - 1} more waiting.", fontSize = 12.sp)
                if (status.isNotEmpty()) Text(status, fontSize = 12.sp)
            }
        },
        confirmButton = { TextButton(onClick = { save(name) }) { Text("Download PDF") } },
        dismissButton = {
            Row {
                TextButton(onClick = { status = shareReport(context, name) }) { Text("Share") }
                TextButton(onClick = { SessionReportCenter.dismiss(name) }) { Text("Later") }
            }
        }
    )
}

/** Earlier session reports, for downloading again at any time. */
@Composable
fun SessionReportList() {
    val context = LocalContext.current
    var status by remember { mutableStateOf("") }
    val save = rememberReportSaver { name, ok, message ->
        status = message
        if (ok) SessionReportCenter.dismiss(name)
    }
    Column {
        Text("Session reports (PDF)", color = TextPrimary, fontSize = 12.sp)
        if (SessionReportCenter.reports.isEmpty()) Text("The first report appears when a session with activity ends.", color = TextSecondary, fontSize = 10.sp)
        SessionReportCenter.reports.take(30).forEach { name ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(SessionReportCenter.title(name), color = TextSecondary, fontSize = 10.sp, modifier = Modifier.weight(1f))
                TextButton(onClick = { save(name) }) { Text("Download", color = BullCyan, fontSize = 11.sp) }
                TextButton(onClick = { status = shareReport(context, name) }) { Text("Share", color = BullCyan, fontSize = 11.sp) }
            }
        }
        if (status.isNotBlank()) Text(status, color = TextSecondary, fontSize = 10.sp)
    }
}
