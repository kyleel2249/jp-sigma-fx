package com.scalper.bot.ui.screens

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Bolt
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.engine.*
import com.scalper.bot.ui.theme.*
import kotlin.math.max
import kotlin.math.min

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MarketScreen(onDeployToBot: (String, String, String) -> Unit = { _, _, _ -> }) {
    val topCategories = listOf("Favorites", "Forex", "Perps", "Indices", "Metals", "Commodities")
    var selectedCategory by remember { mutableStateOf("Metals") }
    var selectedAsset by remember { mutableStateOf("XAUUSD") }
    var selectedBroker by remember { mutableStateOf("MT5") }
    var selectedTimeframe by remember { mutableStateOf("1m") }

    var activeEngines by remember {
        mutableStateOf(
            setOf(
                EngineSuite.LIQUIDITY_FVG,
                EngineSuite.SMC_PRO,
                EngineSuite.GAINZ_V2,
                EngineSuite.GAINZ_ALPHA,
                EngineSuite.LIQ_INTEL
            )
        )
    }

    var enabledModules by remember {
        mutableStateOf(
            setOf(
                StrategyModule.SMC_CORE,
                StrategyModule.FVG,
                StrategyModule.LIQUIDITY_SWEEP,
                StrategyModule.BOS,
                StrategyModule.CHOCH,
                StrategyModule.MSS,
                StrategyModule.ORDER_BLOCK,
                StrategyModule.FVG_LIQ_CONFLUENCE,
                StrategyModule.VWAP,
                StrategyModule.EMA_20_50,
                StrategyModule.RSI,
                StrategyModule.STOCH_RSI,
                StrategyModule.MACD,
                StrategyModule.SUPPORT_RESISTANCE,
                StrategyModule.TRENDLINE,
                StrategyModule.ROLLING_24H_HL,
                StrategyModule.SESSION_HL_FORECAST
            )
        )
    }

    var activeSubPane by remember { mutableStateOf("RSI") }
    var showStrategySheet by remember { mutableStateOf(false) }
    var selectedCandleIdx by remember { mutableIntStateOf(-1) }

    val intelSnapshot = remember(selectedAsset) {
        LiquidityIntelSnapshot(
            orderBookImbalancePct = 24.6f,
            fundingRatePct = 0.0112f,
            crossExchangeDelta = "Bybit +64% | Bitget +59%",
            smtDivergenceStatus = "Bullish SMT (XAU vs XAG)",
            mtfAlignment = "1m↑ 5m↑ 15m↑ (92%)",
            sessionBandForecast = "LDN: 3616.5 – 3648.0",
            correlationScore = 0.88f
        )
    }

    val rawCandles = remember(selectedAsset, selectedTimeframe) {
        listOf(
            CandleAnalysis("01:30", 3622.1f, 3625.4f, 3620.8f, 3624.5f, 410f, 3622.0f, 3620.5f, 3622.8f, 3628.0f, 3618.0f, 48.2f, 44f, 0.4f, 1200f, 2.4f, 1.1f),
            CandleAnalysis("01:31", 3624.5f, 3626.9f, 3623.1f, 3623.8f, 380f, 3622.4f, 3620.8f, 3623.1f, 3628.5f, 3618.5f, 46.5f, 41f, 0.2f, 1180f, 2.5f, 0.9f),
            CandleAnalysis("01:32", 3623.8f, 3624.2f, 3619.5f, 3620.1f, 590f, 3622.1f, 3620.9f, 3622.6f, 3627.9f, 3618.2f, 34.1f, 28f, -0.5f, 1120f, 2.7f, 1.4f),
            CandleAnalysis("01:33", 3620.1f, 3621.0f, 3617.4f, 3618.2f, 720f, 3621.5f, 3620.7f, 3621.9f, 3627.0f, 3617.0f, 27.4f, 18f, -0.8f, 1050f, 2.9f, 1.8f),
            CandleAnalysis("01:34", 3618.2f, 3623.6f, 3618.0f, 3622.9f, 840f, 3621.8f, 3620.9f, 3622.2f, 3627.2f, 3617.1f, 51.0f, 54f, 0.3f, 1190f, 3.1f, 2.1f),
            CandleAnalysis("01:35", 3622.9f, 3627.8f, 3622.4f, 3626.7f, 910f, 3622.6f, 3621.2f, 3623.0f, 3628.4f, 3617.8f, 61.3f, 71f, 0.9f, 1340f, 3.2f, 2.3f),
            CandleAnalysis("01:36", 3626.7f, 3630.5f, 3625.9f, 3629.8f, 780f, 3623.8f, 3621.7f, 3624.1f, 3630.8f, 3618.5f, 68.7f, 82f, 1.4f, 1490f, 3.0f, 1.9f),
            CandleAnalysis("01:37", 3629.8f, 3632.1f, 3628.4f, 3631.4f, 650f, 3625.0f, 3622.3f, 3625.2f, 3632.5f, 3619.2f, 74.2f, 88f, 1.6f, 1580f, 2.9f, 1.6f),
            CandleAnalysis("01:38", 3631.4f, 3631.8f, 3627.1f, 3627.9f, 520f, 3625.5f, 3622.6f, 3625.6f, 3632.2f, 3619.6f, 56.2f, 60f, 0.8f, 1510f, 2.8f, 1.2f),
            CandleAnalysis("01:39", 3627.9f, 3629.2f, 3624.8f, 3625.6f, 490f, 3625.6f, 3622.8f, 3625.6f, 3631.8f, 3619.8f, 49.0f, 45f, 0.3f, 1470f, 2.7f, 1.1f),
            CandleAnalysis("01:40", 3625.6f, 3628.9f, 3625.0f, 3628.4f, 680f, 3626.1f, 3623.1f, 3626.0f, 3632.0f, 3620.1f, 57.4f, 64f, 0.7f, 1590f, 2.8f, 1.5f),
            CandleAnalysis("01:41", 3628.4f, 3634.2f, 3628.1f, 3633.8f, 960f, 3627.4f, 3623.6f, 3626.9f, 3634.5f, 3620.5f, 69.5f, 81f, 1.5f, 1740f, 3.1f, 2.4f)
        )
    }

    val engineOutput = remember(rawCandles, activeEngines, enabledModules, intelSnapshot) {
        QuantitativeEngine.processMarketData(rawCandles, activeEngines, enabledModules, intelSnapshot)
    }

    val candles = engineOutput.analyzedCandles
    val activeCandle = if (selectedCandleIdx in candles.indices) candles[selectedCandleIdx] else candles.last()

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(BgBlack)
            .padding(horizontal = 14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        item {
            Row(
                modifier = Modifier.fillMaxWidth().padding(top = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Surface(
                    color = CardDark,
                    shape = RoundedCornerShape(20.dp),
                    modifier = Modifier.weight(1f).height(38.dp)
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(horizontal = 12.dp)) {
                        Icon(Icons.Default.Search, contentDescription = null, tint = TextSecondary, modifier = Modifier.size(17.dp))
                        Spacer(Modifier.width(8.dp))
                        Text("$selectedAsset • $selectedBroker", color = TextPrimary, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                    }
                }

                Surface(
                    color = CardDark,
                    shape = RoundedCornerShape(18.dp),
                    modifier = Modifier.height(38.dp).clickable { showStrategySheet = true }
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(horizontal = 10.dp)) {
                        Icon(Icons.Default.Tune, contentDescription = null, tint = Color(0xFFF0B90B), modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("${enabledModules.size}/28", color = TextPrimary, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                    }
                }

                Button(
                    onClick = { onDeployToBot(selectedAsset, selectedBroker, "GainzAlpha + SMC/FVG") },
                    colors = ButtonDefaults.buttonColors(containerColor = BullCyan, contentColor = BgBlack),
                    contentPadding = PaddingValues(horizontal = 12.dp),
                    shape = RoundedCornerShape(18.dp),
                    modifier = Modifier.height(38.dp)
                ) {
                    Icon(Icons.Default.Bolt, contentDescription = null, modifier = Modifier.size(15.dp))
                    Text("Scalp", fontWeight = FontWeight.Bold, fontSize = 12.sp)
                }
            }
        }

        item {
            LazyRow(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                items(topCategories) { cat ->
                    val isSelected = cat == selectedCategory
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        modifier = Modifier.clickable { selectedCategory = cat }
                    ) {
                        Text(
                            text = cat,
                            color = if (isSelected) TextPrimary else TextSecondary,
                            fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Normal,
                            fontSize = 14.sp
                        )
                        Spacer(Modifier.height(3.dp))
                        Box(Modifier.width(18.dp).height(2.5.dp).background(if (isSelected) TextPrimary else Color.Transparent))
                    }
                }
            }
        }

        item {
            LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                items(EngineSuite.entries) { engine ->
                    val isActive = engine in activeEngines
                    Surface(
                        color = if (isActive) SurfacePill else CardDark,
                        shape = RoundedCornerShape(8.dp),
                        modifier = Modifier.clickable {
                            activeEngines = if (isActive) activeEngines - engine else activeEngines + engine
                        }
                    ) {
                        Text(
                            text = engine.tag,
                            color = if (isActive) BullCyan else TextSecondary,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 9.dp, vertical = 5.dp)
                        )
                    }
                }
            }
        }

        if (EngineSuite.LIQ_INTEL in activeEngines) {
            item {
                Surface(color = CardDark, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text("LIQUIDITY MARKET INTELLIGENCE", color = Color(0xFFF0B90B), fontSize = 10.sp, fontWeight = FontWeight.Bold)
                            Text("MTF: ${intelSnapshot.mtfAlignment}", color = BullCyan, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                        }
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            IntelMetric("OB Imbalance", "+${intelSnapshot.orderBookImbalancePct}%", true)
                            IntelMetric("Funding", "${intelSnapshot.fundingRatePct}%", true)
                            IntelMetric("RVOL / ATR", "${activeCandle.rvol}x / ${activeCandle.atr}", true)
                        }
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(intelSnapshot.smtDivergenceStatus, color = TextSecondary, fontSize = 10.sp)
                            Text(intelSnapshot.sessionBandForecast, color = TextSecondary, fontSize = 10.sp)
                        }
                    }
                }
            }
        }

        item {
            Surface(color = CardDark, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
                Column(modifier = Modifier.padding(12.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(selectedAsset, color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                                Spacer(Modifier.width(6.dp))
                                Surface(color = SurfacePill, shape = RoundedCornerShape(4.dp)) {
                                    Text(
                                        "Score ${activeCandle.confidenceScore}%",
                                        color = BullCyan,
                                        fontSize = 10.sp,
                                        fontWeight = FontWeight.Bold,
                                        modifier = Modifier.padding(horizontal = 5.dp, vertical = 2.dp)
                                    )
                                }
                            }
                            Text(
                                "O:${activeCandle.open} H:${activeCandle.high} L:${activeCandle.low} C:${activeCandle.close}",
                                color = TextSecondary,
                                fontSize = 10.sp
                            )
                        }
                        Column(horizontalAlignment = Alignment.End) {
                            Text(
                                String.format("%.2f", activeCandle.close),
                                color = if (activeCandle.close >= activeCandle.open) BullCyan else BearRed,
                                fontWeight = FontWeight.Bold,
                                fontSize = 18.sp
                            )
                            Text("VWAP: ${activeCandle.vwap}", color = Color(0xFF3861FB), fontSize = 10.sp)
                        }
                    }

                    Spacer(Modifier.height(8.dp))

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                            listOf("15s", "1m", "5m", "15m").forEach { tf ->
                                ChartChip(tf, selectedTimeframe == tf, TextPrimary) { selectedTimeframe = tf }
                            }
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                            ChartChip("FVG/OB", StrategyModule.FVG in enabledModules, BullCyan) {
                                enabledModules = toggleModule(enabledModules, StrategyModule.FVG)
                                enabledModules = toggleModule(enabledModules, StrategyModule.ORDER_BLOCK)
                            }
                            ChartChip("EMA", StrategyModule.EMA_20_50 in enabledModules, Color(0xFFF0B90B)) {
                                enabledModules = toggleModule(enabledModules, StrategyModule.EMA_20_50)
                            }
                            ChartChip("VWAP", StrategyModule.VWAP in enabledModules, Color(0xFF3861FB)) {
                                enabledModules = toggleModule(enabledModules, StrategyModule.VWAP)
                            }
                            ChartChip("BB", StrategyModule.BOLLINGER_BANDS in enabledModules, Color(0xFFA855F7)) {
                                enabledModules = toggleModule(enabledModules, StrategyModule.BOLLINGER_BANDS)
                            }
                        }
                    }

                    Spacer(Modifier.height(10.dp))

                    AdvancedQuantCanvas(
                        output = engineOutput,
                        enabledModules = enabledModules,
                        onCandleTapped = { selectedCandleIdx = it },
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(235.dp)
                    )

                    Spacer(Modifier.height(8.dp))

                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        listOf("RSI", "STOCH", "MACD", "OBV", "ATR").forEach { pane ->
                            ChartChip(pane, activeSubPane == pane, BullCyan) { activeSubPane = pane }
                        }
                    }

                    Spacer(Modifier.height(6.dp))

                    OscillatorSubPane(
                        candles = candles,
                        mode = activeSubPane,
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(52.dp)
                    )
                }
            }
        }

        item {
            Text("Cross-Exchange & Correlated Markets (#15, #28)", color = TextSecondary, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
        }
        item {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                RelatedRow("XAUT/USDT", "Spot • Bitget (Corr +0.98)", "3,625.15", "-1.07%", false) {
                    selectedAsset = "XAUT/USDT"; selectedBroker = "Bitget"
                }
                RelatedRow("XAUUSDT", "Perp • Bybit (Funding 0.011%)", "3,639.44", "+1.00%", true) {
                    selectedAsset = "XAUUSDT"; selectedBroker = "Bybit"
                }
                RelatedRow("XAUUSD.s", "CFD • MT5 Live", "3,633.80", "+0.61%", true) {
                    selectedAsset = "XAUUSD.s"; selectedBroker = "MT5"
                }
            }
        }
    }

    if (showStrategySheet) {
        ModalBottomSheet(
            onDismissRequest = { showStrategySheet = false },
            containerColor = CardDark
        ) {
            LazyColumn(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                item {
                    Text("28 Strategies & Indicators Matrix", color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 18.sp)
                    Text("Toggle modules active in the live candlestick & scalping engine", color = TextSecondary, fontSize = 12.sp)
                }
                StrategyCategory.entries.forEach { cat ->
                    item {
                        Text(cat.title, color = BullCyan, fontWeight = FontWeight.Bold, fontSize = 13.sp, modifier = Modifier.padding(top = 6.dp))
                    }
                    val modulesInCat = StrategyModule.entries.filter { it.category == cat }
                    items(modulesInCat) { mod ->
                        Row(
                            modifier = Modifier.fillMaxWidth().clickable {
                                enabledModules = toggleModule(enabledModules, mod)
                            }.padding(vertical = 4.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text("${mod.id}. ${mod.title}", color = TextPrimary, fontSize = 13.sp)
                            Switch(
                                checked = mod in enabledModules,
                                onCheckedChange = { enabledModules = toggleModule(enabledModules, mod) },
                                colors = SwitchDefaults.colors(checkedTrackColor = BullCyan, checkedThumbColor = Color.White)
                            )
                        }
                    }
                }
                item { Spacer(Modifier.height(24.dp)) }
            }
        }
    }
}

@Composable
fun AdvancedQuantCanvas(
    output: QuantitativeEngine.EngineOutput,
    enabledModules: Set<StrategyModule>,
    onCandleTapped: (Int) -> Unit,
    modifier: Modifier = Modifier
) {
    val candles = output.analyzedCandles
    if (candles.isEmpty()) return

    Canvas(
        modifier = modifier.pointerInput(candles) {
            detectTapGestures { offset ->
                val slot = size.width / candles.size
                onCandleTapped((offset.x / slot).toInt().coerceIn(0, candles.lastIndex))
            }
        }
    ) {
        val maxP = candles.maxOf { max(it.high, it.bbUpper) }
        val minP = candles.minOf { min(it.low, it.bbLower) }
        val range = (maxP - minP).coerceAtLeast(0.01f)
        fun yOf(price: Float): Float = size.height - ((price - minP) / range) * size.height

        val slotW = size.width / candles.size
        val bodyW = slotW * 0.60f

        output.fvgAndObZones.forEach { zone ->
            val left = zone.startIndex * slotW
            val right = (zone.endIndex + 1) * slotW
            val top = yOf(zone.topPrice)
            val bottom = yOf(zone.bottomPrice)
            val zoneColor = if (zone.isBullish) BullCyan else BearRed
            drawRect(
                color = zoneColor.copy(alpha = if (zone.isFvg) 0.18f else 0.28f),
                topLeft = Offset(left, top),
                size = Size((right - left).coerceAtLeast(4f), (bottom - top).coerceAtLeast(3f))
            )
        }

        val dash = PathEffect.dashPathEffect(floatArrayOf(10f, 6f), 0f)
        output.structureLines.forEach { line ->
            val y = yOf(line.price)
            val x1 = line.startIndex * slotW
            val x2 = (line.endIndex + 1) * slotW
            val c = if (line.isBullish) BullCyan else BearRed
            drawLine(c.copy(alpha = 0.75f), Offset(x1, y), Offset(x2, y), strokeWidth = 2f, pathEffect = dash)
        }

        output.supportLevels.forEach { sup ->
            drawLine(BullCyan.copy(alpha = 0.4f), Offset(0f, yOf(sup)), Offset(size.width, yOf(sup)), strokeWidth = 2f)
        }
        output.resistanceLevels.forEach { res ->
            drawLine(BearRed.copy(alpha = 0.4f), Offset(0f, yOf(res)), Offset(size.width, yOf(res)), strokeWidth = 2f)
        }
        if (StrategyModule.TRENDLINE in enabledModules && candles.size >= 4) {
            val lowIdx = candles.indices.minByOrNull { candles[it].low } ?: 0
            val endIdx = candles.lastIndex
            drawLine(
                color = Color(0xFFF0B90B).copy(alpha = 0.7f),
                start = Offset(lowIdx * slotW + slotW / 2f, yOf(candles[lowIdx].low)),
                end = Offset(endIdx * slotW + slotW / 2f, yOf(candles[endIdx].low)),
                strokeWidth = 2.5f
            )
        }

        val ema20Path = Path()
        val ema50Path = Path()
        val vwapPath = Path()
        val bbUpPath = Path()
        val bbLowPath = Path()

        val textPaint = android.graphics.Paint().apply {
            textSize = 22f
            isFakeBoldText = true
            textAlign = android.graphics.Paint.Align.CENTER
        }

        candles.forEachIndexed { i, c ->
            val cx = i * slotW + slotW / 2f
            val bull = c.close >= c.open
            val col = if (bull) BullCyan else BearRed

            drawLine(col, Offset(cx, yOf(c.high)), Offset(cx, yOf(c.low)), strokeWidth = 2.5f)
            val top = yOf(max(c.open, c.close))
            val bot = yOf(min(c.open, c.close))
            drawRect(col, Offset(cx - bodyW / 2f, top), Size(bodyW, (bot - top).coerceAtLeast(2f)))

            if (c.signal != TradeSignalType.NONE) {
                val isBuy = c.signal in setOf(TradeSignalType.BUY, TradeSignalType.ALPHA_BUY, TradeSignalType.LIQ_SWEEP_LONG)
                val label = when (c.signal) {
                    TradeSignalType.ALPHA_BUY -> "ALPHA+"
                    TradeSignalType.ALPHA_SELL -> "ALPHA-"
                    TradeSignalType.BUY -> "BUY"
                    TradeSignalType.SELL -> "SELL"
                    TradeSignalType.LIQ_SWEEP_LONG -> "SWEEP"
                    else -> ""
                }
                textPaint.color = if (isBuy) android.graphics.Color.parseColor("#00C087") else android.graphics.Color.parseColor("#F6465D")
                val labelY = if (isBuy) yOf(c.low) + 26f else yOf(c.high) - 10f
                drawContext.canvas.nativeCanvas.drawText(label, cx, labelY, textPaint)
            }

            if (i == 0) {
                ema20Path.moveTo(cx, yOf(c.ema20))
                ema50Path.moveTo(cx, yOf(c.ema50))
                vwapPath.moveTo(cx, yOf(c.vwap))
                bbUpPath.moveTo(cx, yOf(c.bbUpper))
                bbLowPath.moveTo(cx, yOf(c.bbLower))
            } else {
                ema20Path.lineTo(cx, yOf(c.ema20))
                ema50Path.lineTo(cx, yOf(c.ema50))
                vwapPath.lineTo(cx, yOf(c.vwap))
                bbUpPath.lineTo(cx, yOf(c.bbUpper))
                bbLowPath.lineTo(cx, yOf(c.bbLower))
            }
        }

        if (StrategyModule.EMA_20_50 in enabledModules) {
            drawPath(ema20Path, Color(0xFFF0B90B), style = Stroke(2.5f))
            drawPath(ema50Path, Color(0xFFEC4899), style = Stroke(2.5f))
        }
        if (StrategyModule.VWAP in enabledModules) {
            drawPath(vwapPath, Color(0xFF3861FB), style = Stroke(2.5f))
        }
        if (StrategyModule.BOLLINGER_BANDS in enabledModules) {
            drawPath(bbUpPath, Color(0xFFA855F7), style = Stroke(1.8f))
            drawPath(bbLowPath, Color(0xFFA855F7), style = Stroke(1.8f))
        }
    }
}

@Composable
fun OscillatorSubPane(candles: List<CandleAnalysis>, mode: String, modifier: Modifier = Modifier) {
    Canvas(modifier = modifier.background(BgBlack, RoundedCornerShape(6.dp))) {
        if (candles.isEmpty()) return@Canvas
        val slotW = size.width / candles.size
        val path = Path()

        when (mode) {
            "RSI", "STOCH" -> {
                drawLine(BearRed.copy(0.35f), Offset(0f, size.height * 0.3f), Offset(size.width, size.height * 0.3f), 1.5f)
                drawLine(BullCyan.copy(0.35f), Offset(0f, size.height * 0.7f), Offset(size.width, size.height * 0.7f), 1.5f)
                candles.forEachIndexed { i, c ->
                    val v = if (mode == "RSI") c.rsi else c.stochRsiK
                    val x = i * slotW + slotW / 2f
                    val y = size.height - (v.coerceIn(0f, 100f) / 100f) * size.height
                    if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
                }
                drawPath(path, if (mode == "RSI") BullCyan else Color(0xFFF0B90B), style = Stroke(2.2f))
            }
            "MACD" -> {
                val midY = size.height / 2f
                candles.forEachIndexed { i, c ->
                    val x = i * slotW + slotW * 0.25f
                    val barH = (c.macdHist * 12f).coerceIn(-midY, midY)
                    drawRect(
                        color = if (c.macdHist >= 0) BullCyan else BearRed,
                        topLeft = Offset(x, if (barH >= 0) midY - barH else midY),
                        size = Size(slotW * 0.5f, kotlin.math.abs(barH).coerceAtLeast(2f))
                    )
                }
            }
            "OBV", "ATR" -> {
                val vals = candles.map { if (mode == "OBV") it.obv else it.atr }
                val minV = vals.min(); val maxV = vals.max()
                val r = (maxV - minV).coerceAtLeast(0.01f)
                vals.forEachIndexed { i, v ->
                    val x = i * slotW + slotW / 2f
                    val y = size.height - ((v - minV) / r) * size.height
                    if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
                }
                drawPath(path, Color(0xFF3861FB), style = Stroke(2.2f))
            }
        }
    }
}

@Composable
private fun IntelMetric(label: String, value: String, isPositive: Boolean) {
    Column {
        Text(label, color = TextSecondary, fontSize = 10.sp)
        Text(value, color = if (isPositive) BullCyan else BearRed, fontSize = 11.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun ChartChip(label: String, selected: Boolean, activeColor: Color, onClick: () -> Unit) {
    Surface(
        color = if (selected) SurfacePill else Color.Transparent,
        shape = RoundedCornerShape(5.dp),
        modifier = Modifier.clickable { onClick() }
    ) {
        Text(
            text = label,
            color = if (selected) activeColor else TextSecondary,
            fontSize = 10.sp,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.padding(horizontal = 6.dp, vertical = 3.dp)
        )
    }
}

@Composable
private fun RelatedRow(symbol: String, sub: String, price: String, chg: String, pos: Boolean, onClick: () -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().clickable { onClick() }.padding(vertical = 4.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column {
            Text(symbol, color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 14.sp)
            Text(sub, color = TextSecondary, fontSize = 11.sp)
        }
        Column(horizontalAlignment = Alignment.End) {
            Text(price, color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 14.sp)
            Text(chg, color = if (pos) BullCyan else BearRed, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
        }
    }
}

private fun toggleModule(set: Set<StrategyModule>, mod: StrategyModule): Set<StrategyModule> {
    return if (mod in set) set - mod else set + mod
}
