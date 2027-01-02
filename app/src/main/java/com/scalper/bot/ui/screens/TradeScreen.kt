package com.scalper.bot.ui.screens

import kotlinx.coroutines.withContext
import kotlinx.coroutines.Dispatchers
import java.time.ZoneId
import java.time.LocalDate
import androidx.compose.ui.semantics.semantics
import com.scalper.bot.trading.TradeCounts
import com.scalper.bot.data.DemoTradeSummary
import com.scalper.bot.data.DemoOrderSummary
import com.scalper.bot.data.DemoAssessmentStore
import com.scalper.bot.trading.OpenPositionPnl
import com.scalper.bot.accounting.LiveAccounting
import com.scalper.bot.accounting.LedgerTrade
import androidx.compose.animation.animateColorAsState
import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Bolt
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import com.scalper.bot.trading.EntryStopPolicy
import com.scalper.bot.trading.ExecutionRouter
import com.scalper.bot.trading.NetProfitTpsl
import com.scalper.bot.AppGraph
import com.scalper.bot.data.ExecutionRepository
import com.scalper.bot.data.InstrumentRepository
import com.scalper.bot.data.MarketRepository
import com.scalper.bot.data.OrderBook
import com.scalper.bot.data.Ticker
import com.scalper.bot.data.TradingModeStore
import com.scalper.bot.engine.*
import com.scalper.bot.risk.OrderIntent
import com.scalper.bot.trading.AutoConfig
import com.scalper.bot.trading.AutoTradeController
import com.scalper.bot.trading.BackgroundRunSupport
import com.scalper.bot.trading.IntelligenceRefreshWorker
import com.scalper.bot.trading.LedgerEntry
import com.scalper.bot.trading.OrderLedger
import com.scalper.bot.trading.OrderState
import com.scalper.bot.trading.TradingSettings
import com.scalper.bot.ui.theme.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.Locale
import kotlin.math.max

private data class BookLevel(val price: String, val qty: String, val isAsk: Boolean)


@Composable
fun TradeScreen(
    initialSymbol: String = "GBPUSDUSDT",
    initialBroker: String = "Bitget"
) {
    val context = LocalContext.current

    val executionMode = TradingModeStore.LIVE
    val assessmentMode by TradingModeStore.assessmentModeState.collectAsState()
    val orderScope = rememberCoroutineScope()
    var submittingManual by remember { mutableStateOf(false) }
    var confirmLiveStart by remember { mutableStateOf(false) }

    // The autonomous loop, its open position and the Live-order notice live in AutoTradeController (app-wide,
    // kept alive by a foreground service), so they survive tab switches, backgrounding and screen lock. This screen only
    // observes them and sends commands.
    val isAutoRunning = AutoTradeController.isRunning
    val isScanning = AutoTradeController.isScanning
    // The Auto switch and AUTO tile act on the environment being viewed.
    val demoView = assessmentMode == TradingModeStore.DEMO
    val autoOn = if (demoView) AutoTradeController.isDemoRunning else isAutoRunning
    val liveOrderNotice = AutoTradeController.liveOrderNotice

    // Editable settings start from what the running bot is actually using, never from fresh defaults, so coming back to
    // this tab cannot silently change a bot that is already trading.
    val saved = remember { AutoTradeController.config }
    var capitalInput by remember { mutableStateOf(formatCapital(saved.capitalUsd)) }
    val selectedCapital = remember(capitalInput) {
        max(1.0, capitalInput.toDoubleOrNull() ?: 1.0)
    }

    var marginMode by remember { mutableStateOf(saved.marginMode) }
    var leverage by remember { mutableIntStateOf(saved.leverage) }
    var sideTab by remember { mutableStateOf("Open") }
    var orderType by remember { mutableStateOf(saved.orderType) }
    var limitPrice by remember { mutableStateOf("") }
    var tpSlEnabled by remember { mutableStateOf(saved.tpSlEnabled) }
    var tpPct by remember { mutableStateOf(saved.tpPercent.toString()) }
    var slPct by remember { mutableStateOf(saved.slPercent.toString()) }

    var activePair by remember { mutableStateOf(initialSymbol) }
    var activeBroker by remember { mutableStateOf(initialBroker) }
    var bottomPanelTab by remember { mutableStateOf("Positions") }
    var logFilter by remember { mutableStateOf("") }

    // The order ledger is a plain in-memory/file store, not observable, so refresh it on a short poll.
    var ledgerOrders by remember { mutableStateOf<List<LedgerEntry>>(emptyList()) }
    var openLiveOrders by remember { mutableStateOf<List<LedgerEntry>>(emptyList()) }
    LaunchedEffect(Unit) {
        while (true) {
            // Closed positions are not shown here; their history is on the Assets tab.
            ledgerOrders = OrderLedger.all().filter { it.mode == TradingModeStore.LIVE && it.state != OrderState.CLOSED }.sortedByDescending { it.createdAt }.take(30)
            openLiveOrders = OrderLedger.openLive().sortedByDescending { it.createdAt }
            delay(2000)
        }
    }
    // The current price of every pair with an open position, read here so the net figures move even while Auto is off.
    var marks by remember { mutableStateOf<Map<String, Double>>(emptyMap()) }
    val markedPairs = openLiveOrders.map { it.symbol to it.exchange }.distinctBy { it.first }
    LaunchedEffect(markedPairs) {
        while (markedPairs.isNotEmpty()) {
            val fresh = markedPairs.mapNotNull { (symbol, broker) ->
                MarketRepository.lastPrice(symbol, broker)?.takeIf { it.isFinite() && it > 0.0 }?.let { symbol to it }
            }.toMap()
            marks = fresh
            delay(2000)
        }
    }
    val livePositions by ExecutionRouter.livePositions.collectAsState()

    // Closed Live results, assembled from Bitget fills, fees and funding.
    var closedTrades by remember { mutableStateOf<List<LedgerTrade>>(emptyList()) }
    var resultFilter by remember { mutableStateOf("All") }
    LaunchedEffect(Unit) {
        while (true) {
            closedTrades = withContext(Dispatchers.IO) { LiveAccounting.snapshot().closedTradeDetails.sortedByDescending { it.closedAtMs } }
            delay(5000)
        }
    }

    // Close trade: which cards are closing, what each reported, and the Live position awaiting confirmation.
    var closingIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var closeNotes by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var confirmClose by remember { mutableStateOf<LedgerEntry?>(null) }
    fun runClose(id: String, close: suspend () -> String?) {
        if (id in closingIds) return
        closingIds = closingIds + id
        closeNotes = closeNotes - id
        orderScope.launch {
            try {
                close()?.let { closeNotes = closeNotes + (id to it) }
            } finally {
                closingIds = closingIds - id
            }
        }
    }
    var confirmCloseAll by remember { mutableStateOf(false) }
    if (confirmCloseAll) {
        AlertDialog(
            onDismissRequest = { confirmCloseAll = false },
            title = { Text("Close all Live positions?") },
            text = { Text("This sends a real market order on Bitget for every open position listed here (${openLiveOrders.size}). " +
                "If Auto is on, agents may open new positions when new setups qualify.") },
            confirmButton = { ColorTextButton(Tone.DANGER, onClick = {
                confirmCloseAll = false
                val targets = openLiveOrders.filterNot { it.clientOrderId in closingIds }
                val ids = targets.map { it.clientOrderId }.toSet()
                closingIds = closingIds + ids
                closeNotes = closeNotes - ids
                orderScope.launch {
                    try {
                        ExecutionRouter.closeEveryLivePosition(targets).forEach { (id, result) -> closeNotes = closeNotes + (id to result.message) }
                    } finally {
                        closingIds = closingIds - ids
                    }
                }
            }) { Text("Close all") } },
            dismissButton = { ColorTextButton(Tone.PLAIN, onClick = { confirmCloseAll = false }) { Text("Keep open") } }
        )
    }
    var editLive by remember { mutableStateOf<LedgerEntry?>(null) }
    editLive?.let { entry ->
        val held = livePositions[entry.clientOrderId]
        val entryPrice = held?.entryPrice?.takeIf { it > 0.0 } ?: entry.entryPrice
        if (entryPrice != null) TpslDialog(
            "TP/SL ${entry.symbol} ${entry.side} (Live)", entry.side, entryPrice, marks[entry.symbol],
            held?.takeProfit ?: entry.tpPrice, entry.wantedStopPrice,
            "Send to Bitget",
            onSave = { tp, stop -> editLive = null; runClose(entry.clientOrderId) { ExecutionRouter.setLiveTpsl(entry.clientOrderId, tp, stop).message } },
            onDismiss = { editLive = null }
        )
    }
    confirmClose?.let { entry ->
        AlertDialog(
            onDismissRequest = { confirmClose = null },
            title = { Text("Close ${entry.symbol} ${entry.side} on Live?") },
            text = { Text("This sends a real market order that closes the whole ${entry.symbol} ${entry.side} position on Bitget at the current price. " +
                "The position is managed on Bitget. If Auto is on, agents may open another position when a new setup qualifies.") },
            confirmButton = { ColorTextButton(Tone.DANGER, onClick = {
                confirmClose = null
                runClose(entry.clientOrderId) { ExecutionRouter.closeLiveManually(entry.clientOrderId).message }
            }) { Text("Close trade") } },
            dismissButton = { ColorTextButton(Tone.PLAIN, onClick = { confirmClose = null }) { Text("Keep open") } }
        )
    }
    val workingOrderCount = ledgerOrders.count { it.unresolved }
    val botCount = 4
    // Every number on this page belongs to the environment being viewed.
    val demo by DemoAssessmentStore.snapshot.collectAsState()
    val counts = if (demoView) TradeCounts.demo(demo.synced, demo.openPositions, demo.recentOrders, demo.closedTrades)
        else TradeCounts.live(openLiveOrders.size, workingOrderCount, closedTrades.size)

    val instruments by InstrumentRepository.all.collectAsState()
    val instrumentStatus by InstrumentRepository.status.collectAsState()
    var pairPickerOpen by remember { mutableStateOf(false) }
    var pairSearch by remember { mutableStateOf("") }
    val filteredInstruments = remember(instruments, pairSearch) {
        val q = pairSearch.trim().uppercase(Locale.US)
        instruments.filter { com.scalper.bot.data.ForexMarketUniverse.isBitgetForexPerpetual(it.symbol) && (q.isBlank() || it.symbol.contains(q) || it.base.contains(q) || it.brokerLabel.uppercase(Locale.US).contains(q)) }
    }
    LaunchedEffect(Unit) { InstrumentRepository.sync() }

    val notificationPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { /* the service runs either way; the permission only controls whether its notification is visible */ }

    // Push the settings to the controller whenever they change.
    val tpValue = tpPct.toDoubleOrNull() ?: 0.45
    val slValue = slPct.toDoubleOrNull() ?: 0.20
    LaunchedEffect(selectedCapital, leverage, marginMode, orderType, tpSlEnabled, tpValue, slValue) {
        AutoTradeController.updateConfig(
            AutoConfig(
                capitalUsd = selectedCapital,
                leverage = leverage,
                marginMode = marginMode,
                orderType = orderType,
                tpSlEnabled = tpSlEnabled,
                tpPercent = tpValue,
                slPercent = slValue
            )
        )
    }

    // Mirror the pair the background bot picked into the header and price field.
    val pickedPair = AutoTradeController.pickedPair
    LaunchedEffect(pickedPair) {
        pickedPair?.let {
            activePair = it.symbol
            activeBroker = it.broker
            limitPrice = it.price.toString()
        }
    }

    fun submitManualOrder(side: String) {
        if (!com.scalper.bot.data.ForexMarketUniverse.isBitgetForexPerpetual(activePair)) {
            AutoTradeController.log("[ORDER BLOCKED] Only Forex currency-pair contracts are eligible. No order was submitted.")
            return
        }
        if (submittingManual) return
        orderScope.launch {
            submittingManual = true
            try {
                val price = MarketRepository.lastPrice(activePair, activeBroker)
                if (price == null || !price.isFinite() || price <= 0.0) {
                    AutoTradeController.log("[ORDER BLOCKED] No fresh broker price for $activePair ($activeBroker). No order was submitted.")
                    return@launch
                }
                val tp = tpPct.toDoubleOrNull() ?: 0.45
                val sl = slPct.toDoubleOrNull() ?: 0.20
                val intent = OrderIntent(activePair, activeBroker, side, selectedCapital, leverage, tp, sl)
                val verdict = AppGraph.riskGuardFor(executionMode).evaluate(intent)
                if (!verdict.allowed) { AutoTradeController.log("[RISK BLOCKED] " + verdict.reasons.joinToString(" ")); return@launch }
                val result = ExecutionRepository.placeOrder(intent, requestedMode = executionMode)
                if (!result.accepted) { AutoTradeController.log("[ORDER REJECTED] ${result.message}"); return@launch }
                    val summary = "$activePair $side • ${result.exchangeOrderId ?: "accepted; ID unavailable"}"
                    // A manual Live order no longer stops auto-trading or waits for an acknowledgement; the order ledger tracks it.
                    AutoTradeController.log("[LIVE ORDER ACCEPTED] $summary. ${EntryStopPolicy.entryProtection} Confirming on the exchange; no local simulated position or synthetic close will be reported.")
            } catch (e: Exception) { AutoTradeController.log("[ORDER ERROR] ${e.message ?: "Unexpected order failure"}") }
            finally { submittingManual = false }
        }
    }
    var liveBook by remember { mutableStateOf<OrderBook?>(null) }
    var liveTicker by remember { mutableStateOf<Ticker?>(null) }
    // Live quote and depth for the active pair.
    LaunchedEffect(activePair, activeBroker) {
        IntelligenceRefreshWorker.selectInstrument(activePair, activeBroker)
        liveBook = null; liveTicker = null
        while (true) {
            MarketRepository.ticker(activePair, activeBroker)?.let { t ->
                liveTicker = t
                if (limitPrice.isBlank() || orderType == "Market") limitPrice = t.last.toString()
            }
            MarketRepository.orderBook(activePair, activeBroker, 5)?.let { liveBook = it }
            delay(3000)
        }
    }

    val asks = remember(liveBook) {
        liveBook?.asks?.take(5)?.reversed()?.map { BookLevel(bookPriceText(it.price), compactQty(it.qty), true) } ?: emptyList()
    }
    val bids = remember(liveBook) {
        liveBook?.bids?.take(5)?.map { BookLevel(bookPriceText(it.price), compactQty(it.qty), false) } ?: emptyList()
    }
    val bidShare = remember(liveBook) {
        liveBook?.let { b ->
            val bb = b.bids.take(5).sumOf { it.qty }; val aa = b.asks.take(5).sumOf { it.qty }
            if (bb + aa > 0.0) (bb / (bb + aa)).toFloat().coerceIn(0.02f, 0.98f) else 0.5f
        } ?: 0.5f
    }

    if (confirmLiveStart) {
        AlertDialog(
            onDismissRequest = { confirmLiveStart = false },
            title = { Text("Start Live auto-trading?") },
            text = { Text(
                "Allow real Live orders to go from this phone to Bitget with your saved keys when Bitget blocks the server. " +
                    "The phone checks the strategy, contract, session and weekend rules; the server does not. ${EntryStopPolicy.entryProtection} " +
                    "Without phone orders, orders fail while the server is blocked."
            ) },
            confirmButton = { ColorTextButton(Tone.GO, onClick = {
                confirmLiveStart = false
                TradingSettings.deviceExecution = true
                AutoTradeController.start()
            }) { Text("Start with phone orders") } },
            dismissButton = {
                Row {
                    ColorTextButton(Tone.PLAIN, onClick = { confirmLiveStart = false }) { Text("Cancel") }
                    ColorTextButton(Tone.PLAIN, onClick = { confirmLiveStart = false; AutoTradeController.start() }) { Text("Server only") }
                }
            }
        )
    }

    val executionAccount: LazyListScope.() -> Unit = {
        item {
            Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                Row(modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Column {
                        Text("Execution account", color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                        Text("Live account • server permission required", color = TextSecondary, fontSize = 10.sp)
                        if (liveOrderNotice.isNotBlank()) {
                            Text("LIVE ORDER AWAITING RECONCILIATION: $liveOrderNotice", color = BearRed, fontSize = 10.sp)
                            Text("Verify its status and attached protection in your broker terminal, then acknowledge below.", color = TextSecondary, fontSize = 9.sp)
                            Text("Acknowledge broker check", color = BullCyan, fontSize = 10.sp, modifier = Modifier.clickable {
                                TradingModeStore.clearPendingLiveOrder(); AutoTradeController.liveOrderNotice = ""
                                AutoTradeController.log("[LIVE SAFETY] Broker reconciliation acknowledged; new orders may be submitted.")
                            })
                        }
                    }
                    Surface(color = BullCyan, shape = RoundedCornerShape(8.dp)) {
                        Text("LIVE", color = BgBlack, fontSize = 11.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp))
                    }
                }
            }
        }
    }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(BgBlack)
            .padding(horizontal = 14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        // All tabs sit at the very top of the Trade page; only the selected tab's content is listed, directly beneath them.
        item {
            Row(
                modifier = Modifier.fillMaxWidth().padding(top = 10.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                // Equal columns with the number under the name, so no count is pushed off a narrow screen.
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    listOf(
                        "Positions" to counts.positions,
                        "Orders" to counts.orders,
                        "Results" to counts.results,
                        "Bots" to botCount.toString(),
                        "Logs" to AutoTradeController.logs.size.toString()
                    ).forEach { (key, count) ->
                        val sel = bottomPanelTab == key
                        val tabColor by animateColorAsState(if (sel) SurfacePill else Color.Transparent, label = key)
                        val ink = if (sel) BullCyan else tabTone(key)
                        Surface(
                            color = tabColor,
                            shape = RoundedCornerShape(8.dp),
                            modifier = Modifier.weight(1f).selectable(selected = sel, role = Role.Tab) { bottomPanelTab = key }
                        ) {
                            Column(
                                Modifier.padding(vertical = 6.dp).semantics(mergeDescendants = true) {},
                                horizontalAlignment = Alignment.CenterHorizontally
                            ) {
                                Text(key, color = ink, fontWeight = if (sel) FontWeight.Bold else FontWeight.Medium, fontSize = 11.sp, maxLines = 1)
                                Text(count, color = ink, fontWeight = FontWeight.Bold, fontSize = 13.sp, maxLines = 1)
                            }
                        }
                    }
                }
            }
        }

        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf("Forex", "AutoBot").forEach { mode ->
                        val active = bottomPanelTab == mode
                        Surface(
                            color = if (active) SurfacePill else Color.Transparent,
                            shape = RoundedCornerShape(8.dp),
                            modifier = Modifier.selectable(selected = active, role = Role.Tab) { bottomPanelTab = mode }
                        ) {
                            Text(
                                text = mode,
                                color = if (active) BullCyan else TextSecondary,
                                fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
                                fontSize = 15.sp,
                                modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp)
                            )
                        }
                    }
                }

                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = (if (demoView) "DEMO " else "") + (if (autoOn) "AUTO ON" else "AUTO OFF"),
                        color = if (autoOn) BullCyan else TextSecondary,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold
                    )
                    Spacer(Modifier.width(6.dp))
                    Switch(
                        checked = autoOn,
                        enabled = true,
                        onCheckedChange = { enabled ->
                            if (enabled) {
                                if (Build.VERSION.SDK_INT >= 33 &&
                                    ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                                ) {
                                    notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
                                }
                                if (demoView) AutoTradeController.startDemo()
                                else if (TradingModeStore.current() == TradingModeStore.LIVE && !TradingSettings.deviceExecution) confirmLiveStart = true
                                else AutoTradeController.start()
                            } else {
                                if (demoView) AutoTradeController.stopDemo("[DEMO STOPPED] Demo auto-trading paused.")
                                else AutoTradeController.stop("[AUTO STOPPED] Autonomous execution paused.")
                            }
                        },
                        colors = SwitchDefaults.colors(
                            checkedThumbColor = Color.White,
                            checkedTrackColor = BullCyan,
                            uncheckedThumbColor = TextSecondary,
                            uncheckedTrackColor = SurfacePill
                        )
                    )
                }
            }
        }

        if (liveOrderNotice.isNotBlank()) executionAccount()

        // Bots, Logs, Forex and AutoBot are shared; Positions, Orders and Results each read their own environment.
        if (demoView && bottomPanelTab == "Positions") {
            item { DemoAssessmentPanel() }
        } else if (demoView && bottomPanelTab == "Orders") {
            if (demo.orders.isEmpty()) item { Text(if (demo.synced) "No Demo orders yet." else demo.problem, color = TextSecondary, fontSize = 12.sp) }
            items(demo.orders, key = { "demo-order-" + it.clientOrderId }) { DemoOrderRow(it) }
        } else if (demoView && bottomPanelTab == "Results") {
            if (demo.trades.isEmpty()) item { Text(if (demo.synced) "No closed Demo trades yet." else demo.problem, color = TextSecondary, fontSize = 12.sp) }
            items(demo.trades) { DemoResultRow(it) }
        } else when (bottomPanelTab) {
            "Results" -> {
                item { ResultFilter(resultFilter, closedTrades) { resultFilter = it } }
                val shown = closedTrades.filter { resultFilter == "All" || (resultFilter == "Wins") == (it.net >= 0.0) }.take(30)
                if (shown.isEmpty()) item { Text("No closed trades to show yet.", color = TextSecondary, fontSize = 12.sp) }
                items(shown, key = { "closed-" + it.id }) { LiveClosedTradeCard(it, "") }
            }
            "Positions" -> {
                if (openLiveOrders.isEmpty()) {
                    item {
                        Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                            Text(
                                text = if (isAutoRunning) "Scanning for setups; several positions can be open at once."
                                else "No open positions. Set capital (>= $1) or enable Auto.",
                                color = TextSecondary,
                                fontSize = 12.sp,
                                modifier = Modifier.padding(14.dp)
                            )
                        }
                    }
                }
                if (openLiveOrders.isNotEmpty()) {
                    item { CloseAllButton(count = openLiveOrders.size, busy = closingIds.isNotEmpty()) { confirmCloseAll = true } }
                }
                items(openLiveOrders, key = { "live-" + it.clientOrderId }) { entry ->
                    val id = entry.clientOrderId
                    val shared = openLiveOrders.count { it.symbol == entry.symbol && it.side == entry.side &&
                        it.route.startsWith("direct") == entry.route.startsWith("direct") }
                    LivePositionFeeCard(entry, livePositions[id], marks[entry.symbol], shared, id in closingIds, closeNotes[id], { editLive = entry }) {
                        confirmClose = entry
                    }
                }
            }

            "Orders" -> {
                if (ledgerOrders.isEmpty()) {
                    item {
                        Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                            Text(
                                text = "No orders recorded yet. Every order sent from this phone appears here with its confirmation state.",
                                color = TextSecondary,
                                fontSize = 12.sp,
                                modifier = Modifier.padding(14.dp)
                            )
                        }
                    }
                } else {
                    items(ledgerOrders, key = { it.clientOrderId }) { entry -> OrderLedgerRow(entry) }
                }
            }

            "Bots" -> {
                item { BotActivityRoster() }
            }

            "Logs" -> {
                item {
                    OutlinedTextField(
                        value = logFilter,
                        onValueChange = { logFilter = it },
                        label = { Text("Filter trading activity, decisions and execution events", fontSize = 11.sp) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedContainerColor = CardDark,
                            unfocusedContainerColor = CardDark,
                            focusedBorderColor = BullCyan,
                            unfocusedBorderColor = SurfacePill,
                            focusedTextColor = TextPrimary,
                            unfocusedTextColor = TextPrimary
                        )
                    )
                }
                val visibleLogs = AutoTradeController.logs.toList().asReversed()
                    .filter { logFilter.isBlank() || it.contains(logFilter, ignoreCase = true) }
                    .take(150)
                if (visibleLogs.isEmpty()) {
                    item {
                        Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                            Text("No matching trading activity. Agent decisions, market scans, order events and errors will appear here as they occur.",
                                color = TextSecondary, fontSize = 11.sp, modifier = Modifier.padding(14.dp))
                        }
                    }
                } else {
                    items(visibleLogs) { line ->
                        val tone = when {
                            line.contains("ERROR", true) || line.contains("REJECT", true) || line.contains("BLOCK", true) || line.contains("HALTED", true) -> BearRed
                            line.contains("CONFIRMED", true) || line.contains("OPENED", true) || line.contains("PROFIT", true) -> BullCyan
                            else -> TextSecondary
                        }
                        Surface(color = CardDark, shape = RoundedCornerShape(8.dp), modifier = Modifier.fillMaxWidth()) {
                            Text(line, color = tone, fontSize = 10.sp, modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp))
                        }
                    }
                }
            }
            "Forex" -> {
                item { BitgetForexCard() }
                item { PairPickerCard() }
                item { ForexDeskCard() }
                item { RetestCard() }
                item {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(activePair, color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 18.sp)
                                Spacer(Modifier.width(6.dp))
                                Surface(color = SurfacePill, shape = RoundedCornerShape(4.dp)) {
                                    Text(activeBroker, color = BullCyan, fontSize = 10.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp))
                                }
                            }
                            Text(
                                text = if (openLiveOrders.isNotEmpty()) "${openLiveOrders.size} open: " + openLiveOrders.joinToString(", ") { it.symbol.removeSuffix("USDT") }
                                else "Automated execution status and selected market",
                                color = BullCyan,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Medium
                            )
                        }
                        Column(horizontalAlignment = Alignment.End) {
                            Text("Last / Funding", color = TextSecondary, fontSize = 10.sp)
                            Text(
                                (liveTicker?.last?.let { bookPriceText(it) } ?: "—") + " / " + (liveTicker?.fundingRate?.let { String.format(Locale.US, "%+.4f%%", it * 100.0) } ?: "—"),
                                color = TextPrimary, fontSize = 11.sp, fontWeight = FontWeight.SemiBold
                            )
                        }
                    }
                }
                item {
                    Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text("Forex-linked Contract", color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                                    Text(
                                        "${instrumentStatus.bitgetCount} Bitget • ${instrumentStatus.source.uppercase(Locale.US)}",
                                        color = TextSecondary, fontSize = 10.sp
                                    )
                                }
                                ColorTextButton(Tone.INFO, onClick = { orderScope.launch { InstrumentRepository.sync(force = true) } }, enabled = !instrumentStatus.syncing) {
                                    Text(if (instrumentStatus.syncing) "Syncing…" else "Refresh")
                                }
                            }
                            Surface(color = SurfacePill, shape = RoundedCornerShape(8.dp), modifier = Modifier.fillMaxWidth().clickable { pairSearch = ""; pairPickerOpen = true }) {
                                Row(modifier = Modifier.padding(horizontal = 12.dp, vertical = 11.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                    Column {
                                        Text("$activePair • $activeBroker", color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                                        Text("Tap to select from the synced exchange catalogue", color = TextSecondary, fontSize = 10.sp)
                                    }
                                    Text("CHANGE", color = BullCyan, fontWeight = FontWeight.Bold, fontSize = 10.sp)
                                }
                            }
                            instrumentStatus.error?.let { Text(it, color = BearRed, fontSize = 10.sp) }
                        }
                    }
                }
                item {
                    Surface(color = CardDark, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
                        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Icon(Icons.Default.Shield, contentDescription = null, tint = BullCyan, modifier = Modifier.size(16.dp))
                                    Spacer(Modifier.width(6.dp))
                                    Text("Trading Capital (Min $1)", color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                                }
                                Text(
                                    text = "Active: $${String.format("%.2f", selectedCapital)}",
                                    color = BullCyan,
                                    fontWeight = FontWeight.Bold,
                                    fontSize = 13.sp
                                )
                            }
                            LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                items(listOf("1", "5", "10", "25", "50", "100")) { preset ->
                                    val selected = capitalInput == preset
                                    Surface(
                                        color = if (selected) BullCyan else SurfacePill,
                                        shape = RoundedCornerShape(8.dp),
                                        modifier = Modifier.clickable { capitalInput = preset }
                                    ) {
                                        Text(
                                            text = "$$preset",
                                            color = if (selected) BgBlack else TextPrimary,
                                            fontSize = 12.sp,
                                            fontWeight = FontWeight.Bold,
                                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp)
                                        )
                                    }
                                }
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                OutlinedTextField(
                                    value = capitalInput,
                                    onValueChange = { raw ->
                                        if (raw.isEmpty() || raw.matches(Regex("^\\d*\\.?\\d{0,2}$"))) {
                                            capitalInput = raw
                                        }
                                    },
                                    label = { Text("Custom Capital ($ >= 1)", fontSize = 10.sp, color = TextSecondary) },
                                    singleLine = true,
                                    shape = RoundedCornerShape(8.dp),
                                    colors = OutlinedTextFieldDefaults.colors(
                                        focusedContainerColor = BgBlack,
                                        unfocusedContainerColor = BgBlack,
                                        focusedBorderColor = BullCyan,
                                        unfocusedBorderColor = SurfacePill,
                                        focusedTextColor = TextPrimary,
                                        unfocusedTextColor = TextPrimary
                                    ),
                                    modifier = Modifier.weight(1f)
                                )
                                Surface(
                                    color = SurfacePill,
                                    shape = RoundedCornerShape(8.dp),
                                    modifier = Modifier.clickable {
                                        marginMode = if (marginMode == "Cross") "Isolated" else "Cross"
                                    }
                                ) {
                                    Text(marginMode, color = TextPrimary, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(horizontal = 10.dp, vertical = 12.dp))
                                }
                                Surface(
                                    color = SurfacePill,
                                    shape = RoundedCornerShape(8.dp),
                                    modifier = Modifier.clickable {
                                        leverage = when (leverage) {
                                            10 -> 20
                                            20 -> 50
                                            50 -> 100
                                            else -> 10
                                        }
                                    }
                                ) {
                                    Text("${leverage}x", color = BullCyan, fontSize = 12.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 10.dp, vertical = 12.dp))
                                }
                            }
                        }
                    }
                }
                item {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.Top
                    ) {
                        Column(
                            modifier = Modifier.weight(1.15f),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
                                listOf("Open", "Close").forEach { tab ->
                                    val isSel = sideTab == tab
                                    Surface(
                                        color = if (isSel) SurfacePill else CardDark,
                                        shape = RoundedCornerShape(8.dp),
                                        modifier = Modifier.weight(1f).clickable { sideTab = tab }
                                    ) {
                                        Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(vertical = 8.dp)) {
                                            Text(tab, color = if (isSel) TextPrimary else TextSecondary, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                                        }
                                    }
                                }
                            }
                            Surface(
                                color = CardDark,
                                shape = RoundedCornerShape(8.dp),
                                modifier = Modifier.fillMaxWidth().clickable {
                                    orderType = if (orderType == "Limit") "Market" else "Limit"
                                }
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 9.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween
                                ) {
                                    Text(orderType, color = TextPrimary, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                                    Text("Switch", color = TextSecondary, fontSize = 11.sp)
                                }
                            }
                            OutlinedTextField(
                                value = limitPrice,
                                onValueChange = { limitPrice = it },
                                label = { Text("Price", fontSize = 10.sp, color = TextSecondary) },
                                singleLine = true,
                                shape = RoundedCornerShape(8.dp),
                                colors = OutlinedTextFieldDefaults.colors(
                                    focusedContainerColor = CardDark,
                                    unfocusedContainerColor = CardDark,
                                    focusedBorderColor = BullCyan,
                                    unfocusedBorderColor = Color.Transparent,
                                    focusedTextColor = TextPrimary,
                                    unfocusedTextColor = TextPrimary
                                ),
                                modifier = Modifier.fillMaxWidth()
                            )
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(Icons.Default.Bolt, contentDescription = null, tint = BullCyan, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(6.dp))
                                Text("AUTO EXECUTION", color = BullCyan, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                OutlinedTextField(
                                    value = tpPct,
                                    onValueChange = { tpPct = it },
                                    label = { Text("TP %", fontSize = 10.sp, color = TextSecondary) },
                                    singleLine = true,
                                    shape = RoundedCornerShape(8.dp),
                                    colors = OutlinedTextFieldDefaults.colors(
                                        focusedContainerColor = CardDark,
                                        unfocusedContainerColor = CardDark,
                                        focusedBorderColor = BullCyan,
                                        unfocusedBorderColor = Color.Transparent,
                                        focusedTextColor = BullCyan,
                                        unfocusedTextColor = BullCyan
                                    ),
                                    modifier = Modifier.weight(1f)
                                )
                                OutlinedTextField(
                                    value = slPct,
                                    onValueChange = { slPct = it },
                                    label = { Text("SL %", fontSize = 10.sp, color = TextSecondary) },
                                    singleLine = true,
                                    shape = RoundedCornerShape(8.dp),
                                    colors = OutlinedTextFieldDefaults.colors(
                                        focusedContainerColor = CardDark,
                                        unfocusedContainerColor = CardDark,
                                        focusedBorderColor = BearRed,
                                        unfocusedBorderColor = Color.Transparent,
                                        focusedTextColor = BearRed,
                                        unfocusedTextColor = BearRed
                                    ),
                                    modifier = Modifier.weight(1f)
                                )
                            }
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text("Capital", color = TextSecondary, fontSize = 11.sp)
                                Text("$${String.format("%.2f", selectedCapital)}", color = TextPrimary, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                            }
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text("Notional (${leverage}x)", color = TextSecondary, fontSize = 11.sp)
                                Text("$${String.format("%.2f", selectedCapital * leverage)}", color = TextPrimary, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                            }
                            TradeActionButton("Open long", up = true, enabled = !submittingManual) { submitManualOrder("LONG") }
                            TradeActionButton("Open short", up = false, enabled = !submittingManual) { submitManualOrder("SHORT") }
                        }
                        Surface(
                            color = CardDark,
                            shape = RoundedCornerShape(10.dp),
                            modifier = Modifier.weight(0.85f)
                        ) {
                            Column(modifier = Modifier.padding(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text("Price", color = TextSecondary, fontSize = 10.sp)
                                    Text("Qty", color = TextSecondary, fontSize = 10.sp)
                                }
                                asks.forEach { lvl ->
                                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text(lvl.price, color = BearRed, fontSize = 11.sp, fontWeight = FontWeight.Medium)
                                        Text(lvl.qty, color = TextPrimary, fontSize = 11.sp)
                                    }
                                }
                                Text(
                                    text = liveTicker?.last?.let { bookPriceText(it) } ?: limitPrice.ifBlank { "—" },
                                    color = TextPrimary,
                                    fontWeight = FontWeight.Bold,
                                    fontSize = 14.sp,
                                    modifier = Modifier.padding(vertical = 3.dp)
                                )
                                bids.forEach { lvl ->
                                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text(lvl.price, color = BullCyan, fontSize = 11.sp, fontWeight = FontWeight.Medium)
                                        Text(lvl.qty, color = TextPrimary, fontSize = 11.sp)
                                    }
                                }
                                Spacer(Modifier.height(4.dp))
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text(String.format(Locale.US, "B %d%%", (bidShare * 100).toInt()), color = BullCyan, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                                    Text(String.format(Locale.US, "%d%% S", ((1f - bidShare) * 100).toInt()), color = BearRed, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                                }
                                Row(modifier = Modifier.fillMaxWidth().height(4.dp)) {
                                    Box(Modifier.weight(bidShare).fillMaxHeight().background(BullCyan))
                                    Box(Modifier.weight(1f - bidShare).fillMaxHeight().background(BearRed))
                                }
                            }
                        }
                    }
                }
            }
            "AutoBot" -> {
                item { EntryPolicyCard() }
                item { LiveReadinessCard(accountMode = executionMode, autoRunning = isAutoRunning) }
                item { ExecutionVerificationCard() }
                item { MtfSetupCard(autoRunning = isScanning) }
                item {
                    var scalper by remember { mutableStateOf(com.scalper.bot.trading.TradingSettings.scalperEnabled) }
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                        Column(Modifier.weight(1f)) {
                            Text("Scalper agent", color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                            Text("M5 trend, M1 pullback. Trades long and short beside the day trader.", color = TextSecondary, fontSize = 11.sp)
                        }
                        Switch(checked = scalper, onCheckedChange = { scalper = it; com.scalper.bot.trading.TradingSettings.scalperEnabled = it })
                    }
                }
                item { WhyNoTradeCard(mode = AutoTradeController.auditMode) }
                item { BackgroundRunCard(running = isScanning) }
                item { SessionCard() }
            }
            else -> Unit
        }

        item {
            // Bitget merges orders on one pair and side into one position, so each is counted once.
            val positions = openLiveOrders.distinctBy { it.symbol to it.side }
            val nets = positions.map { entry ->
                val held = livePositions[entry.clientOrderId]
                val entryPrice = held?.entryPrice?.takeIf { it > 0.0 } ?: entry.entryPrice
                val mark = marks[entry.symbol]
                if (held != null && entryPrice != null && mark != null) OpenPositionPnl.live(held, entry.side, entryPrice, mark)?.netUsd else null
            }
            val zone = ZoneId.systemDefault()
            val startOfDay = LocalDate.now(zone).atStartOfDay(zone).toInstant().toEpochMilli()
            if (demoView) {
                val openNets = demo.positions.map { it.netUsd }
                NetProfitBanner(
                    openNet = if (!demo.synced || openNets.any { it == null }) null else openNets.filterNotNull().sum(),
                    today = demo.trades.filter { it.closedAt >= startOfDay }.sumOf { it.realisedPnlUsdt },
                    allTime = demo.trades.sumOf { it.realisedPnlUsdt },
                    wins = demo.trades.count { it.realisedPnlUsdt >= 0.0 }, total = demo.trades.size
                )
            } else NetProfitBanner(
                openNet = if (nets.any { it == null }) null else nets.filterNotNull().sum(),
                today = closedTrades.filter { it.closedAtMs >= startOfDay }.sumOf { it.net },
                allTime = closedTrades.sumOf { it.net },
                wins = closedTrades.count { it.net >= 0.0 }, total = closedTrades.size
            )
        }

        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(7.dp)
            ) {
                listOf(
                    "OPEN" to counts.positions,
                    "PENDING" to counts.pending,
                    "AGENTS" to botCount.toString(),
                    "AUTO" to if (autoOn) "ON" else "OFF"
                ).forEach { (label, value) ->
                    Surface(
                        color = CardDark,
                        shape = RoundedCornerShape(9.dp),
                        modifier = Modifier.weight(1f)
                    ) {
                        Column(
                            modifier = Modifier.padding(horizontal = 9.dp, vertical = 9.dp),
                            verticalArrangement = Arrangement.spacedBy(2.dp)
                        ) {
                            Text(label, color = TextSecondary, fontSize = 9.sp, fontWeight = FontWeight.SemiBold)
                            Text(
                                value,
                                color = if (label == "AUTO" && autoOn) BullCyan else TextPrimary,
                                fontSize = 16.sp,
                                fontWeight = FontWeight.Bold
                            )
                        }
                    }
                }
            }
        }

        item { TestLabCard() }

        // A Live order awaiting reconciliation is shown above the tab content; otherwise the account card is the footer.
        if (liveOrderNotice.isBlank()) executionAccount()

    }

    if (pairPickerOpen) {
        AlertDialog(
            onDismissRequest = { pairPickerOpen = false },
            title = { Text("Select Forex pair") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = pairSearch,
                        onValueChange = { pairSearch = it },
                        label = { Text("Search symbol or exchange") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    Text("${filteredInstruments.size} matching contracts", color = TextSecondary, fontSize = 10.sp)
                    LazyColumn(modifier = Modifier.fillMaxWidth().heightIn(max = 380.dp)) {
                        items(filteredInstruments, key = { it.key }) { instrument ->
                            DropdownMenuItem(
                                text = {
                                    Column {
                                        Text(instrument.symbol, color = TextPrimary, fontWeight = FontWeight.Bold)
                                        Text("${instrument.brokerLabel} • min qty ${instrument.minQty} • max leverage ${instrument.maxLeverage}x", color = TextSecondary, fontSize = 10.sp)
                                    }
                                },
                                onClick = {
                                    activePair = instrument.symbol
                                    activeBroker = instrument.brokerLabel
                                    limitPrice = ""
                                    pairPickerOpen = false
                                }
                            )
                        }
                    }
                }
            },
            confirmButton = { ColorTextButton(Tone.PLAIN, onClick = { pairPickerOpen = false }) { Text("Close") } }
        )
    }
}

/** One row of the Orders tab, read from the durable order ledger (the real record of every order sent from this phone). */
@Composable
private fun OrderLedgerRow(entry: LedgerEntry) {
    val stateColor = when (entry.state) {
        OrderState.CONFIRMED -> BullCyan
        OrderState.REJECTED, OrderState.AMBIGUOUS -> BearRed
        else -> TextSecondary
    }
    Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text("${entry.symbol} ${entry.side}", color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                Text(entry.state.name, color = stateColor, fontWeight = FontWeight.Bold, fontSize = 11.sp)
            }
            Text(
                "${entry.exchange.uppercase(Locale.US)} • ${entry.mode.uppercase(Locale.US)} • ${entry.leverage}x • notional $${String.format(Locale.US, "%.2f", entry.notionalUsd)}",
                color = TextSecondary,
                fontSize = 10.sp
            )
            if (entry.entryPrice != null) {
                Text("Entry: ${String.format(Locale.US, "%.6f", entry.entryPrice)}", color = TextSecondary, fontSize = 10.sp)
            }
            if (entry.state == OrderState.CONFIRMED) {
                Text(
                    if (entry.protectionVerified) "Exchange protection verified" else "Exchange protection not yet verified",
                    color = if (entry.protectionVerified) BullCyan else BearRed,
                    fontWeight = FontWeight.Bold,
                    fontSize = 10.sp
                )
            }
            entry.trailingStopPrice?.let { stop ->
                Text("Trailing profit stop: ${String.format(Locale.US, "%.6f", stop)}", color = BullCyan, fontSize = 10.sp)
            }
        }
    }
}

/** Tells the user the bots keep trading off-screen, and offers the battery exemption that makes it reliable on locked phones. */
@Composable
private fun BackgroundRunCard(running: Boolean) {
    val context = LocalContext.current
    var exempt by remember { mutableStateOf(BackgroundRunSupport.isIgnoringBatteryOptimizations(context)) }
    LaunchedEffect(Unit) {
        while (true) {
            exempt = BackgroundRunSupport.isIgnoringBatteryOptimizations(context)
            delay(2000)
        }
    }
    Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                text = if (running) "Background run ON — the bots keep trading when you switch tabs, leave the app or lock the phone. Stop here or from the notification."
                else "Once Auto is on, the bots keep trading when you switch tabs, leave the app or lock the phone.",
                color = if (running) BullCyan else TextSecondary,
                fontSize = 10.sp
            )
            if (!exempt) {
                Text(
                    text = "Allow unrestricted battery use (recommended)",
                    color = BullCyan,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.clickable {
                        try {
                            context.startActivity(BackgroundRunSupport.requestIntent(context))
                        } catch (e: Exception) {
                            try { context.startActivity(BackgroundRunSupport.fallbackIntent()) } catch (_: Exception) { /* no settings screen available */ }
                        }
                    }
                )
                Text("Without it, some phones pause the network while the screen is locked.", color = TextSecondary, fontSize = 9.sp)
            }
        }
    }
}

@Composable
private fun DemoOrderRow(order: DemoOrderSummary) {
    Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text("${order.symbol} ${order.side} · DEMO", color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                Text(order.status.replace('_', ' '), color = BullCyan, fontWeight = FontWeight.Bold, fontSize = 11.sp)
            }
            Text("Fill ${figurePrice(order.fillPrice)} · Qty ${figureQty(order.quantity)} · Notional ${figureUsd(order.notionalUsd)}",
                color = TextSecondary, fontSize = 10.sp)
        }
    }
}

@Composable
private fun DemoResultRow(trade: DemoTradeSummary) {
    Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text("${trade.symbol} ${trade.side} · DEMO", color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                Text("Net ${figureSigned(trade.realisedPnlUsdt)}", color = FigureColors.signedValue(trade.realisedPnlUsdt), fontWeight = FontWeight.Bold, fontSize = 11.sp)
            }
            Text("Entry ${figurePrice(trade.entryPrice)} → Exit ${figurePrice(trade.exitPrice)}", color = TextSecondary, fontSize = 10.sp)
        }
    }
}

private fun tabTone(key: String): Color = when (key) {
    "Positions" -> Tone.GO.label
    "Orders" -> Tone.EDIT.label
    "Results" -> Tone.SHARE.label
    "Bots" -> Tone.INFO.label
    else -> Tone.PLAIN.label
}

private fun formatCapital(value: Double): String =
    if (value % 1.0 == 0.0) value.toLong().toString() else value.toString()

private fun bookPriceText(p: Double): String = when {
    p >= 1000.0 -> String.format(Locale.US, "%,.1f", p)
    p >= 1.0 -> String.format(Locale.US, "%.4f", p)
    else -> String.format(Locale.US, "%.6f", p)
}

private fun compactQty(q: Double): String = when {
    q >= 1_000_000.0 -> String.format(Locale.US, "%.2fM", q / 1_000_000.0)
    q >= 1_000.0 -> String.format(Locale.US, "%.2fK", q / 1_000.0)
    else -> String.format(Locale.US, "%.3f", q)
}
