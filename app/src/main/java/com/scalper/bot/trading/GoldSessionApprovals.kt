package com.scalper.bot.trading

import com.scalper.bot.agents.SessionGate
import com.scalper.bot.agents.TradingSession
import java.util.concurrent.ConcurrentHashMap

data class GoldSessionApproval(
    val session: TradingSession,
    val gate: SessionGate,
    val strategyVersion: String,
    val holdoutFingerprint: String,
    val observedAtMs: Long
)

/** Short-lived evidence hand-off from the Gold scanner to the one live order it just approved. */
object GoldSessionApprovals {
    private val approvals = ConcurrentHashMap<String, GoldSessionApproval>()
    fun put(symbol: String, approval: GoldSessionApproval) { approvals[symbol] = approval }
    fun take(symbol: String, nowMs: Long = System.currentTimeMillis()): GoldSessionApproval? {
        val item = approvals.remove(symbol) ?: return null
        return item.takeIf { nowMs >= it.observedAtMs && nowMs - it.observedAtMs <= 30_000L }
    }
}
