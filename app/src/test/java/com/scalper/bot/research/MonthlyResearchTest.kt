package com.scalper.bot.research

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.YearMonth
import java.util.Random
import kotlin.math.exp

class MonthlyResearchTest {
    private val points = MonthlyHistory.load()
    private val prices = DoubleArray(points.size) { points[it].average }

    private fun refused(text: String) = assertTrue(text, runCatching { MonthlyHistory.parse(text) }.isFailure)

    @Test fun bundledDataIsCompleteAndMatchesSource() {
        assertTrue(points.size >= 671)
        assertEquals(YearMonth.of(1971, 1), points.first().month)
        val byMonth = points.associate { it.month.toString() to it.average }
        assertEquals(2.4058, byMonth.getValue("1971-01"), 0.0)
        assertEquals(1.6529, byMonth.getValue("1992-10"), 0.0)
        assertEquals(1.1320, byMonth.getValue("2022-09"), 0.0)
        assertEquals(1.3276, byMonth.getValue("2026-11"), 0.0)
    }

    @Test fun badDataIsRefused() {
        refused("date,close\n2020-01,1.3")
        refused("month,average\n2020-01,1.3\n2020-03,1.3")
        refused("month,average\n2020-01,1.3\n2020-01,1.3")
        refused("month,average\n2020-01,-1")
        refused("month,average\n2020-01,NaN")
        refused("month,average\n2020-01")
    }

    @Test fun walkForwardCannotSeeTheFuture() {
        val cut = 400
        val changed = prices.copyOf().also { for (i in cut until it.size) it[i] = it[i] * 3.0 + i }
        val a = MonthlyResearch.walkForward(prices).first
        val b = MonthlyResearch.walkForward(changed).first
        // The position for the change i -> i+1 uses months up to i-1, so positions through index cut are unaffected.
        assertArrayEquals(a.copyOfRange(0, cut + 1), b.copyOfRange(0, cut + 1))
    }

    @Test fun signalGapRemovesTheAveragingArtefact() {
        val rng = Random(7)
        val rule = MonthlyRule(MonthlyRuleKind.MOMENTUM, 1)
        var noGap = 0.0
        var gap = 0.0
        repeat(100) {
            var x = 0.0
            val monthly = DoubleArray(600) { (0 until 21).sumOf { x += rng.nextGaussian() * 0.0055; exp(x) } / 21.0 }
            noGap += MonthlyResearch.stats(MonthlyResearch.netReturns(monthly, rule, 0)).sharpe / 100
            gap += MonthlyResearch.stats(MonthlyResearch.netReturns(monthly, rule)).sharpe / 100
        }
        assertTrue("artefact $noGap", noGap > 0.4)
        assertTrue("with gap $gap", gap < 0.1)
    }

    @Test fun costsAreChargedOnEveryPositionChange() {
        val rising = DoubleArray(10) { 1.0 + it * 0.01 }
        val net = MonthlyResearch.netReturns(rising, MonthlyRule(MonthlyRuleKind.MOMENTUM, 1))
        assertEquals(0.0, net[1], 0.0)
        val first = kotlin.math.ln(rising[3] / rising[2]) - MonthlyResearch.COST_PCT_PER_UNIT / 100.0
        assertEquals(first, net[2], 1e-12)
        assertEquals(kotlin.math.ln(rising[4] / rising[3]), net[3], 1e-12)
    }

    @Test fun forwardTestIsPendingUntilNewMonthsArriveAndKeepsTheFrozenRule() {
        val study = MonthlyResearch.study(points.filter { it.month <= MonthlyResearch.FROZEN_AT })
        assertEquals(0, study.forward.months)
        assertTrue(MonthlyResearch.lines(study).any { "PENDING, 0 of 12" in it })
        var month = MonthlyResearch.FROZEN_AT
        val extra = (1..14).map { month = month.plusMonths(1); MonthlyPoint(month, 1.33 + it * 0.02) }
        val later = MonthlyResearch.study(points.filter { it.month <= MonthlyResearch.FROZEN_AT } + extra)
        assertEquals(14, later.forward.months)
        assertEquals(study.frozenRule, later.frozenRule)
        assertEquals(study.walkForward, later.walkForward)
    }

    @Test fun contextIsOnlyOfferedForGbpUsd() {
        assertNotNull(MonthlyResearch.contextLine("GBPUSDT"))
        assertNotNull(MonthlyResearch.contextLine("GBPUSD.s"))
        assertNull(MonthlyResearch.contextLine("EURUSD"))
    }
}
