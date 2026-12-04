package com.scalper.bot.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.trading.BackendHealthMonitor
import com.scalper.bot.trading.BackendState
import com.scalper.bot.trading.ExecutionRouter
import com.scalper.bot.trading.OrderLedger
import com.scalper.bot.trading.SafetyGate
import com.scalper.bot.trading.SuspendKind

/** Slim always-visible strip: backend health, which route orders will take, and any trading suspension. */
@Composable
fun ExecutionStatusBar(modifier: Modifier = Modifier) {
    val health by BackendHealthMonitor.health.collectAsState()
    val route by ExecutionRouter.status.collectAsState()
    val suspension by SafetyGate.suspension.collectAsState()

    val green = Color(0xFF00C087)
    val amber = Color(0xFFF0B90B)
    val red = Color(0xFFF6465D)
    val grey = Color(0xFF8A8D93)
    val text = Color(0xFFB0B3B8)

    val dot: Color
    val label: String
    when (health.state) {
        BackendState.ONLINE -> { dot = green; label = "Backend online · ${health.latencyMs ?: 0} ms" }
        BackendState.DEGRADED -> { dot = amber; label = "Backend degraded · ${health.detail}" }
        BackendState.OFFLINE -> {
            dot = red
            label = if (route.directReady) "Backend offline · direct Bybit/Bitget route armed · retrying in ${(health.nextRetryMs / 1000).coerceAtLeast(1)}s"
            else "Backend offline · no direct route (save exchange keys in the API vault) · retrying in ${(health.nextRetryMs / 1000).coerceAtLeast(1)}s"
        }
        BackendState.UNKNOWN -> { dot = grey; label = "Checking backend…" }
    }

    Column(
        modifier = modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(Color(0xFF1A1B1E))
            .padding(horizontal = 10.dp, vertical = 4.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(8.dp).clip(CircleShape).background(dot))
            Spacer(Modifier.width(8.dp))
            Text(label, color = text, fontSize = 11.sp, maxLines = 2, modifier = Modifier.weight(1f))
            if (health.state != BackendState.ONLINE) {
                TextButton(onClick = { BackendHealthMonitor.kick() }, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp)) {
                    Text("Retry", fontSize = 11.sp)
                }
            }
        }
        val blocker = health.liveBlocker
        if (blocker != null && health.state != BackendState.OFFLINE) {
            Text("Live orders via backend are blocked: $blocker", color = amber, fontSize = 11.sp, maxLines = 3)
        }
        if (suspension.active) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Trading suspended: ${suspension.reason}", color = amber, fontSize = 11.sp, maxLines = 3, modifier = Modifier.weight(1f))
                if (suspension.kind == SuspendKind.LATCHED) {
                    TextButton(onClick = { SafetyGate.resumeManually() }, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp)) {
                        Text("Resume", fontSize = 11.sp)
                    }
                }
            }
        }
        if (route.unresolved > 0) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("${route.unresolved} order(s) awaiting reconciliation with the exchange", color = amber, fontSize = 11.sp, maxLines = 2, modifier = Modifier.weight(1f))
                if (health.state == BackendState.OFFLINE && !route.directReady) {
                    TextButton(onClick = { OrderLedger.acknowledgeUnresolved() }, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp)) {
                        Text("Checked at broker", fontSize = 11.sp)
                    }
                }
            }
        }
        if (route.directOrders > 0 || route.unsyncedDirect > 0) {
            Text(
                "${route.directOrders} open via direct route · ${route.unsyncedDirect} awaiting ledger sync",
                color = text, fontSize = 10.sp
            )
        }
    }
}
