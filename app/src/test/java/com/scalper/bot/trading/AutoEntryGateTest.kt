package com.scalper.bot.trading

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class AutoEntryGateTest {
    private fun at(iso: String) = Instant.parse(iso).toEpochMilli()

    @Test fun botsEnterOnlyForexInsideLondonOrNewYork() {
        assertNull(ForexAutoTradePolicy.entryRefusal("EURUSDUSDT", at("2026-12-10T10:00:00Z")))
        assertNotNull(ForexAutoTradePolicy.entryRefusal("XAUTUSDT", at("2026-12-10T10:00:00Z")))
        for (t in listOf("2026-12-10T03:00:00Z", "2026-12-10T23:00:00Z", "2026-12-12T10:00:00Z")) {
            assertNotNull(t, ForexAutoTradePolicy.entryRefusal("EURUSDUSDT", at(t)))
        }
    }

    @Test fun nextWindowSkipsTheWeekend() {
        assertEquals(at("2026-12-14T08:00:00Z"), ForexAutoTradePolicy.nextWindow(at("2026-12-12T10:00:00Z")))
        assertEquals(at("2026-12-10T10:00:00Z"), ForexAutoTradePolicy.nextWindow(at("2026-12-10T10:00:00Z")))
    }

    @Test fun currencyExposureCountsSharedLegs() {
        val open = listOf("EURUSDUSDT" to "LONG", "GBPUSD.s" to "LONG")
        assertEquals(-2, CurrencyExposure.net(open)["USD"])
        assertTrue(CurrencyExposure.refusal(open, "AUDUSD", "LONG", 2)!!.contains("USD"))
        assertNull(CurrencyExposure.refusal(open, "AUDUSD", "SHORT", 2))
        assertNull(CurrencyExposure.refusal(open, "AUDUSD", "LONG", 0))
    }
}
