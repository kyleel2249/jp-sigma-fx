package com.scalper.bot.trading

import com.scalper.bot.data.ForexMarketUniverse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** AUDCAD.s is an optional CFD pair: selectable for Scalp and Day like every other pair, and never forced into a selection. */
class ForexRequiredPairTest {
    @Test fun audcadSIsAValidSelectablePair() {
        assertTrue(ForexMarketUniverse.isBitgetForexCfd("AUDCAD.s"))
        assertTrue(ForexMarketUniverse.CFD_SYMBOL.matches("AUDCAD.s"))
    }

    @Test fun noPairIsForcedIntoASelection() {
        assertEquals(emptyList<String>(), ForexPairStore.REQUIRED)
        assertEquals(emptyList<String>(), ForexPairStore.withRequired(emptyList()))
        assertEquals(listOf("EURUSD.s"), ForexPairStore.withRequired(listOf("EURUSD.s")))
        assertFalse("AUDCAD.s" in ForexPairStore.withRequired(listOf("EURUSD.s")))
    }

    @Test fun selectedPairIsKeptAndOrderPreserved() {
        assertEquals(listOf("AUDCAD.s", "EURUSD.s"), ForexPairStore.withRequired(listOf("AUDCAD.s", "EURUSD.s")))
        assertEquals(listOf("AUDCAD.s"), ForexPairStore.withRequired(listOf("AUDCAD.s", "AUDCAD.s")))
    }

    @Test fun suffixCaseIsPreserved() {
        assertEquals("AUDCAD.s", ForexMarketUniverse.normaliseBitgetForexCfdSymbol("audcad.S"))
        assertEquals("AUDCAD", ForexMarketUniverse.canonicalForexPair("AUDCAD.s"))
    }
}
