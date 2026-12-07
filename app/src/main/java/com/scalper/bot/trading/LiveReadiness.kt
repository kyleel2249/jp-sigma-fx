package com.scalper.bot.trading

/** One line of the Live checklist. */
data class ReadinessCheck(val label: String, val ok: Boolean, val detail: String)

/** Whether one department pair may place real orders now, and if not, why. */
data class LivePairStatus(val dept: TradingDept, val symbol: String, val refusal: String?) {
    val eligible: Boolean get() = refusal == null
}

data class LiveReadinessReport(val checks: List<ReadinessCheck>, val pairs: List<LivePairStatus>) {
    val eligiblePairs: Int get() = pairs.count { it.eligible }

    /** True when nothing known stops the department bots from sending a real order on the next qualifying signal. */
    val ready: Boolean get() = checks.all { it.ok } && eligiblePairs > 0

    val headline: String
        get() {
            val open = checks.count { !it.ok }
            return when {
                ready -> "Ready: $eligiblePairs pair(s) can place real orders on a qualifying signal."
                open == 0 -> "Switched on, but no pair has passed the promotion gate, so no real order can be placed yet."
                else -> "Not trading Live: $open item(s) to fix, $eligiblePairs pair(s) promoted."
            }
        }
}

/**
 * Explains, in one place, what stands between the department bots and a real order. It only reports: every rule here is
 * enforced by the trading loop, the execution router and the server, and nothing in this file changes any of them.
 */
object LiveReadiness {
    fun evaluate(
        nowMs: Long,
        accountLive: Boolean,
        autoRunning: Boolean,
        serverMode: String?,
        serverBlocker: String?,
        hasKeys: Boolean,
        phoneExecution: Boolean,
        suspension: String?,
        pairs: List<LivePairStatus>
    ): LiveReadinessReport {
        val checks = ArrayList<ReadinessCheck>()
        checks += ReadinessCheck("Live account selected", accountLive,
            if (accountLive) "Real orders may be sent" else "Tap LIVE above and confirm")
        checks += ReadinessCheck("Auto switch on", autoRunning,
            if (autoRunning) "Agents and bots are scanning" else "Turn Auto on to start them")
        val serverOk = serverMode == "live" && serverBlocker == null
        checks += ReadinessCheck("Server Live mode", serverOk, when {
            serverOk -> "The backend reports Live and ready"
            serverMode == null -> "The backend has not answered yet"
            serverMode != "live" -> "The backend reports $serverMode mode"
            else -> serverBlocker.orEmpty()
        })
        checks += ReadinessCheck("Bitget keys on this phone", hasKeys,
            if (hasKeys) "Saved in the API vault" else "Save them in Assets > API vault")
        checks += ReadinessCheck("Device execution", phoneExecution,
            if (phoneExecution) "Department orders go from this phone" else "Turn it on in the status bar")
        // Session and weekend rules come from the same policy the trading loop uses.
        val clock = LiveAutoPolicy.blockers(nowMs, phoneExecution = true, hasKeys = true, marketContextOk = true)
        checks += ReadinessCheck("Trading window", clock.isEmpty(), clock.firstOrNull() ?: "London or New York is open")
        checks += ReadinessCheck("No safety suspension", suspension == null, suspension ?: "Trading is not suspended")
        return LiveReadinessReport(checks, pairs)
    }
}
