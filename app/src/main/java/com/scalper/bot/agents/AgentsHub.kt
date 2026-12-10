package com.scalper.bot.agents

import com.scalper.bot.history.AuditStage
import com.scalper.bot.trading.Audit
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.scalper.bot.data.ExecutionRepository
import com.scalper.bot.data.MarketRepository
import com.scalper.bot.data.ApiClient
import com.scalper.bot.data.AuthRepository
import com.scalper.bot.data.BackendConfig
import org.json.JSONObject
import com.scalper.bot.data.TradingModeStore
import com.scalper.bot.risk.RiskGuard
import com.scalper.bot.strategy.Series
import com.scalper.bot.trading.InstitutionalCandleIntelligence
import com.scalper.bot.trading.MarketCandle
import com.scalper.bot.trading.OrderBookStrategy
import com.scalper.bot.trading.OrderFlowHub
import com.scalper.bot.trading.StrategyIndicatorLibrary
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.UUID

/** UI-visible state for the Agents tab plus the glue that runs cycles and writes a report after every trade. */
class AgentsHub(
    val book: StrategyBook,
    val ledger: HypothesisLedger,
    private val risk: RiskGuard,
    private val liveRisk: RiskGuard = risk
) {
    var lastReport by mutableStateOf<CycleReport?>(null)
    var running by mutableStateOf(false)
    var opportunityMode by mutableStateOf(false)
    var status by mutableStateOf("Idle")
    val tradeReports = mutableStateListOf<TradeReport>()
    var revision by mutableIntStateOf(0)   // bumped whenever book/ledger change so the UI refreshes

    @Volatile private var store: AgentStore? = null
    @Volatile private var journal: JournalArchive? = null
    private val lifecycleScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** Full journal history. Imports whatever the recent list already holds, so earlier reports are kept too. */
    fun attachJournal(j: JournalArchive) {
        journal = j
        archive(tradeReports.toList().asReversed())
    }

    private fun archive(reports: List<TradeReport>) {
        try { journal?.add(reports) } catch (e: Exception) { status = "Could not save trade journal: ${e.message}" }
    }

    @Volatile var observer: IdeaObserver? = null

    /** Saves strategies and the ledger after work done outside a full cycle. */
    fun saveMemory() = persist()

    fun fullJournal(): List<TradeReport> = journal?.all() ?: tradeReports.toList()

    /**
     * Puts an exact net P&L on a stored report (Bitget's fills, after fees and funding). The report keeps its id, so it is
     * still one report and one count in every total. Returns true when something changed. Call on the main thread.
     */
    fun amendReportPnl(id: String, pnlUsd: Double, note: String, grossPnlUsd: Double? = null, feesUsd: Double? = null, fundingUsd: Double? = null): Boolean {
        if (!pnlUsd.isFinite()) return false
        val current = tradeReports.firstOrNull { it.id == id } ?: journal?.all()?.firstOrNull { it.id == id } ?: return false
        if (kotlin.math.abs(current.pnlUsd - pnlUsd) < 1e-9 &&
            (grossPnlUsd == null || current.grossPnlUsd == grossPnlUsd) &&
            (feesUsd == null || current.feesUsd == feesUsd) &&
            (fundingUsd == null || current.fundingUsd == fundingUsd)) return false
        val updated = current.copy(pnlUsd = pnlUsd, grossPnlUsd = grossPnlUsd ?: current.grossPnlUsd, feesUsd = feesUsd ?: current.feesUsd, fundingUsd = fundingUsd ?: current.fundingUsd, notes = current.notes + note)
        val index = tradeReports.indexOfFirst { it.id == id }
        if (index >= 0) tradeReports[index] = updated
        try { journal?.amend(updated) } catch (e: Exception) { status = "Could not save trade journal: ${e.message}" }
        persist()
        return true
    }

    fun attachStore(s: AgentStore) {
        store = s
        val saved = s.load(book, ledger)
        tradeReports.clear()
        tradeReports.addAll(saved)
        revision++
    }

    private fun persist() {
        try { store?.save(book, ledger, tradeReports.toList()) } catch (e: Exception) { status = "Could not save agent memory: ${e.message}" }
        revision++
    }

    suspend fun marketContext(symbol: String, broker: String): MarketContext {
        val all = MarketRepository.tickers(broker)
        val t = all.firstOrNull { it.symbol == symbol }
        val breadth = if (all.size >= 20) all.count { (it.change24hPct ?: 0.0) > 0.0 }.toDouble() / all.size else null
        var blocked = false
        var calendarStatus = "unknown"
        var eventStatus = "unavailable"
        var cryptoEventStatus = "unknown"
        var financialNewsStatus = "unknown"
        val cryptoCatalysts = mutableListOf<String>()
        val economicEventSummaries = mutableListOf<String>()
        val financialHeadlines = mutableListOf<String>()
        val correlated = linkedMapOf<String,Double>()
        if (BackendConfig.isConfigured) try {
            val response = IntelligenceFeed.get(symbol)
            if (response.code == 200) {
                val root = JSONObject(response.body)
                blocked = root.optBoolean("highImpactEventBlocked", false)
                calendarStatus = root.optJSONObject("economicEvents")?.optString("status", "unknown") ?: "unknown"
                eventStatus = root.optJSONObject("oracleMarketContext")?.optString("status", "unavailable") ?: "unavailable"
                val macroRows = root.optJSONObject("economicEvents")?.optJSONArray("events")
                if (macroRows != null) for (i in 0 until minOf(macroRows.length(), 40)) {
                    val item = macroRows.optJSONObject(i) ?: continue
                    val title = item.optString("title").trim()
                    val time = item.optString("time").trim()
                    val currency = item.optString("currency").trim()
                    val impact = item.optInt("importance", 0)
                    if (title.isNotEmpty()) economicEventSummaries += "${currency.ifBlank { item.optString("country") }} | $title | $time | impact: $impact"
                }
                val crypto = root.optJSONObject("cryptoEvents")
                cryptoEventStatus = crypto?.optString("status", "unknown") ?: "unknown"
                val cryptoRows = crypto?.optJSONArray("events")
                if (cryptoRows != null) for (i in 0 until cryptoRows.length()) {
                    val item = cryptoRows.optJSONObject(i) ?: continue
                    val coins = item.optJSONArray("coins")
                    val symbols = if (coins == null) emptyList() else (0 until coins.length()).mapNotNull { coins.optJSONObject(it)?.optString("symbol")?.takeIf(String::isNotBlank)?.uppercase() }
                    if (symbols.isEmpty()) continue
                    val title = item.optString("title", "Crypto event")
                    val date = item.optString("displayedDate", item.optString("time", "date unavailable"))
                    val impact = item.optString("impact", "unrated")
                    cryptoCatalysts += symbols.joinToString("/") + " | $title | $date | impact: $impact"
                }
                val news = root.optJSONObject("financialNews")
                financialNewsStatus = news?.optString("status", "unknown") ?: "unknown"
                val newsRows = news?.optJSONArray("items")
                if (newsRows != null) for (i in 0 until minOf(newsRows.length(), 30)) {
                    val item = newsRows.optJSONObject(i) ?: continue
                    val title = item.optString("title").trim()
                    if (title.isNotEmpty()) financialHeadlines += title
                }
                val rows = root.optJSONObject("correlatedMarkets")?.optJSONArray("instruments")
                if (rows != null) for (i in 0 until rows.length()) {
                    val item = rows.optJSONObject(i) ?: continue
                    if (item.optString("status") != "ok") continue
                    val key = item.optString("symbol")
                    val value = if (item.has("value")) item.optDouble("value", Double.NaN) else item.optDouble("price", Double.NaN)
                    val fresh = item.optString("status") == "ok"
                    if (key.isNotBlank() && fresh && value.isFinite()) correlated[key] = value
                    val change = item.optDouble("changePercent", Double.NaN)
                    if (key.isNotBlank() && fresh && change.isFinite()) correlated["${key}_CHANGE_PCT"] = change
                }
                val oracle = root.optJSONObject("oracleMarketContext")
                if (oracle != null) {
                    val riskBreadth = oracle.optDouble("riskAssetBreadthUp", Double.NaN)
                    if (riskBreadth.isFinite()) correlated["RISK_ASSET_BREADTH_UP"] = riskBreadth
                    val riskChange = oracle.optDouble("riskAssetAverageChangePct", Double.NaN)
                    if (riskChange.isFinite()) correlated["RISK_ASSET_AVERAGE_CHANGE_PCT"] = riskChange
                }
            }
        } catch (_: Exception) { eventStatus = "unavailable" }
        return MarketContext(t?.fundingRate, t?.change24hPct, breadth, LocalDate.now(ZoneOffset.UTC).dayOfWeek.value, blocked, eventStatus, correlated, symbol, cryptoCatalysts, economicEventSummaries, financialHeadlines, cryptoEventStatus, financialNewsStatus, calendarStatus)
    }

    /**
     * Runs one full cycle. With no real candles it returns null unless [allowSimulated], in which case labelled
     * simulated candles are used (analysts then abstain on fundamentals/macro because there is no ticker data).
     */
    suspend fun runCycle(
        symbol: String,
        broker: String,
        capitalUsd: Double,
        leverage: Int,
        leadAgent: String,
        interval: String = "5m",
        allowSimulated: Boolean = false
    ): CycleReport? {
        if (!SessionRuntime.allowedSymbol(leadAgent, symbol, SessionRuntime.current())) {
            status = com.scalper.bot.trading.TradingUniverse.rejection(symbol)
            AgentActivityBus.cycleSkipped(symbol, status)
            Audit.refused(symbol, "Pair selection", status, TradingModeStore.current(), null)
            return null
        }
        running = true
        status = "Running cycle for $symbol..."
        try {
            var klines = MarketRepository.klines(symbol, broker, interval, 600)
            var label = "REAL"
            var market = MarketContext(null, null, null, LocalDate.now(ZoneOffset.UTC).dayOfWeek.value)
            if (klines.size >= 120) {
                market = marketContext(symbol, broker)
            } else if (allowSimulated) {
                klines = SimulatedMarket.candles(500, seed = symbol.hashCode().toLong() xor System.currentTimeMillis() / 3_600_000L)
                label = "SIMULATED"
            } else {
                status = "No real candles for $symbol; cycle skipped."
                AgentActivityBus.cycleSkipped(symbol, "No real candles for $symbol ($broker); cycle skipped.")
                Audit.broken(symbol, "Market data", "No real candles for $symbol ($broker); cycle skipped.", TradingModeStore.current(), stage = AuditStage.EVALUATION)
                return null
            }
            val requireProven = TradingModeStore.current() == TradingModeStore.LIVE
            val gates = if (opportunityMode) Gates(minTradesInSample = 7, minTradesOutOfSample = 3, minPfInSample = 1.15, minPfOutOfSample = 1.05, maxDrawdownPct = 10.0, minOosToIsPfRatio = 0.50, sealedFraction = 0.25, minSealedTrades = 3, minPfSealed = 1.0, worstWindowMaxLossPct = 2.0) else Gates()
            val strategyCandles = klines.map { MarketCandle(it.t, it.o, it.h, it.l, it.c, it.v) }
            val session = SessionRuntime.current()
            val m15 = MarketRepository.klines(symbol, broker, "15m", 120)
            val m15Candles = m15.map { MarketCandle(it.t, it.o, it.h, it.l, it.c, it.v) }
            val px = MarketRepository.lastPrice(symbol, broker)
            val bookSnapshot = MarketRepository.orderBook(symbol, broker, 20)
            val bookFlow = OrderBookStrategy.evaluate(bookSnapshot, px)
            val now = System.currentTimeMillis()
            OrderFlowHub.track(symbol, now)
            OrderFlowHub.onPolledTrades(symbol, MarketRepository.recentTrades(symbol, broker), now, bookSnapshot)
            val tapeReading = OrderFlowHub.tapeReading(symbol, now)
            val structural = SessionRuntime.analyze(m15Candles, m15.size >= 25 && px != null && bookSnapshot != null)
            val institutional15m = InstitutionalCandleIntelligence.analyze(m15Candles)
            val fvgGap = institutional15m.bullishFvg ?: institutional15m.bearishFvg
            val biasLong = structural.bias == "long"
            val biasShort = structural.bias == "short"
            val biasDir = if (biasLong) 1 else if (biasShort) -1 else 0
            val cvdConfirmed = tapeReading?.cvdConfirms(biasDir) ?: false
            val tapeConfirmed = tapeReading?.aggressionConfirms(biasDir) ?: false
            val notional = capitalUsd * leverage
            val slippageEstimate = bookFlow.spreadBps?.let { spread -> if (bookFlow.depthUsd > 0.0) spread + (notional / bookFlow.depthUsd) * 10.0 else null }
            val sessionEvidence = structural.copy(
                cvdConfirmed = cvdConfirmed, tapeAggressionConfirmed = tapeConfirmed,
                spreadBps = bookFlow.spreadBps, expectedSlippageBps = slippageEstimate,
                marketIntelligenceAvailable = market.oracleMarketStatus == "ok",
                bosConfirmed = institutional15m.bullishBreakOfStructure || institutional15m.bearishBreakOfStructure,
                fvgLower = fvgGap?.lower, fvgUpper = fvgGap?.upper
            )
            val institutional = InstitutionalCandleIntelligence.analyze(strategyCandles)
            val sharedStrategies = StrategyIndicatorLibrary.evaluate(strategyCandles, institutional.regime, market = market.toContextInputs())
            val skillAssignments = SkillRegistry.forCycle(leadAgent, SessionRuntime.agents(session))
            val skillDocuments = SkillRegistry.loadDocuments(skillAssignments.values.flatten())
            val ctx = CycleContext(
                symbol, broker, capitalUsd, leverage, leadAgent, book, ledger,
                if (requireProven) liveRisk else risk, requireProven, market, label,
                gates = gates, strategyLibrary = sharedStrategies, observer = observer,
                session = session, sessionEvidence = sessionEvidence, highImpactEventBlocked = market.economicEventBlocked,
                skillAssignments = skillAssignments, skillDocuments = skillDocuments
            )
            AgentActivityBus.cycleStarted(symbol, broker, label)
            val report = withContext(Dispatchers.Default) { AgentCycle.run(Series.from(klines), ctx) }
            lastReport = report
            status = "Cycle done ($label data): ${report.decision}"
            persist()
            AgentActivityBus.cycleFinished(symbol, report)
            Audit.cycle(symbol, TradingModeStore.current(), report)
            return report
        } finally {
            running = false
        }
    }

    /** Called for EVERY closed trade (auto or manual). Builds, stores and returns the report. */
    fun onTradeClosed(
        symbol: String,
        broker: String,
        side: String,
        entryPrice: Double,
        exitPrice: Double,
        pnlPct: Double,
        pnlUsd: Double,
        exitReason: String,
        cycle: CycleReport?,
        strategyId: String?,
        executionMode: String = "DEMO",
        closedAtMs: Long = System.currentTimeMillis(),
        openedAtMs: Long = 0L,
        positionId: String = "",
        grossPnlUsd: Double? = null,
        feesUsd: Double? = null,
        fundingUsd: Double? = null
    ): TradeReport {
        com.scalper.bot.trading.AgentControls.closed(executionMode, symbol, side, pnlUsd, closedAtMs)
        strategyId?.let { book.recordOutcome(it, pnlPct) }
        val changes = book.review()
        val regime = cycle?.research?.regime?.name ?: "UNKNOWN"
        changes.filter { it.to == StrategyStatus.DEMOTED }.forEach {
            book.get(it.id)?.let { e -> ledger.record(e.spec, symbol, regime, "DEMOTED", it.reason, null, System.currentTimeMillis()) }
        }
        val reportId = positionId.takeIf { it.isNotBlank() } ?: UUID.randomUUID().toString()
        val report = TradeReporter.build(
            reportId, closedAtMs, symbol, broker, side, entryPrice, exitPrice,
            pnlPct, pnlUsd, exitReason, cycle, strategyId, book, executionMode
        )
        val entry = TradeContexts.take(executionMode, symbol, side, positionId)
        val entryLabel = entry?.details?.firstOrNull { it.startsWith("session:") }?.substringAfter("session:")?.trim()?.uppercase()?.replace(" ", "_")
        val entrySession = when (entryLabel) { "NEW_YORK", "NEWYORK" -> "NEW_YORK"; "LONDON" -> "LONDON"; "ASIA" -> "ASIA"; else -> report.entrySession }
        val withReview = report.copy(
            entrySession = entrySession,
            exitSession = SessionRuntime.current()?.name ?: "OUTSIDE_SESSION",
            notes = report.notes + (entry?.details ?: emptyList()) + changes.map { "Review: ${it.id} ${it.from} -> ${it.to} (${it.reason})." },
            openedAtMs = entry?.openedAtMs ?: openedAtMs,
            grossPnlUsd = grossPnlUsd,
            feesUsd = feesUsd,
            fundingUsd = fundingUsd
        )
        val existingIndex = tradeReports.indexOfFirst { it.id == reportId }
        if (existingIndex >= 0) tradeReports[existingIndex] = withReview else tradeReports.add(0, withReview)
        if (entrySession in setOf("NEW_YORK", "LONDON", "ASIA")) {
            lifecycleScope.launch {
                try {
                    val token = AuthRepository.idToken() ?: return@launch
                    val e = cycle?.sessionGate?.evidence
                    val context = JSONObject().apply {
                        put("symbol", symbol).put("broker", broker).put("side", side)
                        put("entryPrice", entryPrice).put("exitPrice", exitPrice).put("pnlPct", pnlPct).put("pnlUsd", pnlUsd).put("exitReason", exitReason)
                        put("entrySession", entrySession).put("exitSession", withReview.exitSession)
                        put("marketRegime", cycle?.research?.regime?.name ?: "UNKNOWN")
                        put("strategyVersion", withReview.strategyVersion ?: JSONObject.NULL).put("holdoutFingerprint", withReview.holdoutFingerprint ?: JSONObject.NULL)
                        put("sessionEvidence", JSONObject().apply {
                            if (e != null) {
                                put("bias", e.bias ?: JSONObject.NULL).put("sweep", e.sweep).put("reclaim", e.reclaim)
                                put("displacement", e.displacement).put("fvg", e.fvg).put("fvgLower", e.fvgLower ?: JSONObject.NULL).put("fvgUpper", e.fvgUpper ?: JSONObject.NULL)
                                put("bosConfirmed", e.bosConfirmed).put("retest", e.retest).put("vwapPrice", e.vwapPrice ?: JSONObject.NULL).put("vwapDistancePct", e.vwapDistancePct ?: JSONObject.NULL)
                                put("cvdConfirmed", e.cvdConfirmed).put("tapeAggressionConfirmed", e.tapeAggressionConfirmed)
                                put("spreadBps", e.spreadBps ?: JSONObject.NULL).put("expectedSlippageBps", e.expectedSlippageBps ?: JSONObject.NULL)
                            }
                        })
                        put("correlatedMarkets", JSONObject().apply { cycle?.marketContext?.correlatedMarkets?.forEach { (k,v) -> put(k,v) } })
                        put("analystNotes", org.json.JSONArray().apply { cycle?.panel?.notes?.forEach { n -> put(JSONObject().put("agent",n.agent).put("stance",n.stance.name).put("reasons",org.json.JSONArray(n.reasons))) } })
                        put("agentPhases", org.json.JSONArray().apply { cycle?.phases?.forEach { phase -> put(JSONObject().put("role",phase.role.label).put("text",phase.text)) } })
                    }
                    val trade = JSONObject().put("tradeId", reportId)
                        .put("entrySession", entrySession)
                        .put("entryTime", java.time.Instant.ofEpochMilli(withReview.openedAtMs.takeIf { it > 0L } ?: closedAtMs).toString())
                        .put("exitSession", withReview.exitSession)
                        .put("exitTime", java.time.Instant.ofEpochMilli(closedAtMs).toString())
                        .put("strategyId", strategyId ?: JSONObject.NULL)
                        .put("strategyVersion", withReview.strategyVersion ?: JSONObject.NULL)
                        .put("holdoutFingerprint", withReview.holdoutFingerprint ?: JSONObject.NULL)
                        .put("context", context)
                    ApiClient.postJson("/api/critic", JSONObject().put("action", "lifecycle").put("session", entrySession).put("trade", trade).toString(), token)
                    if (pnlUsd < 0.0) {
                        val aligned = e?.bias?.equals(side, ignoreCase = true)
                        val regime = cycle?.research?.regime?.name
                        val family = cycle?.chosen?.spec?.family
                        val regimeFit = when (family) {
                            "trend" -> regime == "TRENDING_UP" || regime == "TRENDING_DOWN"
                            "momentum" -> regime != null && regime != "RANGING"
                            "meanrev" -> regime == "RANGING"
                            else -> true
                        }
                        val stopPct = cycle?.chosen?.spec?.slPct
                        val atrPct = cycle?.research?.atrPct
                        val stopValid = if (stopPct != null && atrPct != null) stopPct >= atrPct * 0.5 && stopPct <= atrPct * 3.0 else null
                        val lossTrade = JSONObject().put("tradeId", reportId).put("strategyId", strategyId ?: JSONObject.NULL)
                            .put("structure15mAligned", aligned ?: false).put("entryAgainstBias", aligned == false)
                            .put("marketRegimeFit", regimeFit).put("stopPlacementValid", stopValid ?: JSONObject.NULL)
                            .put("sweepConfirmed", e?.sweep == true && e.reclaim)
                            .put("displacementConfirmed", e?.displacement == true).put("fvgConfirmed", e?.fvg == true)
                            .put("cvdConfirmed", e?.cvdConfirmed == true).put("tapeAggressionConfirmed", e?.tapeAggressionConfirmed == true)
                            .put("spreadBps", e?.spreadBps ?: JSONObject.NULL).put("maxSpreadBps", if (entrySession == "ASIA") 10.0 else 12.0)
                            .put("realizedSlippageBps", e?.expectedSlippageBps ?: JSONObject.NULL).put("maxSlippageBps", if (entrySession == "ASIA") 6.0 else 8.0)
                            .put("strategyVersion", withReview.strategyVersion ?: JSONObject.NULL)
                            .put("context", context)
                        val diagnostic = ApiClient.postJson("/api/critic", JSONObject().put("action", "diagnose").put("session", entrySession).put("trade", lossTrade).toString(), token)
                        if (diagnostic.code == 200) {
                            val causes = JSONObject(diagnostic.body).optJSONArray("causes")
                            if (causes != null) AgentActivityBus.operation(symbol, "CRITIC LOSS AUDIT", "Independent root-cause assessment: " + (0 until causes.length()).joinToString(", ") { causes.optString(it) }, side)
                        }
                    }
                } catch (_: Exception) { /* local journal remains authoritative until backend reconnects */ }
            }
        }
        archive(listOf(withReview))
        while (tradeReports.size > 200) tradeReports.removeAt(tradeReports.size - 1)
        persist()
        AgentActivityBus.positionClosed(symbol, side, pnlUsd, pnlPct, exitReason, executionMode, positionId)
        return withReview
    }
}
