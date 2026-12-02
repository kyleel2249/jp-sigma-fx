package com.scalper.bot.trading

import org.junit.Assert.*
import org.junit.Test

class AuctionMarketStrategyEngineTest {
    private fun bars() = (0 until 120).map { i ->
        val p = 100.0 + (i % 24) * .12
        MarketCandle(i * 300_000L, p, p + .25, p - .25, p + if (i % 3 == 0) .12 else -.02, 100.0 + (i % 9) * 15.0)
    }
    @Test fun exposesVolumeProfileAndAllStrategyVotes() {
        val r = AuctionMarketStrategyEngine.evaluate(bars())
        assertTrue(r.indicators.keys.containsAll(AuctionIndicatorId.values().toList()))
        assertTrue(r.indicators.values.all { it.isFinite() && it > 0.0 })
        assertTrue(r.signals.map { it.strategyId }.containsAll(listOf("volume_profile_value_area","poc_reclaim_rejection","ict_prior_day_liquidity_raid","wyckoff_spring_upthrust","auction_hvn_lvn_context")))
    }
    @Test fun badOrShortHistoryFailsClosed() {
        assertTrue(AuctionMarketStrategyEngine.evaluate(bars().take(20)).signals.isEmpty())
        val bad = bars().toMutableList().also { it[80] = it[80].copy(volume = Double.NaN) }
        assertTrue(AuctionMarketStrategyEngine.evaluate(bad).signals.isEmpty())
    }
}
