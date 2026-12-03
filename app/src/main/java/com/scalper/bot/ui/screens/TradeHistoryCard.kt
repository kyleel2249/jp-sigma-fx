package com.scalper.bot.ui.screens

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import com.scalper.bot.AppGraph
import com.scalper.bot.history.ExportFormat
import com.scalper.bot.history.ExportKind
import com.scalper.bot.history.ExportRange
import com.scalper.bot.history.ReportFormat
import com.scalper.bot.history.TradeHistory
import com.scalper.bot.trading.OrderLedger
import com.scalper.bot.ui.theme.BullCyan
import com.scalper.bot.ui.theme.CardDark
import com.scalper.bot.ui.theme.TextPrimary
import com.scalper.bot.ui.theme.TextSecondary
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.io.OutputStream
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale

private fun writeExport(out: OutputStream, kind: ExportKind, format: ExportFormat, range: ExportRange) {
    TradeHistory.export(out, kind, format, range, journal = {
        val zone = ZoneId.systemDefault()
        val from = range.days?.let { LocalDate.now(zone).minusDays(it - 1).atStartOfDay(zone).toInstant().toEpochMilli() } ?: Long.MIN_VALUE
        val orders = OrderLedger.history().filter { it.createdAt >= from }.map {
            "${ReportFormat.time(it.createdAt, zone)}  ${it.mode.uppercase(Locale.US)} ${it.exchange} ${it.symbol} ${it.side} " +
                "capital=${it.capitalUsd} leverage=${it.leverage} state=${it.state} id=${it.exchangeOrderId ?: it.clientOrderId} ${it.note}"
        }
        AppGraph.hub.fullJournal() to orders
    })
}

private fun fileName(kind: ExportKind, format: ExportFormat) = "jp-sigma-${kind.slug}-${LocalDate.now()}.${format.extension}"

/** Download or share the permanent trade logs and trade journal as TXT or PDF. */
@Composable
fun TradeHistoryCard() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var range by rememberSaveable { mutableStateOf(ExportRange.ALL) }
    var pending by rememberSaveable { mutableStateOf<Pair<ExportKind, ExportFormat>?>(null) }
    var status by remember { mutableStateOf("") }

    fun save(uri: Uri?) {
        val request = pending
        pending = null
        if (uri == null || request == null) return
        status = "Saving..."
        scope.launch {
            status = try {
                withContext(Dispatchers.IO) {
                    val out = context.contentResolver.openOutputStream(uri, "wt") ?: error("The chosen location cannot be written")
                    out.use { writeExport(it, request.first, request.second, range) }
                }
                "Saved ${request.first.label.lowercase(Locale.US)} (${request.second.extension.uppercase(Locale.US)})."
            } catch (e: Exception) { "Download failed: ${e.message ?: e.javaClass.simpleName}" }
        }
    }
    val txt = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(ExportFormat.TXT.mime)) { save(it) }
    val pdf = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(ExportFormat.PDF.mime)) { save(it) }

    Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text("History and downloads (logs, journal, ledger)", color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp)
            Text(String.format(Locale.US, "Logs are kept on this phone (%.2f MB so far).", TradeHistory.sizeBytes() / 1_048_576.0), color = TextSecondary, fontSize = 10.sp)
            Row {
                ExportRange.values().forEach { r ->
                    TextButton(onClick = { range = r }) {
                        Text(r.label, color = if (r == range) BullCyan else TextSecondary, fontSize = 11.sp, fontWeight = if (r == range) FontWeight.Bold else FontWeight.Normal)
                    }
                }
            }
            ExportKind.values().forEach { kind ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(kind.label, color = TextPrimary, fontSize = 12.sp, modifier = Modifier.weight(1f))
                    ExportFormat.values().forEach { format ->
                        TextButton(onClick = {
                            pending = kind to format
                            try { (if (format == ExportFormat.PDF) pdf else txt).launch(fileName(kind, format)) }
                            catch (e: Exception) { pending = null; status = "No file picker available; use Share instead." }
                        }) { Text(format.extension.uppercase(Locale.US), color = BullCyan, fontSize = 11.sp) }
                    }
                    TextButton(onClick = { share(context, scope, kind, range) { status = it } }) { Text("Share PDF", color = BullCyan, fontSize = 11.sp) }
                }
            }
            if (status.isNotBlank()) Text(status, color = TextSecondary, fontSize = 10.sp)
            SessionReportList()
        }
    }
}

private fun share(context: Context, scope: CoroutineScope, kind: ExportKind, range: ExportRange, report: (String) -> Unit) {
    report("Preparing...")
    scope.launch {
        try {
            val file = withContext(Dispatchers.IO) {
                val dir = File(context.cacheDir, "exports").apply { mkdirs() }
                File(dir, fileName(kind, ExportFormat.PDF)).also { f -> f.outputStream().use { writeExport(it, kind, ExportFormat.PDF, range) } }
            }
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
            val send = Intent(Intent.ACTION_SEND).setType(ExportFormat.PDF.mime).putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            context.startActivity(Intent.createChooser(send, kind.label))
            report("")
        } catch (e: Exception) { report("Share failed: ${e.message ?: e.javaClass.simpleName}") }
    }
}
