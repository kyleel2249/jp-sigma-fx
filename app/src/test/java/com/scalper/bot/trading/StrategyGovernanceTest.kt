package com.scalper.bot.trading

import com.scalper.bot.agents.HypothesisLedger
import com.scalper.bot.agents.AgentCycle
import com.scalper.bot.agents.Research
import com.scalper.bot.agents.TradingSession
import com.scalper.bot.desk.MarketRegime
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StrategyGovernanceTest {
    @After fun reset() = RejectedRegistry.clear()

    @Test fun dayStructureLiquidityAndFvgWinTheVote() {
        val b = EvidenceFamilies.fromTags("Atlas", listOf("htf_bias", "bos", "session_sweep", "fvg_retest"), true, true)
        val checks = b.check(TradingSession.LONDON.name)
        assertTrue(checks.first { it.name == "Directional family quorum" }.passed)
        assertTrue(checks.filter { it.name.startsWith("Mandatory gate") }.all { it.passed })
        // Order flow is not evidence here, and the ballot says so rather than hiding it.
        assertFalse(checks.first { it.name == "Evidence family order_flow" }.passed)
    }

    @Test fun forexCfdBallotUsesCandleEvidenceWithoutInventingOrderFlow() {
        ForexCfdGovernance.attach("EURUSD.s", "FOREX:SCALP_EMA_MOMENTUM",
            "H1 trend structure", "M1 pullback rejection", "EMA momentum and RSI confirmation")
        val ballot = OrderBallots.take("EURUSD.s")
        assertNotNull(ballot)
        val checks = ballot!!.check(TradingSession.LONDON.name)
        assertTrue(checks.first { it.name == "Directional family quorum" }.passed)
        assertTrue(checks.filter { it.name.startsWith("Mandatory gate") }.all { it.passed })
        assertFalse(checks.any { it.name.contains("order_flow") })
    }

    @Test fun candleProxiesNeverCountAsEvidence() {
        val checks = EvidenceFamilies.fromTags("Scalper", listOf("absorption_proxy", "aggression_proxy", "cvd_divergence_proxy"), true, true).check()
        assertFalse(checks.first { it.name == "Directional family quorum" }.passed)
    }

    @Test fun oneFamilyOrAFailedGateIsRefused() {
        val one = EvidenceFamilies.fromTags("X", listOf("liquidity_sweep"), true, true).check(TradingSession.LONDON.name)
        assertFalse(one.first { it.name == "Directional family quorum" }.passed)
        val two = EvidenceFamilies.fromTags("X", listOf("liquidity_sweep", "tape_aggression"), true, true).check(TradingSession.NEW_YORK.name)
        assertFalse(two.first { it.name == "Directional family quorum" }.passed)
        val gate = EvidenceFamilies.fromTags("X", listOf("liquidity_sweep", "tape_aggression", "bos"), true, false).check(TradingSession.LONDON.name)
        assertTrue(gate.first { it.name == "Directional family quorum" }.passed)
        assertFalse(gate.first { it.name == "Mandatory gate risk_market_regime" }.passed)
    }

    @Test fun sessionEvidenceBallotFollowsTheFourDirectionalFamilies() {
        val none = EvidenceFamilies.fromSession("cycle", false, false, false, false, true, true).check(TradingSession.NEW_YORK.name)
        assertEquals("0 of 4 required (none)", none.first { it.name == "Directional family quorum" }.detail)
        assertEquals(3, ApprovalStandard.minDirectionalFamilies(TradingSession.LONDON.name))
        assertEquals(4, ApprovalStandard.minDirectionalFamilies(TradingSession.NEW_YORK.name))
    }

    @Test fun openPolicyCannotBypassMandatoryLiveGovernance() {
        assertTrue(mustRefuseGovernance(com.scalper.bot.data.TradingModeStore.LIVE, false, true))
        assertFalse(mustRefuseGovernance(com.scalper.bot.data.TradingModeStore.DEMO, false, true))
        assertTrue(mustRefuseGovernance(com.scalper.bot.data.TradingModeStore.DEMO, false, false))
        assertFalse(mustRefuseGovernance(com.scalper.bot.data.TradingModeStore.LIVE, true, false))
    }

    @Test fun aBallotIsConsumedOnceAndExpires() {
        val ballot = EvidenceFamilies.fromTags("X", listOf("bos"), true, true)
        OrderBallots.put("BTCUSDT", ballot, 1_000L)
        assertNotNull(OrderBallots.take("BTCUSDT", 2_000L))
        assertNull(OrderBallots.take("BTCUSDT", 2_000L))
        OrderBallots.put("ETHUSDT", ballot, 1_000L)
        assertNull(OrderBallots.take("ETHUSDT", 1_000L + ApprovalStandard.BALLOT_TTL_MS + 1))
    }

    @Test fun costStressCatchesEdgeThatDoublesCostsErase() {
        assertNull(CostStress.failure("t", List(10) { 0.6 }))
        assertNotNull(CostStress.failure("t", List(10) { 0.15 }))
        assertNull(CostStress.failure("t", emptyList()))
        assertEquals(0.6 - ApprovalStandard.ROUND_TRIP_COST_PCT, CostStress.stress(listOf(0.6)).single(), 1e-9)
    }

    @Test fun validationRefusesAnEdgeThatOnlyWorksAtTodaysCosts() {
        val span = 1_000_000L
        val nets = List(30) { if (it % 4 == 3) -0.1 else 0.22 }
        val trades = nets.mapIndexed { i, n -> DeptTrade(span * (i + 1) / 31, TradingDept.DAY, "BTCUSDT", false, n, listOf("bos"), "LONDON") }
        val v = StrategyValidation.assess(BacktestReport(TradingDept.DAY, "BTCUSDT", 1000, trades, nets.indices.map { MarketRegime.TRENDING }, 0L, span), 1L)
        assertFalse(v.passed)
        assertTrue(v.reasons.toString(), v.reasons.any { it.contains("fails at 2x costs") })
    }

    @Test fun failedPairValidationStaysRejectedForLiveOnlyUntilReleased() {
        RejectedRegistry.attach(null) { }
        val key = RejectedRegistry.pairKey(TradingDept.DAY, "BTCUSDT")
        RejectedRegistry.reject(key, "not profitable after costs", "Day validation", liveOnly = true, nowMs = 5L)
        RejectedRegistry.reject(key, "a later, different reason", "other", liveOnly = false, nowMs = 9L)
        assertEquals("not profitable after costs", RejectedRegistry.get(key)!!.reason)
        assertNotNull(RejectedRegistry.blocked(key, live = true))
        assertNull(RejectedRegistry.blocked(key, live = false))
        RejectedRegistry.release(key)
        assertNull(RejectedRegistry.blocked(key, live = true))
    }

    @Test fun rejectionsSurviveRestart() {
        var saved = ""
        RejectedRegistry.attach(null) { saved = it }
        RejectedRegistry.reject("SPEC:abc", "failed the Breaker", "ledger", liveOnly = false, nowMs = 7L)
        RejectedRegistry.clear()
        RejectedRegistry.attach(saved) { }
        assertEquals("failed the Breaker", RejectedRegistry.get("SPEC:abc")!!.reason)
    }

    @Test fun passingValidationDoesNotLiftARejection() {
        RejectedRegistry.attach(null) { }
        val key = RejectedRegistry.pairKey(TradingDept.SCALPING, "SOLUSDT")
        RejectedRegistry.reject(key, "unseen period is not profitable", "validation", liveOnly = true)
        ValidationRegistry.attach(null) { }
        ValidationRegistry.record(ValidationReport(TradingDept.SCALPING, "SOLUSDT", 1L, true, emptyList(), setOf(MarketRegime.TRENDING), null, emptyList()))
        assertNotNull(PromotionGate.liveRefusal(emptyList(), TradingDept.SCALPING, "SOLUSDT"))
        assertNotNull(RejectedRegistry.get(key))
        ValidationRegistry.clear()
    }

    @Test fun breakerFailureBlocksTheIdeaOnEverySymbolAndRegime() {
        RejectedRegistry.attach(null) { }
        val ledger = HypothesisLedger().also { it.permanentRejections = true }
        val spec = AgentCycle.generate(Research(com.scalper.bot.agents.Regime.RANGING, 0.3, 0.0)).first()
        assertNull(ledger.isKnownBad(spec, "ETHUSDT", "TRENDING", 5L))
        ledger.record(spec, "BTCUSDT", "RANGING", "BREAKER", "failed at 2x costs", null, 5L)
        val elsewhere = ledger.isKnownBad(spec, "ETHUSDT", "TRENDING", 6L)
        assertNotNull(elsewhere)
        assertEquals("REJECTED", elsewhere!!.stage)
    }

    @Test fun criticHoldsAStrategyWithAnUnreviewedLossStreak() {
        fun passed(i: CriticInput) = CriticGate.review(i).all { it.passed }
        assertFalse(passed(CriticInput(false, listOf(false, true, true, true), lossAwaitingReview = true)))
        assertTrue(passed(CriticInput(false, listOf(false, true, true, true), lossAwaitingReview = false)))
        assertTrue(passed(CriticInput(false, listOf(true, true, false, true), lossAwaitingReview = true)))
        assertFalse(passed(CriticInput(true, emptyList(), lossAwaitingReview = false)))
    }
}
