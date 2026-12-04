package com.scalper.bot.agents

import com.scalper.bot.trading.MarketCandle
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.math.abs

enum class TradingSession { NEW_YORK, LONDON, ASIA }

data class SessionEvidence(
    val bias: String? = null, val sweep: Boolean = false, val reclaim: Boolean = false,
    val displacement: Boolean = false, val fvg: Boolean = false, val retest: Boolean = false,
    val rangeRegime: Boolean = false, val vwapMeanReversion: Boolean = false,
    val liquidityRejection: Boolean = false, val cvdConfirmed: Boolean = false,
    val tapeAggressionConfirmed: Boolean = false, val spreadBps: Double? = null,
    val expectedSlippageBps: Double? = null, val marketDataFresh: Boolean = false,
    val economicEventFeedAvailable: Boolean = false, // legacy; not a calendar feed
    val marketIntelligenceAvailable: Boolean = false,
    val bosConfirmed: Boolean = false,
    val vwapPrice: Double? = null,
    val vwapDistancePct: Double? = null,
    val fvgLower: Double? = null,
    val fvgUpper: Double? = null
)
data class SessionGate(val allowed: Boolean, val session: TradingSession?, val executionMode: String, val agents: List<String>, val reasons: List<String>, val evidence: SessionEvidence?)

object SessionRuntime {
    private val assignments = mapOf(
        TradingSession.NEW_YORK to listOf("bot_vega","bot_cipher","bot_nyx","bot_pulse","agent_atlas","agent_kestrel"),
        TradingSession.LONDON to listOf("day_atlas","day_vega","bot_vega","bot_cipher","agent_lyra","agent_kestrel"),
        TradingSession.ASIA to listOf("bot_shade","bot_wraith","bot_nyx","day_sage")
    )
    fun agents(session: TradingSession?) = session?.let { assignments[it] }.orEmpty()
    private val dayTraderSymbols = setOf("BTCUSDT", "SOLUSDT", "SOPHUSDT", "XRPUSDT", "XAUTUSDT")
    private fun isDayTrader(agentId: String, session: TradingSession?): Boolean {
        val id = agentId.trim().lowercase().replace("-", "_").replace(" ", "_")
        if (id.startsWith("day_") || id == "sage") return true
        // Bare Atlas/Vega resolve to the Day squad in London; explicitly named bot_/agent_ IDs do not.
        return session == TradingSession.LONDON && !id.startsWith("bot_") && !id.startsWith("agent_") && ("atlas" in id || "vega" in id)
    }
    fun allowedSymbol(agentId: String, symbol: String, session: TradingSession? = current()): Boolean =
        !isDayTrader(agentId, session) || symbol.trim().uppercase() in dayTraderSymbols
    fun current(now: ZonedDateTime = ZonedDateTime.now(ZoneId.of("UTC"))): TradingSession? {
        fun active(zone:String,start:LocalTime,end:LocalTime):Boolean {
            val t=now.withZoneSameInstant(ZoneId.of(zone)).toLocalTime()
            return !t.isBefore(start) && t.isBefore(end)
        }
        // Only London and New York are execution sessions. Asia/Sydney remain observation-only.
        return when {
            active("America/New_York",LocalTime.of(8,0),LocalTime.of(17,0))->TradingSession.NEW_YORK
            active("Europe/London",LocalTime.of(8,0),LocalTime.of(17,0))->TradingSession.LONDON
            else->null
        }
    }
    fun allowedFamily(session:TradingSession?,family:String)=when(session) {
        TradingSession.NEW_YORK -> family in setOf("trend","momentum")
        TradingSession.LONDON -> family in setOf("trend","meanrev")
        TradingSession.ASIA -> false
        null -> false
    }
    /** Structural proxies only. No CVD, tape, spread or slippage is fabricated from OHLCV. */
    fun analyze(candles:List<MarketCandle>,fresh:Boolean):SessionEvidence {
        if(candles.size<25) return SessionEvidence()
        val bars=candles.dropLast(1); val last=bars.last(); val prior=bars.dropLast(1).takeLast(20)
        val hi=prior.maxOf{it.high}; val lo=prior.minOf{it.low}
        val sweepHi=last.high>hi && last.close<hi; val sweepLo=last.low<lo && last.close>lo
        val avgBody=prior.map{abs(it.close-it.open)}.average().coerceAtLeast(1e-9)
        val displacement=abs(last.close-last.open)>=avgBody*1.5
        val twoBack=bars[bars.lastIndex-2]
        val fvg=last.low>twoBack.high || last.high<twoBack.low
        val retest=fvg && (last.close in minOf(twoBack.high,last.low)..maxOf(twoBack.high,last.low) || last.close in minOf(twoBack.low,last.high)..maxOf(twoBack.low,last.high))
        val recent=bars.takeLast(20); val rangeHigh=recent.maxOf{it.high}; val rangeLow=recent.minOf{it.low}
        val avgRange=recent.map{it.high-it.low}.average().coerceAtLeast(1e-9)
        val range=rangeHigh-rangeLow<=avgRange*4.0
        val v=recent.sumOf{it.volume}.coerceAtLeast(1e-9)
        val vwap=recent.sumOf{((it.high+it.low+it.close)/3.0)*it.volume}/v
        val meanRev=range && abs(last.close-vwap)>=avgRange*0.35 && abs(last.close-vwap)<=avgRange*1.5
        val bias=when { bars.takeLast(10).last().close>bars.takeLast(10).first().close->"long"; bars.takeLast(10).last().close<bars.takeLast(10).first().close->"short"; else->null }
        return SessionEvidence(bias,sweepHi||sweepLo,sweepHi||sweepLo,displacement,fvg,retest,range,meanRev,sweepHi||sweepLo,marketDataFresh=fresh,vwapPrice=vwap,vwapDistancePct=abs(last.close-vwap)/last.close*100.0)
    }
    fun evaluate(session:TradingSession?,e:SessionEvidence?,family:String,live:Boolean,eventBlocked:Boolean,direction:String?=null):SessionGate {
        val reasons=mutableListOf<String>()
        if(session==null) reasons+="outside_configured_trading_sessions"
        if(session==TradingSession.ASIA) reasons+="asia_session_observation_only"
        if(e==null||!e.marketDataFresh) reasons+="fresh_15m_context_missing"
        if(eventBlocked) reasons+="high_impact_event_window"
        if(e?.marketIntelligenceAvailable!=true) reasons+="twelve_data_market_context_unavailable"
        if((session == TradingSession.NEW_YORK || session == TradingSession.LONDON) && direction != null && e?.bias?.let { it != direction.lowercase() } == true) reasons+="15m_bias_conflicts_with_entry"
        if(!allowedFamily(session,family)) reasons+="strategy_family_not_allowed"
        when(session) {
            TradingSession.NEW_YORK -> {
                if(e?.bias==null) reasons+="15m_bias_missing"
                if(e?.bosConfirmed!=true) reasons+="15m_break_of_structure_missing"
                if(e?.sweep!=true||e.reclaim!=true) reasons+="sweep_reclaim_missing"
                if(e?.displacement!=true||e.fvg!=true) reasons+="displacement_fvg_missing"
                if(e?.cvdConfirmed!=true||e.tapeAggressionConfirmed!=true) reasons+="verified_cvd_and_tape_required"
            }
            TradingSession.LONDON -> {
                if(e?.sweep!=true||e.displacement!=true||e.retest!=true) reasons+="sweep_displacement_retest_missing"
                if(e?.cvdConfirmed!=true||e.tapeAggressionConfirmed!=true) reasons+="verified_cvd_and_tape_required"
            }
            TradingSession.ASIA -> {
                if(live) reasons+="asia_paper_only"
                if(e?.rangeRegime!=true&&e?.liquidityRejection!=true) reasons+="range_or_liquidity_rejection_missing"
                if(e?.vwapMeanReversion!=true&&e?.liquidityRejection!=true) reasons+="vwap_reversion_or_rejection_missing"
            }
            null -> Unit
        }
        if(e?.spreadBps==null||e.expectedSlippageBps==null) reasons+="spread_slippage_unavailable"
        if(e?.spreadBps?.let{it>if(session==TradingSession.ASIA)10.0 else 12.0}!=false) reasons+="spread_limit_failed"
        if(e?.expectedSlippageBps?.let{it>if(session==TradingSession.ASIA)6.0 else 8.0}!=false) reasons+="slippage_limit_failed"
        return SessionGate(reasons.isEmpty(),session,if(session==TradingSession.ASIA)"paper" else if(live)"live" else "paper",agents(session),reasons,e)
    }
}
