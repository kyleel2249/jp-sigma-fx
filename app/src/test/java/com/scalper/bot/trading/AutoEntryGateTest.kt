package com.scalper.bot.trading

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class AutoEntryGateTest {
    private fun at(iso: String) = Instant.parse(iso).toEpochMilli()

    @Test fun botsEnterOnlyTheGbpUsdPerpetualInAnyOpenSession() {
        // London is open at 10:00Z; the one instrument is allowed, every other contract is refused at the same moment.
        assertNull(ForexAutoTradePolicy.entryRefusal("GBPUSDUSDT", at("2026-12-10T10:00:00Z")))
        assertNull(ForexAutoTradePolicy.entryRefusal("GBPUSDT", at("2026-12-10T10:00:00Z")))
        for (other in listOf("EURUSDUSDT", "USDJPYUSDT", "XAUTUSDT", "BTCUSDT")) {
            assertNotNull(other, ForexAutoTradePolicy.entryRefusal(other, at("2026-12-10T10:00:00Z")))
        }
        // Tokyo and Sydney hours are tradable sessions too.
        for (t in listOf("2026-12-10T03:00:00Z", "2026-12-10T23:00:00Z")) assertNull(t, ForexAutoTradePolicy.entryRefusal("GBPUSDUSDT", at(t)))
        // Only the daily rollover and the weekend (market closed) wait.
        for (t in listOf("2026-12-10T22:00:00Z", "2026-12-12T10:00:00Z")) {
            assertNotNull(t, ForexAutoTradePolicy.entryRefusal("GBPUSDUSDT", at(t)))
        }
    }

    @Test fun nextWindowSkipsTheWeekend() {
        // Saturday: the next window is the Sunday reopen, 17:15 New York (22:15Z) once the rollover pause ends.
        assertEquals(at("2026-12-13T22:15:00Z"), ForexAutoTradePolicy.nextWindow(at("2026-12-12T10:00:00Z")))
        assertEquals(at("2026-12-10T10:00:00Z"), ForexAutoTradePolicy.nextWindow(at("2026-12-10T10:00:00Z")))
    }

    @Test fun currencyExposureCountsSharedLegs() {
        val open = listOf("EURUSDUSDT" to "LONG", "GBPUSDUSDT" to "LONG")
        assertEquals(-2, CurrencyExposure.net(open)["USD"])
        // Currency concentration remains visible in analysis but no longer blocks order admission.
        assertNull(CurrencyExposure.refusal(open, "AUDUSD", "LONG", 2))
        assertNull(CurrencyExposure.refusal(open, "AUDUSD", "SHORT", 2))
        assertNull(CurrencyExposure.refusal(open, "AUDUSD", "LONG", 0))
    }
}
