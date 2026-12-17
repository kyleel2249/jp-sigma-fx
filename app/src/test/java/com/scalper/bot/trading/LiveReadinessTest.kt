package com.scalper.bot.trading

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class LiveReadinessTest {
    private val londonWednesday = Instant.parse("2026-12-09T09:30:00Z").toEpochMilli()
    private val saturday = Instant.parse("2026-12-12T09:30:00Z").toEpochMilli()
    private val promoted = LivePairStatus(TradingDept.DAY, "SOLUSDT", null)
    private val unpromoted = LivePairStatus(TradingDept.SCALPING, "SOLUSDT", "3/20 Demo trades")

    private fun evaluate(
        nowMs: Long = londonWednesday, accountLive: Boolean = true, serverMode: String? = "live",
        serverBlocker: String? = null, hasKeys: Boolean = true, suspension: String? = null,
        pairs: List<LivePairStatus> = listOf(promoted, unpromoted)
    ) = LiveReadiness.evaluate(nowMs, accountLive, true, serverMode, serverBlocker, hasKeys, true, suspension, pairs)

    @Test fun readyWhenEveryCheckPassesAndOnePairIsPromoted() {
        val r = evaluate()
        assertTrue(r.checks.joinToString { "${it.label}=${it.ok}" }, r.ready)
        assertEquals(1, r.eligiblePairs)
    }

    @Test fun switchedOnWithoutPromotedPairsIsNotReady() {
        val r = evaluate(pairs = listOf(unpromoted))
        assertFalse(r.ready)
        assertTrue(r.headline.contains("no pair is eligible"))
    }

    @Test fun eachMissingRequirementBlocks() {
        listOf(
            evaluate(accountLive = false), evaluate(serverMode = "paper"), evaluate(serverMode = null),
            evaluate(serverBlocker = "Bitget authentication failed"), evaluate(hasKeys = false),
            evaluate(suspension = "unprotected position"), evaluate(nowMs = saturday)
        ).forEach { r ->
            assertFalse(r.ready)
            assertEquals(1, r.checks.count { !it.ok })
        }
    }

    @Test fun protectionTextMatchesTheStopSwitch() {
        val claimsStop = EntryStopPolicy.entryProtection.startsWith("Stop-loss and take-profit")
        assertEquals(EntryStopPolicy.ATTACH_STOP_LOSS_AT_ENTRY, claimsStop)
    }
}
