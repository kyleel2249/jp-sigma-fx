package com.scalper.bot.data

import kotlinx.coroutines.CancellationException
import org.json.JSONObject

/** Spot currency rates for the synthetic crosses. Always validated; never an empty "success". */
sealed class FxFeed {
    class Ok(val pair: String, val interval: String, val provider: String, val klines: List<Kline>) : FxFeed()
    /** [coolingDown] means no request was made because the same feed failed moments ago. */
    class Unavailable(val pair: String, val interval: String, val reason: String, val coolingDown: Boolean = false) : FxFeed()
}

/**
 * FX candles for the retest cross agents, from the backend's validated provider chain (/api/market/fx: Twelve Data,
 * Alpha Vantage, then Bitget forex CFD). The app never asks Bitget for these symbols itself. A failing feed backs off
 * through [FeedBreaker].
 */
object FxRepository {
    /** Any pair of two different currencies, however it is written ("AUDCAD", "AUDCAD.s", "AUD/CAD"); the server resolves it for Twelve Data. */
    fun supports(pair: String): Boolean = ForexMarketUniverse.legs(canonical(pair)) != null

    /** The six-letter spot code the server's /api/market/fx expects. */
    fun canonical(pair: String): String = ForexMarketUniverse.canonicalForexPair(pair.replace("/", ""))
    private val barMs = mapOf("15m" to 15 * 60_000L, "1h" to 60 * 60_000L)
    private val minBars = mapOf("15m" to RetestDataRequirements.MIN_BARS_15M, "1h" to RetestDataRequirements.MIN_BARS_1H)
    private val fetchBars = mapOf("15m" to RetestDataRequirements.FETCH_BARS_15M, "1h" to RetestDataRequirements.FETCH_BARS_1H)

    /** Pure: turns an HTTP answer into a validated feed. Tested on the JVM. */
    fun evaluate(pair: String, interval: String, httpCode: Int, body: String, nowMs: Long): FxFeed {
        val bar = barMs[interval] ?: return FxFeed.Unavailable(pair, interval, "unsupported_interval")
        if (httpCode != 200) {
            val status = runCatching { JSONObject(body).optString("status") }.getOrDefault("")
            return FxFeed.Unavailable(pair, interval, if (status == "data_unavailable") "providers_unavailable" else "http_$httpCode")
        }
        val root = try { JSONObject(body) } catch (_: Exception) { return FxFeed.Unavailable(pair, interval, "invalid_payload") }
        val provider = root.optString("provider", "unknown")
        val candles = FeedValidator.closed(MarketParsers.parseKlines(body), bar, nowMs)
        val verdict = FeedValidator.validate(candles, bar, minBars.getValue(interval), nowMs)
        return if (verdict.ok) FxFeed.Ok(pair, interval, provider, candles) else FxFeed.Unavailable(pair, interval, "rejected:${verdict.reason}")
    }

    suspend fun klines(requested: String, interval: String, nowMs: Long = System.currentTimeMillis()): FxFeed {
        if (!supports(requested)) return FxFeed.Unavailable(requested, interval, "unsupported_pair")
        val pair = canonical(requested)
        if (!BackendConfig.isConfigured) return FxFeed.Unavailable(pair, interval, "backend_not_configured")
        val key = "fx:$pair:$interval"
        val wait = FeedBreaker.waitMs(key, nowMs)
        if (wait > 0L) return FxFeed.Unavailable(pair, interval, FeedBreaker.reason(key) ?: "cooling_down", coolingDown = true)
        val feed = try {
            val r = ApiClient.get("/api/market/fx?pair=$pair&interval=$interval&limit=${fetchBars[interval] ?: RetestDataRequirements.FETCH_BARS_1H}")
            evaluate(pair, interval, r.code, r.body, nowMs)
        } catch (e: CancellationException) { throw e } catch (_: Exception) {
            FxFeed.Unavailable(pair, interval, "network_error")
        }
        if (feed is FxFeed.Unavailable) FeedBreaker.failure(key, feed.reason, nowMs) else FeedBreaker.success(key)
        return feed
    }
}
