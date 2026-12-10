package com.scalper.bot.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Every Bitget forex CFD must be recognised by the app so it appears on the Trade page Forex card. */
class ForexCfdCatalogueTest {
    @Test fun crossesAndExoticsAreForexCfds() {
        for (s in listOf("EURJPY.s", "EURGBP.s", "AUDCAD.s", "GBPNZD", "CHFJPY.pro", "USDSGD.s", "EURNOK.s", "USDZAR", "USDGHS.s", "USDKZT", "EURCNH.s"))
            assertTrue(s, ForexMarketUniverse.isBitgetForexCfd(s))
    }

    @Test fun metalsIndicesCryptoAndSameCurrencyAreNot() {
        for (s in listOf("XAUUSD.s", "XAGUSD", "US500", "NAS100.s", "BTCUSD.s", "ETHUSD", "USOIL", "EUREUR"))
            assertFalse(s, ForexMarketUniverse.isBitgetForexCfd(s))
    }

    @Test fun anyShortAccountSuffixIsKeptLowerCase() {
        assertEquals("EURJPY.s", ForexMarketUniverse.normaliseBitgetForexCfdSymbol("eurjpy.S"))
        assertEquals("EURJPY.pro", ForexMarketUniverse.normaliseBitgetForexCfdSymbol("EURJPY.PRO"))
        assertEquals("EURJPY.ecn2", ForexMarketUniverse.normaliseBitgetForexCfdSymbol("EURJPY.ECN2"))
        assertEquals("EURJPY", ForexMarketUniverse.normaliseBitgetForexCfdSymbol(" eurjpy "))
        assertTrue(ForexMarketUniverse.CFD_SYMBOL.matches("EURJPY.ecn2"))
        assertFalse(ForexMarketUniverse.CFD_SYMBOL.matches("EURJPY.toolongsuffix"))
    }

    @Test fun instrumentLabelsCrosses() {
        val cross = ForexCfdInstrument("EURJPY.s", "EURJPY", 3, "24/5", 0.01, 50.0, 0.01, 0.001, 100.0, 100000.0)
        assertEquals("EUR/JPY", cross.displayName)
        assertTrue(cross.isCross)
        assertTrue(cross.tradable)
        val major = cross.copy(symbol = "EURUSD.s", category = "EURUSD", tradable = false, tradingState = "close_only")
        assertFalse(major.isCross)
        assertFalse(major.tradable)
    }
}
