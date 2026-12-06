package com.scalper.bot.agents

import com.scalper.bot.data.ApiClient
import com.scalper.bot.data.ApiResponse
import com.scalper.bot.data.AuthRepository
import java.util.concurrent.ConcurrentHashMap

/** The backend's market intelligence for one contract, reused for a minute so a long pair scan stays within limits. */
object IntelligenceFeed {
    private const val TTL_MS = 60_000L
    private class Held(val atMs: Long, val response: ApiResponse)
    private val held = ConcurrentHashMap<String, Held>()

    suspend fun get(symbol: String): ApiResponse {
        val key = symbol.uppercase().filter { it.isLetterOrDigit() }
        val now = System.currentTimeMillis()
        held[key]?.takeIf { now - it.atMs < TTL_MS }?.let { return it.response }
        val response = ApiClient.get("/api/intelligence?symbol=$key", AuthRepository.idToken())
        // Failures are not held: the next pass asks again.
        if (response.code == 200) held[key] = Held(now, response)
        return response
    }
}
