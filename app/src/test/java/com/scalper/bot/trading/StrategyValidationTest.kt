package com.scalper.bot.trading

import com.scalper.bot.desk.MarketRegime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StrategyValidationTest {
    private val day = TradingDept.DAY
    private val span = 1_000_000L

    /** Spreads [nets] evenly across the span; regimes cycle through [regimes]. */
    private fun report(nets: List<Double>, regimes: List<MarketRegime>): BacktestReport {
        val trades = nets.mapIndexed { i, n -> DeptTrade(span * (i + 1) / (nets.size + 1), day, "BTCUSDT", false, n, listOf("bos"), "LONDON") }
        return BacktestReport(day, "BTCUSDT", 1000, trades, nets.indices.map { regimes[it % regimes.size] }, 0L, span)
    }

    private val steady = List(75) { if (it % 4 == 3) -0.2 else 0.6 }

    @Test fun steadyProfitOnAllPeriodsPasses() {
        val v = StrategyValidation.assess(report(steady, listOf(MarketRegime.TRENDING, MarketRegime.RANGING)), 1L)
        assertTrue(v.reasons.toString(), v.passed)
        assertEquals(setOf(MarketRegime.TRENDING, MarketRegime.RANGING), v.allowedRegimes)
        assertNotNull(v.expectation)
    }

    @Test fun profitThatFadesOnUnseenDataIsRefused() {
        val nets = List(18) { 0.4 } + List(12) { -0.3 }
        val v = StrategyValidation.assess(report(nets, listOf(MarketRegime.TRENDING)), 1L)
        assertFalse(v.passed)
        assertTrue(v.allowedRegimes.isEmpty())
    }

    @Test fun tooFewTradesIsNotProof() {
        val v = StrategyValidation.assess(report(List(8) { 0.5 }, listOf(MarketRegime.TRENDING)), 1L)
        assertFalse(v.passed)
        assertEquals(StrategyEvidenceClass.INSUFFICIENT_EVIDENCE, v.evidenceClass)
        assertTrue(v.reasons.toString(), v.reasons.any { it.contains("trades") })
    }

    @Test fun adequateSampleWithNegativeExpectancyIsGenuineFailure() {
        val v = StrategyValidation.assess(report(List(75) { -0.2 }, listOf(MarketRegime.TRENDING)), 1L)
        assertFalse(v.passed)
        assertEquals(StrategyEvidenceClass.GENUINE_FAILURE, v.evidenceClass)
    }

    @Test fun insufficientEvidenceIsNotAddedToStickyRejectedRegistry() {
        RejectedRegistry.attach(null) { }
        ValidationRegistry.attach(null) { }
        val v = StrategyValidation.assess(report(List(8) { 0.5 }, listOf(MarketRegime.TRENDING)), 1L)
        ValidationRegistry.record(v)
        assertEquals(StrategyEvidenceClass.INSUFFICIENT_EVIDENCE, v.evidenceClass)
        assertNull(RejectedRegistry.get(RejectedRegistry.pairKey(day, "BTCUSDT")))
        ValidationRegistry.clear()
    }

    @Test fun openPolicyDoesNotSuppressGenuineLiveFailureRejection() {
        val previous = EntryPolicy.mode
        EntryPolicy.select(EntryPolicyMode.OPEN)
        try {
            RejectedRegistry.attach(null) { }
            ValidationRegistry.attach(null) { }
            val failed = StrategyValidation.assess(report(List(75) { -0.2 }, listOf(MarketRegime.TRENDING)), 2L)
            assertEquals(StrategyEvidenceClass.GENUINE_FAILURE, failed.evidenceClass)
            ValidationRegistry.record(failed)
            assertNotNull(RejectedRegistry.get(RejectedRegistry.pairKey(day, "BTCUSDT")))
            assertTrue(ValidationRegistry.describe(emptyList(), day, "BTCUSDT").contains("GENUINE FAILURE"))
        } finally {
            ValidationRegistry.clear()
            RejectedRegistry.clear()
            EntryPolicy.select(previous)
        }
    }

    @Test fun losingRegimeIsExcluded() {
        val nets = List(75) { if (it % 2 == 0) 0.5 else -0.1 }
        val v = StrategyValidation.assess(report(nets, listOf(MarketRegime.TRENDING, MarketRegime.RANGING)), 1L)
        // Even indices (trending) earn; odd indices (ranging) lose slightly.
        assertFalse(v.passed)
        assertTrue(v.reasons.toString(), v.reasons.any { it.contains("only 1 profitable market regimes") })
        assertTrue(v.allowedRegimes.isEmpty())
    }

    @Test fun departmentLivePromotionMatchesCanonicalServerSampleAndRiskThresholds() {
        assertEquals(30, StrategyValidation.MIN_FIT_FREE_TRADES)
        assertEquals(1.10, StrategyValidation.MIN_PROFIT_FACTOR, 1e-9)
        assertEquals(1.10, StrategyValidation.MIN_UNSEEN_PROFIT_FACTOR, 1e-9)
        assertEquals(2, StrategyValidation.MIN_ALLOWED_REGIMES)
        assertEquals(20.0, StrategyValidation.MAX_OUT_OF_SAMPLE_DRAWDOWN_PCT, 1e-9)
        assertEquals(20.0, maxDrawdownPct(listOf(10.0, -20.0))!!, 1e-6)
        assertNull(maxDrawdownPct(emptyList()))
        assertEquals(20, ForwardCheck.MIN_TRADES)
    }

    @Test fun forwardResultsAreComparedWithExpectation() {
        val exp = Expectation(12, 0.30, 70.0, 0.2)
        assertEquals(ForwardState.PENDING, ForwardCheck.compare(exp, List(5) { 0.3 }).state)
        assertEquals(ForwardState.ON_TRACK, ForwardCheck.compare(exp, List(20) { 0.28 + (it % 2) * 0.04 }).state)
        assertEquals(ForwardState.DIVERGING, ForwardCheck.compare(exp, List(20) { 0.05 + (it % 2) * 0.02 }).state)
        assertEquals(ForwardState.DIVERGING, ForwardCheck.compare(exp, List(20) { -0.1 }).state)
        assertEquals(ForwardState.PENDING, ForwardCheck.compare(null, List(30) { 0.3 }).state)
        val nearFlatExpectation = Expectation(30, 0.4133, 70.0, 0.0)
        assertEquals(ForwardState.ON_TRACK, ForwardCheck.compare(nearFlatExpectation, List(30) { 0.4 }).state)
    }

    @Test fun promotionNeedsFreshPassedValidationAndForwardAgreement() {
        ValidationRegistry.attach(null) { }
        val now = 10_000_000_000L
        val demo = List(30) { DeptTrade(now - 1000L * (30 - it), day, "BTCUSDT", false, 0.4, listOf("bos"), "LONDON") }
        assertNotNull(ValidationRegistry.refusal(demo, day, "BTCUSDT", now))
        val good = StrategyValidation.assess(report(steady, listOf(MarketRegime.TRENDING, MarketRegime.RANGING)), now - 31_000L)
        ValidationRegistry.record(good)
        assertNull(ValidationRegistry.refusal(demo, day, "BTCUSDT", now))
        val bad = demo.map { it.copy(netPct = -0.05) }
        assertNotNull(ValidationRegistry.refusal(bad, day, "BTCUSDT", now))
        assertNotNull(ValidationRegistry.refusal(demo, day, "BTCUSDT", now + ValidationRegistry.MAX_AGE_MS + 5000L))
        assertNull(ValidationRegistry.regimeRefusal(day, "BTCUSDT", MarketRegime.TRENDING))
        assertNotNull(ValidationRegistry.regimeRefusal(day, "BTCUSDT", null))
        assertNotNull(ValidationRegistry.regimeRefusal(day, "BTCUSDT", MarketRegime.UNKNOWN))
        assertNotNull(ValidationRegistry.regimeRefusal(day, "BTCUSDT", MarketRegime.VOLATILE))
        ValidationRegistry.clear()
    }

    @Test fun livePromotionWaitsForTwentyPostValidationDemoTrades() {
        ValidationRegistry.attach(null) { }
        val now = 20_000_000_000L
        val validation = StrategyValidation.assess(report(steady, listOf(MarketRegime.TRENDING, MarketRegime.RANGING)), now)
        ValidationRegistry.record(validation)
        val preValidation = List(30) { i -> DeptTrade(now - 60_000L + i, day, "BTCUSDT", false, 0.5, listOf("bos"), "LONDON") }
        assertTrue(ValidationRegistry.refusal(preValidation, day, "BTCUSDT", now)!!.contains("forward Demo evidence incomplete"))
        val postValidation = List(20) { i -> DeptTrade(now + i + 1, day, "BTCUSDT", false, 0.5, listOf("bos"), "LONDON") }
        assertNull(ValidationRegistry.refusal(postValidation, day, "BTCUSDT", now + 100L))
        ValidationRegistry.clear()
    }
    @Test fun openEntryPolicyCannotBypassLivePromotionOrRegimeGates() {
        val previous = EntryPolicy.mode
        EntryPolicy.select(EntryPolicyMode.OPEN)
        try {
            ValidationRegistry.attach(null) { }
            val now = 30_000_000_000L
            assertNotNull(ValidationRegistry.refusal(emptyList(), day, "BTCUSDT", now))
            val validation = StrategyValidation.assess(report(steady, listOf(MarketRegime.TRENDING, MarketRegime.RANGING)), now)
            ValidationRegistry.record(validation)
            val forward = List(30) { i -> DeptTrade(now + i + 1, day, "BTCUSDT", false, 0.5, listOf("bos"), "LONDON") }
            assertNull(ValidationRegistry.refusal(forward, day, "BTCUSDT", now + 100L))
            assertNotNull(ValidationRegistry.regimeRefusal(day, "BTCUSDT", MarketRegime.VOLATILE))
            assertFalse(mustBlockLiveRegime(live = true, openPolicyBypassed = true))
            assertFalse(mustBlockLiveRegime(live = false, openPolicyBypassed = true))
            assertTrue(mustBlockLiveRegime(live = true, openPolicyBypassed = false))
            assertTrue(mustBlockLiveRegime(live = false, openPolicyBypassed = false))
        } finally {
            ValidationRegistry.clear()
            EntryPolicy.select(previous)
        }
    }

    @Test fun savedValidationReadsBack() {
        val v = StrategyValidation.assess(report(steady, listOf(MarketRegime.TRENDING)), 5L)
        val back = ValidationRegistry.decode(ValidationRegistry.encode(listOf(v)))!!.values.single()
        assertEquals(v, back)
        assertNull(ValidationRegistry.decode("not json"))
    }
}
