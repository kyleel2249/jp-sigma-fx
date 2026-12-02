package com.scalper.bot.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.AppGraph
import com.scalper.bot.agents.AgentCycleRunner
import com.scalper.bot.agents.CycleDecision
import com.scalper.bot.agents.CycleReport
import com.scalper.bot.data.ExecutionRepository
import com.scalper.bot.data.MarketRepository
import com.scalper.bot.data.OrderBook
import com.scalper.bot.data.Ticker
import com.scalper.bot.data.TradingModeStore
import com.scalper.bot.engine.*
import com.scalper.bot.risk.OrderIntent
import com.scalper.bot.ui.theme.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.util.Locale
import kotlin.math.max
import kotlin.random.Random

private data class BookLevel(val price: String, val qty: String, val isAsk: Boolean)

@Composable
fun TradeScreen(
    initialSymbol: String = "BTCUSDT",
    initialBroker: String = "Bybit"
) {
    val weekendNow = remember { AutonomousTradeEngine.isWeekend(LocalDate.now()) }

    var topMode by remember { mutableStateOf("Perps") }
    var executionMode by remember { mutableStateOf(TradingModeStore.current()) }
    val orderScope = rememberCoroutineScope()
    var submittingManual by remember { mutableStateOf(false) }
    var liveOrderNotice by remember { mutableStateOf(TradingModeStore.pendingLiveOrder().orEmpty()) }
    var isAutoRunning by remember { mutableStateOf(false) }
    var capitalInput by remember { mutableStateOf("1") }
    val selectedCapital = remember(capitalInput) {
        max(1.0, capitalInput.toDoubleOrNull() ?: 1.0)
    }

    var marginMode by remember { mutableStateOf("Cross") }
    var leverage by remember { mutableIntStateOf(20) }
    var sideTab by remember { mutableStateOf("Open") }
    var orderType by remember { mutableStateOf("Limit") }
    var limitPrice by remember { mutableStateOf("") }
    var tpSlEnabled by remember { mutableStateOf(true) }
    var tpPct by remember { mutableStateOf("0.45") }
    var slPct by remember { mutableStateOf("0.20") }
    var protectCapital by remember { mutableStateOf(true) }

    var selectedBot by remember { mutableStateOf(ScalperBotPersona.CIPHER) }
    var selectedAlphaAgent by remember { mutableStateOf(AlphaAgentPersona.ATLAS) }
    var activePair by remember { mutableStateOf(initialSymbol) }
    var activeBroker by remember { mutableStateOf(initialBroker) }
    var activePosition by remember { mutableStateOf<ActiveScalpPosition?>(null) }
    var bottomPanelTab by remember { mutableStateOf("Positions") }

    val logs = remember {
        mutableStateListOf(
            "[INIT] Capital floor set to $1.00 minimum with capital-protection guard.",
            if (weekendNow) "[WEEKEND GUARD] Sat/Sun detected: auto-execution paused."
            else "[SCANNER READY] Weekday session active: random 1-pair-at-a-time scalper ready."
        )
    }

    var activeStrategyId by remember { mutableStateOf<String?>(null) }
    var activeCycle by remember { mutableStateOf<CycleReport?>(null) }
    var activeTpSl by remember { mutableStateOf<Pair<Double, Double>?>(null) }

    fun submitManualOrder(side: String) {
        if (activePosition != null) { logs.add(0, "[ORDER BLOCKED] Close the existing Demo position first."); return }
        if (submittingManual) return
        if (executionMode == TradingModeStore.LIVE && TradingModeStore.pendingLiveOrder() != null) {
            logs.add(0, "[LIVE SAFETY] Reconcile the previous Live order in the broker terminal before submitting another.")
            return
        }
        orderScope.launch {
            submittingManual = true
            try {
                val price = MarketRepository.lastPrice(activePair, activeBroker)
                if (price == null || !price.isFinite() || price <= 0.0) {
                    logs.add(0, "[ORDER BLOCKED] No fresh broker price for $activePair ($activeBroker). No order was submitted.")
                    return@launch
                }
                val tp = tpPct.toDoubleOrNull() ?: 0.45
                val sl = slPct.toDoubleOrNull() ?: 0.20
                val intent = OrderIntent(activePair, activeBroker, side, selectedCapital, leverage, tp, sl)
                if (executionMode == TradingModeStore.DEMO && selectedCapital > TradingModeStore.demoBalanceUsd()) {
                    logs.add(0, "[DEMO RISK BLOCKED] Capital exceeds available Demo equity.")
                    return@launch
                }
                val verdict = AppGraph.riskGuardFor(executionMode).evaluate(intent)
                if (!verdict.allowed) { logs.add(0, "[RISK BLOCKED] " + verdict.reasons.joinToString(" ")); return@launch }
                val result = ExecutionRepository.placeOrder(intent, requestedMode = executionMode)
                if (!result.accepted) { logs.add(0, "[ORDER REJECTED] ${result.message}"); return@launch }
                if (executionMode == TradingModeStore.DEMO) {
                    val candidate = TradableCandidate(activePair, activeBroker, "Perp", price, true, true, if (side == "LONG") TradeSignalType.BUY else TradeSignalType.SELL, 88, "Live broker quote")
                    val state = AutonomousTradeState(selectedCapitalUsd = selectedCapital, leverage = leverage, tpPercent = tp, slPercent = sl, protectCapitalMode = protectCapital, activeBot = selectedBot)
                    activeTpSl = tp to sl
                    activePosition = AutonomousTradeEngine.openScalpPosition(state, candidate, side)
                    logs.add(0, "[DEMO OPEN] $side $activePair at $price using live market data; simulated fill only.")
                } else {
                    val summary = "$activePair $side • ${result.exchangeOrderId ?: "accepted; ID unavailable"}"
                    TradingModeStore.setPendingLiveOrder(summary)
                    liveOrderNotice = summary
                    isAutoRunning = false
                    logs.add(0, "[LIVE ORDER ACCEPTED] $summary. Exchange TP/SL is active; no local simulated position or synthetic close will be reported.")
                }
            } catch (e: Exception) { logs.add(0, "[ORDER ERROR] ${e.message ?: "Unexpected order failure"}") }
            finally { submittingManual = false }
        }
    }
    var liveBook by remember { mutableStateOf<OrderBook?>(null) }
    var liveTicker by remember { mutableStateOf<Ticker?>(null) }
    // Live quote + depth for the active pair. Demo and Live both read real market data; nothing here is simulated.
    LaunchedEffect(activePair, activeBroker) {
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

    val candidates = remember {
        listOf(
            TradableCandidate("BTCUSDT", "Bybit", "Perp", 94357.0, true, true, TradeSignalType.ALPHA_BUY, 89, "-0.012% / 4h"),
            TradableCandidate("ETHUSDT", "Bitget", "Perp", 3312.4, true, true, TradeSignalType.BUY, 84, "+0.008% / 4h"),
            TradableCandidate("XAUUSD", "MT5", "Metal", 2656.87, true, true, TradeSignalType.LIQ_SWEEP_LONG, 88, "Swap Long -4.2"),
            TradableCandidate("EURUSD", "MT5", "Forex", 1.0842, true, true, TradeSignalType.BUY, 81, "Swap Long -1.8"),
            TradableCandidate("US100", "MT5", "Index", 21147.4, true, true, TradeSignalType.ALPHA_BUY, 86, "Index CFD"),
            TradableCandidate("SOLUSDT", "Bybit", "Perp", 238.15, true, true, TradeSignalType.BUY, 85, "+0.010% / 4h")
        )
    }

    LaunchedEffect(isAutoRunning, activePosition, selectedCapital, executionMode) {
        while (isAutoRunning) {
            if (executionMode == TradingModeStore.LIVE && TradingModeStore.pendingLiveOrder() != null) { isAutoRunning = false; logs.add(0, "[LIVE SAFETY] Auto trading paused pending broker reconciliation."); break }
            delay(3000L)
            if (AutonomousTradeEngine.isWeekend()) {
                isAutoRunning = false
                logs.add(0, "[AUTO PAUSED] Saturday/Sunday restriction active — no new auto trades.")
                break
            }

            if (activePosition == null) {
                val pickedCandidate = AutonomousTradeEngine.scanAndPickRandomPair(candidates)
                val picked = pickedCandidate?.let { candidate -> MarketRepository.lastPrice(candidate.symbol, candidate.broker)?.let { candidate.copy(price = it) } }
                if (picked != null) {
                    // Agent cycle: research -> code -> test -> trade -> review. Runs on every pick.
                    val cycle = AgentCycleRunner.run(picked.symbol, picked.broker, selectedCapital, leverage, selectedBot.botName)
                    var strategySide: String? = null
                    var proceed = true
                    if (cycle == null) {
                        logs.add(0, "[AGENTS] No fresh broker candles for ${picked.symbol}; entry blocked. Demo requires live market data.")
                        proceed = false
                    } else {
                        cycle.phases.asReversed().forEach { logs.add(0, "[${it.role.label.uppercase()}] ${it.text}") }
                        if (cycle.decision == CycleDecision.TRADE) {
                            strategySide = cycle.side
                            activeTpSl = cycle.intent?.let { it.tpPercent to it.slPercent }
                            activeStrategyId = cycle.chosen?.spec?.id
                            activeCycle = cycle
                        } else {
                            proceed = false
                        }
                    }
                    if (proceed) {
                    val side = strategySide ?: if (picked.signal in setOf(
                            TradeSignalType.BUY,
                            TradeSignalType.ALPHA_BUY,
                            TradeSignalType.LIQ_SWEEP_LONG
                        )
                    ) "LONG" else "SHORT"

                    activePair = picked.symbol
                    activeBroker = picked.broker
                    limitPrice = picked.price.toString()

                    val tradeState = AutonomousTradeState(
                        isAutoExecutionEnabled = true,
                        isWeekendBlocked = false,
                        selectedCapitalUsd = selectedCapital,
                        leverage = leverage,
                        marginMode = marginMode,
                        orderType = orderType,
                        tpSlEnabled = tpSlEnabled,
                        tpPercent = tpPct.toDoubleOrNull() ?: 0.45,
                        slPercent = slPct.toDoubleOrNull() ?: 0.20,
                        protectCapitalMode = protectCapital,
                        activeBot = selectedBot,
                        activeAlphaAgent = selectedAlphaAgent,
                        currentlySelectedPair = picked.symbol,
                        currentlySelectedBroker = picked.broker
                    )

                    val intent = OrderIntent(
                        symbol = picked.symbol,
                        broker = picked.broker,
                        side = side,
                        capitalUsd = selectedCapital,
                        leverage = leverage,
                        tpPercent = activeTpSl?.first ?: (tpPct.toDoubleOrNull() ?: 0.45),
                        slPercent = activeTpSl?.second ?: (slPct.toDoubleOrNull() ?: 0.20)
                    )
                    if (executionMode == TradingModeStore.DEMO && selectedCapital > TradingModeStore.demoBalanceUsd()) {
                        logs.add(0, "[DEMO RISK BLOCKED] Capital exceeds available Demo equity.")
                        isAutoRunning = false
                        continue
                    }
                    val verdict = AppGraph.riskGuard.evaluate(intent)
                    if (!verdict.allowed) {
                        logs.add(0, "[RISK BLOCKED] " + verdict.reasons.joinToString(" "))
                        activeStrategyId = null
                        activeTpSl = null
                        activeCycle = null
                        isAutoRunning = false
                    } else {
                        val exec = ExecutionRepository.placeOrder(intent, requestedMode = executionMode)
                        if (!exec.accepted) {
                            logs.add(0, "[ORDER REJECTED] ${exec.message}")
                            activeStrategyId = null
                            activeTpSl = null
                            activeCycle = null
                        } else if (executionMode == TradingModeStore.DEMO) {
                            logs.add(0, "[ORDER DEMO] ${exec.message}")
                            val opened = AutonomousTradeEngine.openScalpPosition(tradeState, picked, side)
                            activePosition = opened
                            logs.add(0, "[DEMO OPEN] ${opened.botName} picked ${opened.symbol} (${opened.broker}) $side with ${String.format("%.2f", opened.allocatedCapitalUsd)}")
                        } else {
                            val summary = "${picked.symbol} $side • ${exec.exchangeOrderId ?: "accepted; ID unavailable"}"
                            TradingModeStore.setPendingLiveOrder(summary)
                            liveOrderNotice = summary
                            isAutoRunning = false
                            logs.add(0, "[LIVE ORDER ACCEPTED] $summary. Bot paused pending broker reconciliation; no synthetic position/PnL will be generated.")
                        }
                    }
                    }
                } else {
                    logs.add(0, "[SCAN] No candidate has a fresh broker price and favorable conditions; re-scanning...")
                }
            } else {
                val pos = activePosition!!
                val live = MarketRepository.lastPrice(pos.symbol, pos.broker)
                val deltaPct = if (live != null && pos.entryPrice > 0.0) {
                    val raw = (live / pos.entryPrice - 1.0) * 100.0
                    if (pos.side == "SHORT") -raw else raw
                } else {
                    0.0 // Never fabricate a price move when the broker feed is unavailable.
                }
                if (live == null) logs.add(0, "[MARKET DATA STALE] ${pos.symbol}: waiting for the next broker quote; PnL and exits are not simulated.")
                val nextPrice = live ?: pos.currentPrice
                val pnlUsd = pos.allocatedCapitalUsd * (deltaPct / 100.0) * leverage

                val hitTp = deltaPct >= (activeTpSl?.first ?: (tpPct.toDoubleOrNull() ?: 0.45))
                val hitSl = deltaPct <= -(activeTpSl?.second ?: (slPct.toDoubleOrNull() ?: 0.20))

                if (hitTp || hitSl) {
                    val reason = if (hitTp) "TP HIT" else "CAPITAL GUARD SL"
                    logs.add(
                        0,
                        "[CLOSED • $reason] ${pos.symbol} ${pos.side} | PnL: ${String.format("%+.4f", pnlUsd)} USDT"
                    )
                    AppGraph.riskGuardFor(executionMode).recordRealized(pnlUsd)
                    if (executionMode == TradingModeStore.DEMO) TradingModeStore.recordDemoRealized(pnlUsd)
                    val rep = AppGraph.hub.onTradeClosed(pos.symbol, pos.broker, pos.side, pos.entryPrice, nextPrice, deltaPct, pnlUsd, reason, activeCycle, activeStrategyId, executionMode)
                    logs.add(0, "[REPORT] " + rep.notes.joinToString(" "))
                    activeCycle = null
                    activeStrategyId = null
                    activeTpSl = null
                    activePosition = null
                } else {
                    activePosition = pos.copy(
                        currentPrice = nextPrice,
                        unrealizedPnlUsd = pnlUsd
                    )
                }
            }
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

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(BgBlack)
            .padding(horizontal = 14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        item {
            Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                Row(modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Column {
                        Text("Execution account", color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                        Text(if (executionMode == TradingModeStore.DEMO) "Live prices • simulated fills • Demo equity ${String.format("%.2f", TradingModeStore.demoBalanceUsd())}" else "Live account • server permission required", color = TextSecondary, fontSize = 10.sp)
                        if (liveOrderNotice.isNotBlank()) {
                            Text("LIVE ORDER AWAITING RECONCILIATION: $liveOrderNotice", color = BearRed, fontSize = 10.sp)
                            Text("Verify its status and attached protection in your broker terminal, then acknowledge below.", color = TextSecondary, fontSize = 9.sp)
                            Text("Acknowledge broker check", color = BullCyan, fontSize = 10.sp, modifier = Modifier.clickable {
                                TradingModeStore.clearPendingLiveOrder(); liveOrderNotice = ""
                                logs.add(0, "[LIVE SAFETY] Broker reconciliation acknowledged; new orders may be submitted.")
                            })
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        listOf(TradingModeStore.DEMO, TradingModeStore.LIVE).forEach { mode ->
                            val selected = executionMode == mode
                            val canSwitch = activePosition == null && liveOrderNotice.isBlank() && !submittingManual && !isAutoRunning
                            Surface(color = if (selected) BullCyan else SurfacePill, shape = RoundedCornerShape(8.dp), modifier = Modifier.clickable(enabled = canSwitch) {
                                executionMode = mode
                                TradingModeStore.set(mode)
                                logs.add(0, "[ACCOUNT] Switched to ${mode.uppercase()} mode. Existing Live server settings were not changed.")
                            }) {
                                Text(mode.uppercase(), color = if (selected) BgBlack else TextPrimary, fontSize = 11.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp))
                            }
                        }
                    }
                }
            }
        }
        item {
            Row(
                modifier = Modifier.fillMaxWidth().padding(top = 10.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                    listOf("Perps", "Spot", "AutoBot").forEach { mode ->
                        val active = topMode == mode
                        Text(
                            text = mode,
                            color = if (active) TextPrimary else TextSecondary,
                            fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
                            fontSize = 15.sp,
                            modifier = Modifier.clickable { topMode = mode }
                        )
                    }
                }

                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = if (weekendNow) "Sat/Sun Lock" else if (isAutoRunning) "Auto ON" else "Auto OFF",
                        color = if (weekendNow) BearRed else if (isAutoRunning) BullCyan else TextSecondary,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold
                    )
                    Spacer(Modifier.width(6.dp))
                    Switch(
                        checked = isAutoRunning && !weekendNow,
                        enabled = !weekendNow,
                        onCheckedChange = { enabled ->
                            isAutoRunning = enabled
                            logs.add(
                                0,
                                if (enabled) "[AUTO STARTED] Scanning favorable pairs one at a time (min $1 capital)."
                                else "[AUTO STOPPED] Autonomous execution paused."
                            )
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
                        text = if (weekendNow) "Weekend Pause (Sat/Sun) • Capital Guard Active"
                        else if (activePosition != null) "Active Scalp: ${activePosition!!.symbol} (${activePosition!!.side})"
                        else "Random 1-Pair Scanner • Favorable Regime Required",
                        color = if (weekendNow) BearRed else BullCyan,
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

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.clickable { tpSlEnabled = !tpSlEnabled }
                        ) {
                            Checkbox(
                                checked = tpSlEnabled,
                                onCheckedChange = { tpSlEnabled = it },
                                colors = CheckboxDefaults.colors(checkedColor = BullCyan)
                            )
                            Text("TP/SL", color = TextPrimary, fontSize = 12.sp)
                        }

                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.clickable { protectCapital = !protectCapital }
                        ) {
                            Checkbox(
                                checked = protectCapital,
                                onCheckedChange = { protectCapital = it },
                                colors = CheckboxDefaults.colors(checkedColor = BullCyan)
                            )
                            Text("CapGuard", color = BullCyan, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                        }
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

                    Button(
                        onClick = { submitManualOrder("LONG") },
                        enabled = !submittingManual && activePosition == null && !(executionMode == TradingModeStore.LIVE && liveOrderNotice.isNotBlank()),
                        colors = ButtonDefaults.buttonColors(containerColor = BullCyan, contentColor = BgBlack),
                        shape = RoundedCornerShape(20.dp),
                        modifier = Modifier.fillMaxWidth().height(42.dp)
                    ) {
                        Text("Open long", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                    }

                    Button(
                        onClick = { submitManualOrder("SHORT") },
                        enabled = !submittingManual && activePosition == null && !(executionMode == TradingModeStore.LIVE && liveOrderNotice.isNotBlank()),
                        colors = ButtonDefaults.buttonColors(containerColor = BearRed, contentColor = Color.White),
                        shape = RoundedCornerShape(20.dp),
                        modifier = Modifier.fillMaxWidth().height(42.dp)
                    ) {
                        Text("Open short", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                    }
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

        item {
            Row(
                modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    val posCount = if (activePosition != null) 1 else 0
                    listOf(
                        "Positions" to "Positions($posCount)",
                        "Orders" to "Orders(0)",
                        "Bots" to "Bots(16)",
                        "Logs" to "Logs"
                    ).forEach { (key, label) ->
                        val sel = bottomPanelTab == key
                        Text(
                            text = label,
                            color = if (sel) TextPrimary else TextSecondary,
                            fontWeight = if (sel) FontWeight.Bold else FontWeight.Medium,
                            fontSize = 13.sp,
                            modifier = Modifier.clickable { bottomPanelTab = key }
                        )
                    }
                }

                if (activePosition != null) {
                    Text(
                        text = "Close All",
                        color = BearRed,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.clickable {
                            val p = activePosition!!
                            val dir = if (p.side == "SHORT") -1.0 else 1.0
                            val pct = if (p.entryPrice > 0.0) dir * (p.currentPrice / p.entryPrice - 1.0) * 100.0 else 0.0
                            logs.add(0, "[MANUAL CLOSE] Closed ${p.symbol}")
                            val rep = AppGraph.hub.onTradeClosed(p.symbol, p.broker, p.side, p.entryPrice, p.currentPrice, pct, p.unrealizedPnlUsd, "MANUAL", activeCycle, activeStrategyId, executionMode)
                            logs.add(0, "[REPORT] " + rep.notes.joinToString(" "))
                            AppGraph.riskGuardFor(executionMode).recordRealized(p.unrealizedPnlUsd)
                            if (executionMode == TradingModeStore.DEMO) TradingModeStore.recordDemoRealized(p.unrealizedPnlUsd)
                            activeStrategyId = null
                            activeTpSl = null
                            activeCycle = null
                            activePosition = null
                        }
                    )
                }
            }
        }

        when (bottomPanelTab) {
            "Positions" -> {
                item {
                    val pos = activePosition
                    if (pos == null) {
                        Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                            Text(
                                text = if (isAutoRunning) "Scanning favorable markets at random (1 pair at a time)..."
                                else "No open scalp positions. Set capital (>= $1) or enable Auto.",
                                color = TextSecondary,
                                fontSize = 12.sp,
                                modifier = Modifier.padding(14.dp)
                            )
                        }
                    } else {
                        Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                            Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text("${pos.symbol} • ${pos.side} (${pos.botName})", color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                                    Text(
                                        text = "${String.format("%+.4f", pos.unrealizedPnlUsd)} USDT",
                                        color = if (pos.unrealizedPnlUsd >= 0) BullCyan else BearRed,
                                        fontWeight = FontWeight.Bold,
                                        fontSize = 14.sp
                                    )
                                }
                                Text(
                                    text = "Cap: $${String.format("%.2f", pos.allocatedCapitalUsd)} | Entry: ${String.format("%.2f", pos.entryPrice)} | Mark: ${String.format("%.2f", pos.currentPrice)}",
                                    color = TextSecondary,
                                    fontSize = 11.sp
                                )
                                Text(
                                    text = "SL: ${String.format("%.2f", pos.stopLossPrice)} | TP: ${String.format("%.2f", pos.takeProfitPrice)} | Capital Guard: ${if (pos.capitalProtected) "ON" else "OFF"}",
                                    color = BullCyan,
                                    fontSize = 11.sp
                                )
                            }
                        }
                    }
                }
            }

            "Bots" -> {
                item {
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        items(ScalperBotPersona.entries) { bot ->
                            val sel = bot == selectedBot
                            Surface(
                                color = if (sel) SurfacePill else CardDark,
                                shape = RoundedCornerShape(8.dp),
                                modifier = Modifier.clickable {
                                    selectedBot = bot
                                    logs.add(0, "[BOT] Switched active scalper to ${bot.botName}")
                                }
                            ) {
                                Text(
                                    text = bot.botName,
                                    color = if (sel) BullCyan else TextPrimary,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp)
                                )
                            }
                        }
                    }
                }
                item {
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        items(AlphaAgentPersona.entries) { agent ->
                            val sel = agent == selectedAlphaAgent
                            Surface(
                                color = if (sel) SurfacePill else CardDark,
                                shape = RoundedCornerShape(8.dp),
                                modifier = Modifier.clickable {
                                    selectedAlphaAgent = agent
                                    logs.add(0, "[AGENT] Switched active risk/regime agent to ${agent.agentName}")
                                }
                            ) {
                                Text(
                                    text = agent.agentName,
                                    color = if (sel) Color(0xFFF0B90B) else TextPrimary,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp)
                                )
                            }
                        }
                    }
                }
            }

            else -> {
                items(logs) { line ->
                    Text(
                        text = line,
                        color = if (line.contains("OPEN") || line.contains("TP HIT") || line.contains("READY")) BullCyan
                        else if (line.contains("WEEKEND") || line.contains("SL") || line.contains("CLOSE")) BearRed
                        else TextSecondary,
                        fontSize = 11.sp,
                        fontFamily = FontFamily.Monospace
                    )
                }
            }
        }
    }
}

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
