package com.scalper.bot.ui.screens

import android.provider.Settings
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.Path
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.AppGraph
import com.scalper.bot.agents.AgentActivityBus
import com.scalper.bot.agents.AgentRole
import com.scalper.bot.agents.CycleDecision
import com.scalper.bot.agents.FloorEvent
import com.scalper.bot.agents.FloorEventKind
import com.scalper.bot.agents.FloorPosition
import com.scalper.bot.data.MarketRepository
import com.scalper.bot.trading.OrderLedger
import com.scalper.bot.ui.theme.BearRed
import com.scalper.bot.ui.theme.BullCyan
import com.scalper.bot.ui.theme.CardDark
import com.scalper.bot.ui.theme.SurfacePill
import com.scalper.bot.ui.theme.TextPrimary
import com.scalper.bot.ui.theme.TextSecondary
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.sin

private val FloorNeutral = Color(0xFF7DD3FC)
private val FloorIdle = Color(0xFF30333A)
private val FloorDim = Color(0xFF8A93A3)
private val FloorCoreFill = Color(0xFF14161A)

private data class FloorPulse(val from: Int, val to: Int, val color: Color, val startNanos: Long, val durMs: Int)
private data class FloorBurst(val origin: Int, val color: Color, val startNanos: Long, val durMs: Int)

private fun floorShort(role: AgentRole): String = when (role) {
    AgentRole.RESEARCHER -> "Research"
    AgentRole.CODER -> "Coder"
    AgentRole.TESTER -> "Tester"
    AgentRole.PRICE -> "Price"
    AgentRole.FUNDAMENTALS -> "Fund."
    AgentRole.MACRO -> "Macro"
    AgentRole.ORACLE -> "Oracle"
    AgentRole.MERIDIAN -> "Meridian"
    AgentRole.SKEPTIC -> "Skeptic"
    AgentRole.TRADER -> "Exec"
    AgentRole.REVIEWER -> "Review"
    AgentRole.LEDGER -> "Ledger"
}

private fun floorSide(side: String?): Color = if (side == "SHORT") BearRed else BullCyan

private fun floorTint(ev: FloorEvent): Color = when {
    ev.text.contains("VETO") || ev.text.startsWith("OPPOSE") -> BearRed
    ev.text.startsWith("SUPPORT") -> BullCyan
    else -> FloorNeutral
}

private fun floorTapeColor(ev: FloorEvent): Color = when (ev.kind) {
    FloorEventKind.POSITION_CLOSED -> if ((ev.pnlUsd ?: 0.0) >= 0.0) BullCyan else BearRed
    FloorEventKind.POSITION_OPENED -> floorSide(ev.side)
    FloorEventKind.DECISION -> when (ev.decision) {
        CycleDecision.TRADE -> floorSide(ev.side)
        CycleDecision.BLOCKED -> BearRed
        else -> TextSecondary
    }
    FloorEventKind.PHASE -> floorTint(ev).let { if (it == FloorNeutral) TextSecondary else it }
    else -> TextSecondary
}

private fun floorMix(a: Offset, b: Offset, t: Float) = Offset(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)
/** Agents that log work, in enum order. The Hypothesis Ledger is a store, not an agent, so it has no node. */
private val FLOOR_AGENTS = AgentRole.entries.filter { it != AgentRole.LEDGER }

/** Three rows: research (hexagons), analyst panel (diamonds), execution and review (squares). */
private fun floorNodes(w: Float, h: Float): List<Offset> = FLOOR_AGENTS.map { role ->
    when (role) {
        AgentRole.RESEARCHER -> Offset(w * 0.18f, h * 0.15f)
        AgentRole.CODER -> Offset(w * 0.50f, h * 0.15f)
        AgentRole.TESTER -> Offset(w * 0.82f, h * 0.15f)
        AgentRole.TRADER -> Offset(w * 0.55f, h * 0.83f)
        AgentRole.REVIEWER -> Offset(w * 0.82f, h * 0.83f)
        else -> Offset(w * (role.ordinal - AgentRole.PRICE.ordinal + 0.5f) / 6f, h * 0.49f)
    }
}
private fun floorSides(role: AgentRole): Int = when (role) {
    AgentRole.RESEARCHER, AgentRole.CODER, AgentRole.TESTER -> 6
    else -> 4
}
private fun floorPolygon(c: Offset, r: Float, sides: Int, degrees: Float): Path = Path().apply {
    for (i in 0 until sides) {
        val a = (degrees + i * 360f / sides) * PI.toFloat() / 180f
        val x = c.x + r * cos(a)
        val y = c.y + r * sin(a)
        if (i == 0) moveTo(x, y) else lineTo(x, y)
    }
    close()
}
/** Right-angle route between two nodes: down or up to the lane between rows, across, then in. */
private fun floorRoute(a: Offset, b: Offset, t: Float): Offset {
    val lane = if (abs(a.y - b.y) < 1f) a.y - 24f else (a.y + b.y) / 2f
    val legs = listOf(a, Offset(a.x, lane), Offset(b.x, lane), b)
    val lengths = legs.zipWithNext { p, q -> (q - p).getDistance() }
    var left = lengths.sum() * t.coerceIn(0f, 1f)
    for (i in lengths.indices) {
        if (left <= lengths[i] && lengths[i] > 0f) return floorMix(legs[i], legs[i + 1], left / lengths[i])
        left -= lengths[i]
    }
    return b
}
private fun floorEase(t: Float): Float = t * t * (3f - 2f * t)
private fun floorOut(t: Float): Float { val u = 1f - t; return 1f - u * u }
private fun floorPrice(d: Double): String =
    if (abs(d) >= 100.0) String.format(Locale.US, "%.2f", d) else String.format(Locale.US, "%.5f", d)

/**
 * Live view of the agent pipeline. Each node is a real agent role; a node lights up and a particle travels to it
 * when that agent actually logs a phase. Live order acceptance and exchange reconciliation are shown without local simulated positions.
 * Playback is paced so a cycle that computes in milliseconds is readable; every tape line shows its real time.
 */
@Composable
fun TradingFloor(expanded: Boolean, onToggle: () -> Unit, modifier: Modifier = Modifier) {
    val hub = AppGraph.hub
    val scope = rememberCoroutineScope()
    val ctx = LocalContext.current
    val animate = remember {
        try {
            Settings.Global.getFloat(ctx.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) > 0f
        } catch (e: Exception) {
            true
        }
    }
    val measurer = rememberTextMeasurer(cacheSize = 48)
    val expandedNow by rememberUpdatedState(expanded)

    var nowNanos by remember { mutableLongStateOf(0L) }
    val pulses = remember { mutableStateListOf<FloorPulse>() }
    val bursts = remember { mutableStateListOf<FloorBurst>() }
    val tints = remember { mutableStateMapOf<AgentRole, Color>() }
    val played = remember { mutableStateListOf<FloorEvent>() }
    var activeRole by remember { mutableStateOf<AgentRole?>(null) }
    var activeSince by remember { mutableLongStateOf(0L) }
    var coreColor by remember { mutableStateOf(FloorDim) }
    var coreSymbol by remember { mutableStateOf("") }
    val route = remember { mutableStateListOf<FloorPulse>() }
    var selected by remember { mutableStateOf<AgentRole?>(null) }
    var toast by remember { mutableStateOf<Pair<String, Color>?>(null) }

    // Frame clock. Slows to ~12 fps when nothing is moving or the panel is collapsed.
    LaunchedEffect(Unit) {
        while (true) {
            withFrameNanos { t ->
                nowNanos = t
                pulses.removeAll { t - it.startNanos > it.durMs * 1_000_000L }
                bursts.removeAll { t - it.startNanos > it.durMs * 1_000_000L }
            }
            val busy = hub.running || pulses.isNotEmpty() || bursts.isNotEmpty() || activeRole != null || OrderLedger.all().any { it.mode == "live" && it.active }
            if (!expandedNow || !busy || !animate) delay(80)
        }
    }

    // Paced playback of real events. Backlogs play faster; very old backlog is skipped.
    LaunchedEffect(Unit) {
        var lastId = AgentActivityBus.events.lastOrNull()?.id ?: 0L
        played.clear()
        played.addAll(AgentActivityBus.events.takeLast(4))
        var lastPlayedAt = 0L
        var prevIdx = -1
        delay(150)
        while (true) {
            var pending = AgentActivityBus.events.filter { it.id > lastId }
            if (pending.size > 14) pending = pending.takeLast(14)
            if (pending.isEmpty()) {
                if (activeRole != null && System.currentTimeMillis() - lastPlayedAt > 1800L) activeRole = null
                delay(120)
                continue
            }
            val ev = pending.first()
            lastId = ev.id
            lastPlayedAt = System.currentTimeMillis()
            val now = nowNanos
            when (ev.kind) {
                FloorEventKind.CYCLE_START -> {
                    tints.clear()
                    route.clear()
                    activeRole = null
                    coreSymbol = ev.symbol
                    coreColor = FloorNeutral
                    prevIdx = -1
                    if (animate) bursts += FloorBurst(-1, FloorNeutral, now, 700)
                }
                FloorEventKind.PHASE -> {
                    val role = ev.role
                    if (role != null && role != AgentRole.LEDGER) {
                        val idx = role.ordinal
                        val c = floorTint(ev)
                        tints[role] = c
                        activeRole = role
                        activeSince = now
                        if (animate) pulses += FloorPulse(prevIdx, idx, c, now, 650)
                        if (prevIdx >= 0) route.add(FloorPulse(prevIdx, idx, c, now, 0))
                        while (route.size > FLOOR_AGENTS.size) route.removeAt(0)
                        prevIdx = idx
                    }
                }
                FloorEventKind.DECISION -> {
                    val c = when (ev.decision) {
                        CycleDecision.TRADE -> floorSide(ev.side)
                        CycleDecision.BLOCKED -> BearRed
                        else -> FloorDim
                    }
                    tints[AgentRole.TRADER] = c
                    coreColor = c
                    activeRole = AgentRole.TRADER
                    activeSince = now
                    if (animate && (ev.decision == CycleDecision.TRADE || ev.decision == CycleDecision.BLOCKED)) {
                        bursts += FloorBurst(AgentRole.TRADER.ordinal, c, now, 900)
                    }
                }
                FloorEventKind.POSITION_OPENED -> {
                    val c = floorSide(ev.side)
                    coreColor = c
                    coreSymbol = ev.symbol
                    if (animate) bursts += FloorBurst(-1, c, now, 1000)
                    toast = "OPENED ${ev.side ?: ""} ${ev.symbol}" to c
                }
                FloorEventKind.POSITION_CLOSED -> {
                    val closedPnl = ev.pnlUsd ?: 0.0
                    val c = if (closedPnl >= 0.0) BullCyan else BearRed
                    coreColor = c
                    if (animate) bursts += FloorBurst(-1, c, now, 1200)
                    toast = String.format(Locale.US, "CLOSED %+.4f USDT", closedPnl) to c
                }
                FloorEventKind.SKIPPED -> {
                    coreColor = FloorDim
                    activeRole = null
                }
                FloorEventKind.OPERATION -> {
                    val blocked = ev.text.contains("VETO") || ev.text.contains("BLOCK") || ev.text.contains("REJECT")
                    val approved = ev.text.contains("APPROVED") || ev.text.contains("CONSENSUS") || ev.text.contains("ACCEPTED")
                    val c = when {
                        blocked -> BearRed
                        approved -> floorSide(ev.side)
                        else -> FloorNeutral
                    }
                    coreColor = c
                    coreSymbol = ev.symbol
                    activeRole = AgentRole.TRADER
                    activeSince = now
                    tints[AgentRole.TRADER] = c
                    if (animate) bursts += FloorBurst(AgentRole.TRADER.ordinal, c, now, 650)
                }
            }
            played.add(ev)
            while (played.size > 4) played.removeAt(0)
            delay(max(260L, 720L - 60L * pending.size))
        }
    }

    val liveOrder = OrderLedger.openLive().lastOrNull()
    LaunchedEffect(toast) {
        if (toast != null) {
            delay(3500)
            toast = null
        }
    }

    val running = hub.running
    val status = when {
        running -> "Cycle running\u2026"
        liveOrder != null -> "LIVE ${liveOrder.state} • ${liveOrder.side} ${liveOrder.symbol}"
        played.isEmpty() -> "Agents idle"
        else -> "Standing by"
    }
    val dotColor = if (running || liveOrder != null) BullCyan else TextSecondary
    val coreTitle = (liveOrder?.symbol ?: coreSymbol.ifBlank { "AGENTS" }).take(9)
    val coreSubPair: Pair<String, Color> = when {
        liveOrder != null -> "${liveOrder.state} • ${liveOrder.side}" to floorSide(liveOrder.side)
        running -> "running" to FloorNeutral
        else -> "standby" to FloorDim
    }
    val coreSub = coreSubPair.first
    val coreSubColor = coreSubPair.second

    val inf = rememberInfiniteTransition(label = "floorDot")
    val pulseA by inf.animateFloat(
        initialValue = 0.35f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(900), RepeatMode.Reverse),
        label = "floorDotAlpha"
    )

    Surface(color = CardDark, shape = RoundedCornerShape(12.dp), modifier = modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth().clickable(onClick = onToggle),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box(
                    Modifier
                        .size(8.dp)
                        .graphicsLayer { alpha = if (animate && (running || liveOrder != null)) pulseA else 1f }
                        .clip(CircleShape)
                        .background(dotColor)
                )
                Spacer(Modifier.width(8.dp))
                Text("BOT ACTIVITY", color = TextPrimary, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                Spacer(Modifier.width(8.dp))
                Text(
                    status, color = dotColor, fontSize = 11.sp, fontWeight = FontWeight.SemiBold,
                    maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f)
                )
                Text(if (expanded) "Hide" else "Show", color = TextSecondary, fontSize = 11.sp)
            }

            if (expanded) {
                Spacer(Modifier.height(6.dp))
                val a11y = "Live agent trading floor. $status"
                Box {
                    Canvas(
                        modifier = Modifier.fillMaxWidth().height(230.dp)
                            .semantics { contentDescription = a11y }
                            .pointerInput(Unit) {
                                detectTapGestures { tap ->
                                    val w = size.width.toFloat()
                                    val h = size.height.toFloat()
                                    val nodes = floorNodes(w, h)
                                    val hit = nodes.indices.minByOrNull { (nodes[it] - tap).getDistanceSquared() }
                                    val role = hit?.takeIf { (nodes[it] - tap).getDistance() <= 24.dp.toPx() }?.let { FLOOR_AGENTS[it] }
                                    selected = if (role == selected) null else role
                                }
                            }
                    ) {
                        drawFloorStage(
                            nowNanos, measurer, tints, activeRole, activeSince, pulses, bursts,
                            coreColor, coreTitle, coreSub.take(11), coreSubColor, animate,
                            route, selected, running || liveOrder != null
                        )
                    }
                    val t = toast
                    if (t != null) {
                        Text(
                            t.first, color = t.second, fontSize = 11.sp, fontWeight = FontWeight.Bold,
                            modifier = Modifier.align(Alignment.TopEnd)
                        )
                    }
                }
                val pick = selected
                if (pick != null) {
                    val last = AgentActivityBus.events.lastOrNull { it.role == pick }
                    Text(
                        "${floorShort(pick)}: ${last?.text ?: "no activity logged yet"}",
                        color = TextPrimary, fontSize = 11.sp, maxLines = 3, overflow = TextOverflow.Ellipsis
                    )
                } else {
                    Text("Tap an agent to see its latest log.", color = TextSecondary, fontSize = 9.sp)
                }
                if (liveOrder != null) Text("LIVE ${liveOrder.state} • ${liveOrder.botName} • exchange protection ${if (liveOrder.protectionVerified) "verified" else "pending verification"}", color = BullCyan, fontSize = 10.sp)
                Spacer(Modifier.height(6.dp))
                val tape = played.takeLast(4).asReversed()
                tape.forEach { FloorTapeRow(it) }
                if (tape.isEmpty()) {
                    Text(
                        "No agent activity yet. Turn on Auto in the Trade tab, or run a cycle now.",
                        color = TextSecondary, fontSize = 11.sp
                    )
                }
                Spacer(Modifier.height(6.dp))
                Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            "Data: ${hub.lastReport?.dataLabel ?: "none yet"} \u2022 Live exchange execution only",
                            color = TextSecondary, fontSize = 9.sp
                        )
                        Text("Playback is paced for readability; tape times are real.", color = TextSecondary, fontSize = 9.sp)
                    }
                    Surface(
                        color = if (running) SurfacePill else BullCyan,
                        shape = RoundedCornerShape(8.dp),
                        modifier = Modifier.clickable(enabled = !running) {
                            scope.launch {
                                try {
                                    val selectedPair = com.scalper.bot.trading.TradingUniverse.symbols.firstOrNull()
                                    if (selectedPair == null) {
                                        hub.status = "No pair is selected, so nothing was analysed. Select a pair in Pairs to trade."
                                        return@launch
                                    }
                                    hub.runCycle(selectedPair, "Bitget", 10.0, 10, "Cipher")
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (e: Exception) {
                                    hub.status = "Cycle failed: ${e.message}"
                                }
                            }
                        }
                    ) {
                        Text(
                            if (running) "Running\u2026" else "Run a cycle",
                            color = if (running) TextPrimary else Color(0xFF0D0E10),
                            fontSize = 12.sp, fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp)
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun FloorTapeRow(ev: FloorEvent) {
    val time = remember(ev.id) { SimpleDateFormat("HH:mm:ss", Locale.US).format(Date(ev.atMs)) }
    Row(modifier = Modifier.fillMaxWidth().padding(vertical = 1.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(time, color = TextSecondary, fontSize = 10.sp, fontFamily = FontFamily.Monospace)
        Spacer(Modifier.width(6.dp))
        Text(ev.title, color = floorTapeColor(ev), fontSize = 10.sp, fontWeight = FontWeight.Bold, maxLines = 1)
        Spacer(Modifier.width(6.dp))
        Text(
            ev.text, color = TextPrimary, fontSize = 10.sp,
            maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f)
        )
    }
}

private fun DrawScope.drawFloorStage(
    now: Long,
    measurer: TextMeasurer,
    tints: Map<AgentRole, Color>,
    activeRole: AgentRole?,
    activeSince: Long,
    pulses: List<FloorPulse>,
    bursts: List<FloorBurst>,
    coreColor: Color,
    coreTitle: String,
    coreSub: String,
    coreSubColor: Color,
    animate: Boolean,
    route: List<FloorPulse>,
    selected: AgentRole?,
    working: Boolean
) {
    val w = size.width
    val h = size.height
    val pos = floorNodes(w, h)
    val core = Offset(w * 0.17f, h * 0.83f)
    val ts = now / 1_000_000_000f
    val nodeR = 11.dp.toPx()

    // Circuit traces of the current cycle, with dashes marching in the handoff direction.
    val march = PathEffect.dashPathEffect(floatArrayOf(6.dp.toPx(), 6.dp.toPx()), if (animate) -((ts * 30f) % 12f).dp.toPx() else 0f)
    route.forEachIndexed { index, hop ->
        var previous = pos[hop.from]
        for (step in 1..32) {
            val next = floorRoute(pos[hop.from], pos[hop.to], step / 32f)
            drawLine(hop.color.copy(alpha = 0.15f + 0.45f * (index + 1f) / route.size), previous, next, 1.5.dp.toPx(), pathEffect = march)
            previous = next
        }
    }

    // A scan line crosses the board while a cycle or live order exists.
    if (working && animate) {
        val y = h * ((ts * 0.45f) % 1f)
        drawLine(coreColor.copy(alpha = 0.35f), Offset(0f, y), Offset(w, y), 2.dp.toPx())
    }

    val t1 = measurer.measure(coreTitle, TextStyle(color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.Bold))
    val t2 = measurer.measure(coreSub, TextStyle(color = coreSubColor, fontSize = 9.sp, fontWeight = FontWeight.SemiBold))
    drawText(t1, topLeft = Offset(max(0f, core.x - t1.size.width / 2f), core.y - t1.size.height))
    drawText(t2, topLeft = Offset(max(0f, core.x - t2.size.width / 2f), core.y))

    FLOOR_AGENTS.forEachIndexed { i, role ->
        val tint = tints[role]
        val active = role == activeRole
        val sides = floorSides(role)
        val base = if (sides == 6) 30f else if (role.ordinal >= AgentRole.TRADER.ordinal) 45f else 0f
        // The active agent hops and spins; the others rock slightly out of step.
        val hop = if (active && animate) abs(sin(ts * 6f)) * 4.dp.toPx() else 0f
        val turn = if (!animate) base else if (active) base + ts * 120f else base + 6f * sin(ts + i * 0.8f)
        val p = pos[i] - Offset(0f, hop)
        val shape = floorPolygon(p, nodeR, sides, turn)
        drawPath(shape, tint?.copy(alpha = 0.9f) ?: FloorIdle)
        drawPath(shape, if (active) Color.White else (tint ?: FloorDim), style = Stroke(1.2.dp.toPx()))
        if (active) drawPath(floorPolygon(p, nodeR + 6.dp.toPx(), sides, if (animate) base - ts * 90f else base), tint ?: FloorNeutral, style = Stroke(1.5.dp.toPx()))
        if (role == selected) drawCircle(
            Color.White, radius = nodeR + 9.dp.toPx(), center = p,
            style = Stroke(1.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 4.dp.toPx())))
        )
        val lab = measurer.measure(
            floorShort(role),
            TextStyle(color = if (active) Color.White else (tint ?: FloorDim), fontSize = 9.sp,
                fontWeight = if (active) FontWeight.Bold else FontWeight.Medium)
        )
        drawText(lab, topLeft = Offset((pos[i].x - lab.size.width / 2f).coerceIn(0f, max(0f, w - lab.size.width)), pos[i].y + nodeR + 6.dp.toPx()))
    }

    if (!animate) return

    // Square packets carry work along the right-angle routes.
    for (pu in pulses) {
        val t = (((now - pu.startNanos) / 1_000_000f) / pu.durMs).coerceIn(0f, 1f)
        val a = if (pu.from < 0) core else pos[pu.from]
        val b = if (pu.to < 0) core else pos[pu.to]
        for (k in 0..3) {
            val side = (8f - k * 1.6f).dp.toPx()
            val q = floorRoute(a, b, floorEase((t - k * 0.06f).coerceAtLeast(0f)))
            drawRect(pu.color.copy(alpha = (1f - k * 0.24f) * (1f - t * 0.3f)), q - Offset(side / 2f, side / 2f), Size(side, side))
        }
    }

    // Entries, exits and decisions throw expanding squares.
    for (bu in bursts) {
        val t = (((now - bu.startNanos) / 1_000_000f) / bu.durMs).coerceIn(0f, 1f)
        val o = if (bu.origin < 0 || bu.origin > pos.lastIndex) core else pos[bu.origin]
        for (k in 0..2) {
            val r = nodeR + 46.dp.toPx() * floorOut((t - k * 0.12f).coerceAtLeast(0f))
            drawPath(floorPolygon(o, r, 4, 45f + t * 90f + k * 20f), bu.color.copy(alpha = (1f - t) * 0.7f), style = Stroke(1.5.dp.toPx()))
        }
    }
}
