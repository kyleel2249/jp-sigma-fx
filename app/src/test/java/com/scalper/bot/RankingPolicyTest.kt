package com.scalper.bot

import com.scalper.bot.trading.RankingPolicy
import com.scalper.bot.trading.RankingPolicy.Snapshot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class RankingPolicyTest {
    private val now = 1_800_000_000_000L
    private val day = 86_400_000L

    @Test fun onlyGoldStrategyIdsAreRanked() {
        assertEquals(RankingPolicy.GOLD_STRATEGY, RankingPolicy.rankedStrategy("GOLD:XAUTUSDT"))
        assertNull(RankingPolicy.rankedStrategy("momentum-v1"))
        assertNull(RankingPolicy.rankedStrategy(null))
    }

    @Test fun noRankingYetDoesNotBlock() {
        assertNull(RankingPolicy.decide(Snapshot(true, 0L, emptySet()), "XAUTUSDT", now))
    }

    @Test fun rankedBestMayTradeAndOthersAreBenched() {
        val s = Snapshot(false, now - day, setOf("XAUTUSDT"))
        assertNull(RankingPolicy.decide(s, "xautusdt", now))
        assertNotNull(RankingPolicy.decide(s, "SOLUSDT", now))
    }

    @Test fun staleOrUnconfirmedRankingHoldsLiveOrders() {
        assertNotNull(RankingPolicy.decide(Snapshot(false, now - 15 * day, setOf("XAUTUSDT")), "XAUTUSDT", now))
        assertNotNull(RankingPolicy.decide(null, "XAUTUSDT", now))
    }
}
