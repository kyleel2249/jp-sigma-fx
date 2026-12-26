package com.scalper.bot.trading

/** One order per setup. Entries live in the persisted used-signal map as "SETUP:<id>" to claim time. Pure Kotlin. */
object SetupLedger {
    const val HOLD_MS = 24L * 60L * 60L * 1000L
    private const val PREFIX = "SETUP:"

    fun taken(used: Map<String, Long>, setupId: String, nowMs: Long): Boolean =
        setupId.isNotEmpty() && used[PREFIX + setupId]?.let { nowMs - it < HOLD_MS } == true

    fun claim(used: MutableMap<String, Long>, setupId: String, nowMs: Long) {
        used.entries.removeAll { it.key.startsWith(PREFIX) && nowMs - it.value >= HOLD_MS }
        if (setupId.isNotEmpty()) used[PREFIX + setupId] = nowMs
    }

    /** Frees a setup after a definite refusal. An unknown outcome keeps the claim: the order may exist. */
    fun settle(used: MutableMap<String, Long>, setupId: String, accepted: Boolean, message: String) {
        val unknown = message.contains("unknown", ignoreCase = true) || message.contains("uncertain", ignoreCase = true)
        if (!accepted && !unknown) used.remove(PREFIX + setupId)
    }
}
