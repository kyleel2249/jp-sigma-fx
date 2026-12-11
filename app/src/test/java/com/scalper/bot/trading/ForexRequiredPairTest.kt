package com.scalper.bot.trading

import com.scalper.bot.data.ForexMarketUniverse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** AUDCAD.s is traded in both Scalp and Day, Demo and Live, so it can never be missing from a selection. */
class ForexRequiredPairTest {
    @Test fun audcadSIsRequired() {
        assertEquals(listOf("AUDCAD.s"), ForexPairStore.REQUIRED)
        assertTrue(ForexMarketUniverse.isBitgetForexCfd("AUDCAD.s"))
        assertTrue(ForexMarketUniverse.CFD_SYMBOL.matches("AUDCAD.s"))
    }

    @Test fun missingPairIsAppendedAndOrderKept() {
        assertEquals(listOf("AUDCAD.s"), ForexPairStore.withRequired(emptyList()))
        assertEquals(listOf("EURUSD.s", "AUDCAD.s"), ForexPairStore.withRequired(listOf("EURUSD.s")))
        assertEquals(listOf("AUDCAD.s", "EURUSD.s"), ForexPairStore.withRequired(listOf("AUDCAD.s", "EURUSD.s")))
    }

    @Test fun suffixCaseIsPreserved() {
        assertEquals("AUDCAD.s", ForexMarketUniverse.normaliseBitgetForexCfdSymbol("audcad.S"))
        assertEquals("AUDCAD", ForexMarketUniverse.canonicalForexPair("AUDCAD.s"))
    }
}
