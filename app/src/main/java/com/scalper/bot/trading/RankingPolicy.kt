package com.scalper.bot.trading

import com.scalper.bot.data.ApiClient
import com.scalper.bot.data.AuthRepository
import com.scalper.bot.data.BackendConfig
import kotlinx.coroutines.CancellationException
import org.json.JSONObject

/**
 * Best strategies only. The weekend research job ranks the strategies per symbol and the backend publishes the result.
 * Orders sent straight from this phone never reach the server's order route, so the same rule is applied here.
 * Only the FX retest strategy is backtested, so only FX retest orders (strategy id "FXBR:...") are subject to it.
 *
 * No ranking published yet = not blocked (bootstrapping). A ranking that cannot be confirmed, or is older than 14 days,
 * holds FX retest live orders.
 */
object RankingPolicy {
    const val RETEST_STRATEGY = "fx-break-retest"
    const val MAX_AGE_MS = 14L * 24 * 60 * 60 * 1000
    private const val REFRESH_MS = 5L * 60 * 1000

    data class Snapshot(val bootstrapping: Boolean, val generatedAt: Long, val eligible: Set<String>)

    @Volatile private var snapshot: Snapshot? = null
    @Volatile private var fetchedAt = 0L

    /** The ranked strategy a phone strategy id belongs to, or null when that strategy is not ranked. */
    fun rankedStrategy(strategyId: String?): String? =
        if (strategyId != null && strategyId.startsWith("FXBR:")) RETEST_STRATEGY else null

    /** Why a ranked strategy may not trade [symbol] live, or null when it may. Pure: the caller supplies the time. */
    fun decide(s: Snapshot?, symbol: String, nowMs: Long): String? = when {
        s == null -> "The weekend strategy ranking could not be confirmed, so FX retest live orders are held. Go online and try again."
        s.bootstrapping -> null
        nowMs - s.generatedAt > MAX_AGE_MS -> "The weekend strategy ranking is older than 14 days, so FX retest live orders are held until a new one is published."
        s.eligible.contains(symbol.trim().uppercase()) -> null
        else -> "The FX retest strategy did not rank among the best in the latest weekend research, so it is benched for live trading."
    }

    fun parse(body: String): Snapshot? = try {
        val o = JSONObject(body)
        if (!o.optBoolean("ok", false)) {
            null
        } else {
            val set = HashSet<String>()
            val arr = o.optJSONArray("eligible")
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    val e = arr.optJSONObject(i) ?: continue
                    if (e.optString("strategyId") == RETEST_STRATEGY) set.add(e.optString("symbol").uppercase())
                }
            }
            Snapshot(o.optBoolean("bootstrapping", false), o.optLong("generatedAt", 0L), set)
        }
    } catch (_: Exception) {
        null
    }

    private suspend fun refresh(nowMs: Long) {
        if (!BackendConfig.isConfigured) return
        val token = AuthRepository.idToken() ?: return
        try {
            val response = ApiClient.get("/api/strategy/ranking", token)
            if (response.code == 200) {
                parse(response.body)?.let { snapshot = it; fetchedAt = nowMs }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // keep the last confirmed ranking
        }
    }

    /** Refusal text for a live order, or null when it may go ahead. Refreshes the ranking at most every five minutes. */
    suspend fun liveRefusal(strategyId: String?, symbol: String, nowMs: Long = System.currentTimeMillis()): String? {
        if (rankedStrategy(strategyId) == null) return null
        if (snapshot == null || nowMs - fetchedAt > REFRESH_MS) refresh(nowMs)
        return decide(snapshot, symbol, nowMs)
    }
}
