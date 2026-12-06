package com.scalper.bot

import com.scalper.bot.agents.MarketContext
import com.scalper.bot.agents.toContextInputs
import com.scalper.bot.trading.marketBase
import com.scalper.bot.trading.PersonaStrategies
import com.scalper.bot.trading.SetupDirection
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ContextAgentsTest {
    private val live = MarketContext(null, null, null, 3, oracleMarketStatus = "ok", instrumentSymbol = "BTCUSDT", calendarStatus = "ok",
        correlatedMarkets = mapOf("BTC/USD_CHANGE_PCT" to 3.0, "RISK_ASSET_AVERAGE_CHANGE_PCT" to 1.0))

    private fun directions(m: MarketContext?) = PersonaStrategies.contextVotes(m?.toContextInputs()).associate { it.strategyId to it.direction }

    @Test fun oracleAndMeridianVoteWithLiveData() {
        assertEquals(mapOf("agent_oracle" to SetupDirection.LONG, "agent_meridian" to SetupDirection.LONG), directions(live))
    }

    @Test fun theyAbstainWithoutDataOrInsideAnEventWindow() {
        assertTrue(directions(null).values.all { it == SetupDirection.NEUTRAL })
        assertTrue(directions(live.copy(economicEventBlocked = true)).values.all { it == SetupDirection.NEUTRAL })
        assertTrue(directions(live.copy(oracleMarketStatus = "unavailable", correlatedMarkets = emptyMap())).values.all { it == SetupDirection.NEUTRAL })
    }

    @Test fun thousandContractsUseTheUnderlyingAsset() {
        assertEquals("PEPE", marketBase("1000PEPEUSDT"))
        assertEquals("BTC", marketBase("BTCUSDT"))
    }
}
