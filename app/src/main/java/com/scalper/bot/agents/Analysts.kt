package com.scalper.bot.agents

import com.scalper.bot.strategy.BacktestResult
import com.scalper.bot.strategy.Indicators
import com.scalper.bot.strategy.Series
import com.scalper.bot.strategy.StrategySpec
import java.util.Locale
import kotlin.math.abs

enum class Stance { SUPPORT, OPPOSE, ABSTAIN }

/** One analyst's private note. Analysts never receive each other's notes: [AnalystInput] has no field for them. */
data class AnalystNote(
    val agent: String,
    val stance: Stance,
    val veto: Boolean,
    val reasons: List<String>
)

/** Raw, observable market facts. [fundingRate] is a fraction per funding interval (0.0001 = 0.01%). */
data class MarketContext(
    val fundingRate: Double?,
    val change24hPct: Double?,
    val breadthUpShare: Double?,   // share of the venue's perps up over 24h, 0..1
    val utcDayOfWeek: Int,          // 1=Mon .. 7=Sun
    val economicEventBlocked: Boolean = false,
    val oracleMarketStatus: String = "unavailable",
    val correlatedMarkets: Map<String, Double> = emptyMap(),
    val instrumentSymbol: String = "",
    val cryptoCatalysts: List<String> = emptyList(),
    val economicEvents: List<String> = emptyList(),
    val financialHeadlines: List<String> = emptyList(),
    val cryptoEventStatus: String = "unknown",
    val financialNewsStatus: String = "unknown",
    val calendarStatus: String = "unknown"
)

/** Everything an analyst may look at. Deliberately contains NO other analyst's output. */
data class AnalystInput(
    val series: Series,
    val spec: StrategySpec,
    val side: Int,                       // direction of the live signal: +1 / -1
    val regime: Regime,
    val market: MarketContext,
    val inSample: BacktestResult,
    val outOfSample: BacktestResult,
    val siblingFailures: Int,            // ledger: same-family ideas that failed recently here
    val realised: BacktestResult?,       // live/paper results of this strategy so far, if any
    val symbol: String = ""
)

interface Analyst {
    val name: String
    fun assess(i: AnalystInput): AnalystNote
}

private fun f(d: Double, dp: Int = 2) = String.format(Locale.US, "%.${dp}f", d)

/** Reads only the candles: trend alignment, stop distance versus noise, chasing extremes. */
object PriceAnalyst : Analyst {
    override val name = "Price"

    override fun assess(i: AnalystInput): AnalystNote {
        if (i.side == 0 || i.series.size < 60) return AnalystNote(name, Stance.ABSTAIN, false, listOf("No live signal or not enough candles."))
        val s = i.series
        val k = s.size - 2
        val e20 = Indicators.ema(s.c, 20)[k]
        val e50 = Indicators.ema(s.c, 50)[k]
        val rsi = Indicators.rsi(s.c, 14)[k]
        val atr = Indicators.atr(s.h, s.l, s.c, 14)[k]
        if (e20.isNaN() || e50.isNaN() || rsi.isNaN() || atr.isNaN()) return AnalystNote(name, Stance.ABSTAIN, false, listOf("Indicators not ready."))
        val atrPct = atr / s.c[k] * 100.0
        val against = mutableListOf<String>()
        val up = e20 > e50
        val aligned = (i.side > 0 && up) || (i.side < 0 && !up)
        if (i.spec.family == "meanrev") {
            if (!aligned && i.regime != Regime.RANGING) against += "Fading a ${i.regime} market without a ranging regime."
        } else if (!aligned) {
            against += "Trade direction is against the EMA20/50 trend."
        }
        if (i.spec.slPct < 0.8 * atrPct) against += "Stop ${f(i.spec.slPct)}% is inside normal noise (ATR ${f(atrPct)}%)."
        if (i.spec.family != "meanrev" && ((i.side > 0 && rsi > 75) || (i.side < 0 && rsi < 25))) against += "RSI ${f(rsi, 0)} suggests chasing an extreme."
        return AnalystNote(name, if (against.isEmpty()) Stance.SUPPORT else Stance.OPPOSE, false, against.ifEmpty { listOf("Trend, stop distance and RSI are consistent with the trade.") })
    }
}

/** Fundamentals available for perpetual futures: funding (crowding) and 24h move. No company/earnings feed exists here. */
object FundamentalsAnalyst : Analyst {
    override val name = "Fundamentals"

    override fun assess(i: AnalystInput): AnalystNote {
        val fr = i.market.fundingRate
        val ch = i.market.change24hPct
        if (i.side == 0 || (fr == null && ch == null)) {
            return AnalystNote(name, Stance.ABSTAIN, false, listOf("No ticker data (funding/24h move) for this instrument; no other fundamentals feed is connected."))
        }
        val against = mutableListOf<String>()
        var veto = false
        if (fr != null) {
            val crowded = fr * i.side // positive = this side is paying (crowded)
            if (crowded >= 0.001) { against += "Extreme funding ${f(fr * 100, 3)}% means this side is heavily crowded."; veto = true }
            else if (crowded >= 0.0005) against += "Elevated funding ${f(fr * 100, 3)}% against this side."
        }
        if (ch != null && abs(ch) > 10.0) against += "24h move of ${f(ch)}% is extended; reversal and volatility risk are higher."
        return AnalystNote(name, if (against.isEmpty()) Stance.SUPPORT else Stance.OPPOSE, veto, against.ifEmpty { listOf("Funding and 24h move do not argue against this side.") })
    }
}

/** Macro PROXY: venue-wide breadth and thin-liquidity days. There is no economic-calendar or rates feed connected. */
object MacroAnalyst : Analyst {
    override val name = "Macro"

    override fun assess(i: AnalystInput): AnalystNote {
        if (i.market.economicEventBlocked) return AnalystNote(name, Stance.OPPOSE, true, listOf("High-impact event window: new entries blocked."))
        val b = i.market.breadthUpShare
        if (i.side == 0 || b == null) return AnalystNote(name, Stance.ABSTAIN, false, listOf("No market-breadth data is available from the shared market snapshot."))
        val against = mutableListOf<String>()
        var veto = false
        if (i.side > 0) {
            if (b < 0.15) { against += "Risk-off: only ${f(b * 100, 0)}% of perps are up."; veto = true }
            else if (b < 0.30) against += "Weak breadth: ${f(b * 100, 0)}% of perps are up."
        } else {
            if (b > 0.85) { against += "Risk-on: ${f(b * 100, 0)}% of perps are up."; veto = true }
            else if (b > 0.70) against += "Strong breadth: ${f(b * 100, 0)}% of perps are up."
        }
        if (i.market.utcDayOfWeek >= 6) against += "Weekend: thinner liquidity."
        return AnalystNote(name, if (against.isEmpty()) Stance.SUPPORT else Stance.OPPOSE, veto, against.ifEmpty { listOf("Breadth does not argue against this side.") })
    }
}

private class Facts(val market: MarketContext, val symbol: String, val side: Int)

private fun leanOf(note: (Int) -> AnalystNote): Int = when {
    note(1).stance == Stance.SUPPORT -> 1
    note(-1).stance == Stance.SUPPORT -> -1
    else -> 0
}

/** Base asset of a contract as the market-data provider names it: "1000PEPEUSDT" is "PEPE". */
fun marketBase(symbol: String): String =
    symbol.uppercase(Locale.US).removeSuffix("USDT").replace(Regex("^1(000)+(?=[A-Z])"), "")

/** Oracle interprets the shared Twelve Data market snapshot; it never claims a calendar event feed exists. */
object OracleAnalyst : Analyst {
    override val name = "Oracle"
    private fun isGold(symbol: String) = symbol.uppercase(Locale.US).contains("XAU")

    private fun calendarNote(m: MarketContext) =
        if (m.calendarStatus == "ok") "Calendar checked: no high-impact USD release inside the block window."
        else "Scheduled event risk remains unverified."

    /** +1 when the macro proxies favour a long, -1 a short, 0 when Oracle has no view. */
    fun lean(market: MarketContext, symbol: String): Int = leanOf { side -> assess(market, symbol, side) }

    override fun assess(i: AnalystInput): AnalystNote = assess(i.market, i.symbol, i.side)

    private fun assess(market: MarketContext, symbol: String, side: Int): AnalystNote {
        val i = Facts(market, symbol, side)
        if (i.market.economicEventBlocked) return AnalystNote(name, Stance.OPPOSE, true, listOf("High-impact USD release inside the block window: new entries wait."))
        if (i.market.oracleMarketStatus != "ok") return AnalystNote(name, Stance.ABSTAIN, false,
            listOf("Twelve Data market context is unavailable or stale; macro direction is unknown. Scheduled economic events are not supplied by Twelve Data."))
        val m=i.market.correlatedMarkets
        val isGold=isGold(i.symbol)
        val proxy=if(isGold) m["XAUT/USD_CHANGE_PCT"] else m["RISK_ASSET_AVERAGE_CHANGE_PCT"]
        val breadth=if(isGold) null else m["RISK_ASSET_BREADTH_UP"]
        if(proxy==null && breadth==null) return AnalystNote(name,Stance.ABSTAIN,false,
            listOf("Twelve Data is reachable, but no usable macro proxy was returned. ${calendarNote(i.market)}"))
        val bullish=(proxy!=null && proxy>=0.20) || (breadth!=null && breadth>=0.75)
        val bearish=(proxy!=null && proxy<=-0.20) || (breadth!=null && breadth<=0.25)
        val aligned=if(i.side>0) bullish else bearish
        val opposed=if(i.side>0) bearish else bullish
        return when {
            aligned -> AnalystNote(name,Stance.SUPPORT,false,listOf("Twelve Data market proxies align with this direction (change ${proxy?.let{f(it)} ?: "n/a"}%, breadth ${breadth?.let{f(it*100,0)} ?: "n/a"}%). ${calendarNote(i.market)}"))
            opposed -> AnalystNote(name,Stance.OPPOSE,false,listOf("Twelve Data market proxies oppose this direction (change ${proxy?.let{f(it)} ?: "n/a"}%, breadth ${breadth?.let{f(it*100,0)} ?: "n/a"}%). ${calendarNote(i.market)}"))
            else -> AnalystNote(name,Stance.ABSTAIN,false,listOf("Twelve Data market proxies are mixed; no directional macro conclusion. ${calendarNote(i.market)}"))
        }
    }
}
/** Meridian reads the traded asset's own Twelve Data daily change and its headlines. It uses no other market; missing values stay missing. */
object MeridianAnalyst : Analyst {
    override val name = "Meridian"
    private const val GOLD_MOVE_PCT = 0.5
    private const val CRYPTO_MOVE_PCT = 2.0

    fun lean(market: MarketContext, symbol: String): Int = leanOf { side -> assess(market, symbol, side) }

    override fun assess(i: AnalystInput): AnalystNote = assess(i.market, i.symbol, i.side)

    private fun assess(market: MarketContext, requested: String, side: Int): AnalystNote {
        val i = Facts(market, requested, side)
        val symbol = i.market.instrumentSymbol.ifBlank { i.symbol }.uppercase(Locale.US)
        val base = marketBase(symbol)
        val gold = base == "XAUT" || base == "XAU"
        val change = i.market.correlatedMarkets["$base/USD_CHANGE_PCT"]
        val catalysts = i.market.cryptoCatalysts.filter { it.substringBefore("|").uppercase(Locale.US).split("/").any { coin -> coin.trim() == base } }
        val words = when (base) {
            "SOL" -> listOf("SOLANA", "SOL", "CRYPTO")
            "SOPH" -> listOf("SOPHON", "SOPH", "CRYPTO")
            "BTC" -> listOf("BITCOIN", "BTC", "CRYPTO")
            "ETH" -> listOf("ETHEREUM", "ETH", "CRYPTO")
            "XAUT", "XAU" -> listOf("GOLD", "XAU", "TREASURY", "FED", "DOLLAR", "YIELD")
            else -> listOf(base, "CRYPTO")
        }
        val headlines = i.market.financialHeadlines.filter { line -> line.uppercase(Locale.US).split(Regex("[^A-Z0-9]+")).any { it in words } }
        val context = mutableListOf<String>()
        if (i.market.economicEvents.isNotEmpty()) context += "Upcoming macro release(s): " + i.market.economicEvents.take(3).joinToString("; ")
        if (catalysts.isNotEmpty()) context += "Relevant CoinMarketCal catalyst(s): " + catalysts.take(3).joinToString("; ")
        if (headlines.isNotEmpty()) context += "Relevant FinancialJuice headline(s): " + headlines.take(3).joinToString("; ")
        if (i.market.cryptoEventStatus != "ok" && i.market.cryptoEventStatus != "unknown") context += "CoinMarketCal status: ${i.market.cryptoEventStatus}; crypto catalyst coverage is incomplete."
        if (i.market.financialNewsStatus != "ok" && i.market.financialNewsStatus != "unknown") context += "FinancialJuice status: ${i.market.financialNewsStatus}; headline coverage is incomplete."

        if (change == null) return AnalystNote(name, Stance.ABSTAIN, false,
            listOf("Twelve Data did not return a daily change for $base.") + context)
        val move = if (gold) GOLD_MOVE_PCT else CRYPTO_MOVE_PCT
        val withSide = change * i.side
        val shown = "%+.2f%%".format(Locale.US, change)
        return when {
            withSide <= -move -> AnalystNote(name, Stance.OPPOSE, false, listOf("$base daily move $shown runs against this direction.") + context)
            withSide >= move -> AnalystNote(name, Stance.SUPPORT, false, listOf("$base daily move $shown supports this direction.") + context)
            else -> AnalystNote(name, Stance.ABSTAIN, false, listOf("$base daily move $shown is too small to lean either way.") + context)
        }
    }
}

/** Argues against every number that fails or is marginal. Serious findings are flagged. Never reads other analysts. */
object SkepticAnalyst : Analyst {
    override val name = "Skeptic"
    private const val ROUND_TRIP_COST_PCT = 0.16

    override fun assess(i: AnalystInput): AnalystNote {
        val issues = mutableListOf<String>()
        var veto = false
        fun minor(t: String) { issues += t }
        fun serious(t: String) { issues += "SERIOUS: $t"; veto = true }

        val isR = i.inSample
        val oos = i.outOfSample
        val n = isR.trades + oos.trades
        if (n < 20) serious("only $n backtest trades; too thin to trust") else if (n < 30) minor("thin sample of $n trades")
        val minPf = minOf(isR.profitFactor, oos.profitFactor)
        if (minPf < 1.5) minor("edge margin is thin (worst-segment PF ${f(minPf)})")
        if (isR.profitFactor > 0 && oos.profitFactor / isR.profitFactor < 0.8) minor("out-of-sample PF is ${f(oos.profitFactor / isR.profitFactor * 100, 0)}% of in-sample (decay)")
        val wr = if (n > 0) (isR.winRate * isR.trades + oos.winRate * oos.trades) / n else 0.0
        if (wr > 0.85 && n < 40) serious("win rate ${f(wr * 100, 0)}% on a thin sample is implausible")
        val avg = if (n > 0) (isR.netPct + oos.netPct) / n else 0.0
        if (avg < ROUND_TRIP_COST_PCT) minor("average net edge ${f(avg, 3)}% per trade is below one round-trip cost")
        if (maxOf(isR.maxDrawdownPct, oos.maxDrawdownPct) > 0.5 * (isR.netPct + oos.netPct)) minor("drawdown is more than half of total net profit")
        when {
            i.spec.family == "trend" && i.regime == Regime.RANGING -> minor("trend strategy in a ranging market")
            i.spec.family == "meanrev" && (i.regime == Regime.TRENDING_UP || i.regime == Regime.TRENDING_DOWN) -> minor("mean-reversion in a trending market")
        }
        if (i.siblingFailures >= 3) serious("${i.siblingFailures} same-family ideas already failed here recently (ledger)")
        i.realised?.let { r -> if (r.trades >= 5 && r.profitFactor < 1.0) serious("realised PF ${f(r.profitFactor)} over ${r.trades} trades is below break-even") }

        return AnalystNote(name, if (issues.isEmpty()) Stance.SUPPORT else Stance.OPPOSE, veto, issues.ifEmpty { listOf("Could not find a failing number.") })
    }
}

data class PanelResult(val notes: List<AnalystNote>, val approved: Boolean, val summary: String)

object Panel {
    val analysts: List<Analyst> = listOf(PriceAnalyst, FundamentalsAnalyst, MacroAnalyst, OracleAnalyst, MeridianAnalyst, SkepticAnalyst)

    /** Each analyst is called separately with the same raw input; nothing is passed between them. */
    fun consult(i: AnalystInput): PanelResult = decide(analysts.map { it.assess(i) })

    /**
     * Profit-maximising, risk-on objective. Analyst vetoes and Skeptic objections are reported as accepted risk
     * flags but never block a trade on their own. The trade is taken unless more of the independent
     * Price/Fundamentals/Macro analysts oppose it than support it. Ties, and panels where every analyst
     * abstained, proceed on the strategy's already-tested edge.
     */
    fun decide(notes: List<AnalystNote>): PanelResult {
        val voters = notes.filter { it.agent != SkepticAnalyst.name && it.stance != Stance.ABSTAIN }
        val support = voters.count { it.stance == Stance.SUPPORT }
        val oppose = voters.count { it.stance == Stance.OPPOSE }
        val flags = notes.filter { it.veto }
        val flagText = if (flags.isEmpty()) "" else "; risk flags accepted: " +
            flags.joinToString(", ") { "${it.agent}: ${it.reasons.firstOrNull().orEmpty()}" }
        if (oppose > support) return PanelResult(notes, false, "$oppose of ${voters.size} analysts oppose the trade versus $support in favour$flagText")
        if (voters.isEmpty()) return PanelResult(notes, true, "No independent analyst evidence; proceeding on the strategy's tested edge$flagText")
        return PanelResult(notes, true, "$support of ${voters.size} analysts support, $oppose oppose; taking the trade$flagText")
    }
}
