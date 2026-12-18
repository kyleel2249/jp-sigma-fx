package com.scalper.bot.trading

import com.scalper.bot.data.Instrument
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveRouteReadinessTest {
    private val btc = Instrument("BTCUSDT", "bitget", "BTC", "USDT", 0.1, 0.001, 0.001, 100.0, 5.0, 125.0, 0.001)

    @Test fun healthSurfacesTheFirstLiveBlocker() {
        val outcome = classifyProbe(200, """{"ok":true,"tradingMode":"live","liveExecutionReady":false,"blockers":["Bitget refused the server location."]}""")
        assertTrue(outcome.ok)
        assertEquals("Bitget refused the server location.", outcome.liveBlocker)
    }

    @Test fun readyAndDisabledBackendsHaveNoBlocker() {
        assertNull(classifyProbe(200, """{"ok":true,"tradingMode":"live","liveExecutionReady":true,"blockers":[]}""").liveBlocker)
        assertNull(classifyProbe(200, """{"ok":true,"tradingMode":"disabled","liveExecutionReady":false}""").liveBlocker)
        // Open access: the per-caller authorization flag is ignored, so it never becomes a blocker.
        assertNull(classifyProbe(200, """{"ok":true,"tradingMode":"live","liveUserAuthorized":false}""").liveBlocker)
        assertNull(classifyProbe(200, """{"ok":true,"tradingMode":"live","liveUserAuthorized":true,"liveExecutionReady":true}""").liveBlocker)
    }

    @Test fun egressBlockIsARefusalThatIsNeitherAmbiguousNorRetriedDirect() {
        val attempt = classifyBackendResponse(503, """{"ok":false,"error":"bitget_egress_blocked"}""")
        assertTrue(attempt is BackendAttempt.Done)
        assertTrue((attempt as BackendAttempt.Done).result.message.contains("Device execution"))
    }

    @Test fun directOrderDoesNotRequireStopLossInTakeProfitOnlyMode() {
        val result = OrderMath.size(btc, "LONG", 100.0, 10, 1.0, 0.0, 60_000.0)
        assertNotNull(result.order)
        assertEquals(0.0, result.order!!.slValue, 0.0)
    }

    @Test fun directOrderIsSizedWithTakeProfitOnly() {
        val result = OrderMath.size(btc, "SHORT", 100.0, 10, 1.0, 0.5, 60_000.0)
        assertNotNull(result.order)
        assertEquals(0.0, result.order!!.slValue, 0.0)
    }

    @Test fun deviceAuthorizationMustBeRecentAndMatchTheCurrentUid() {
        assertTrue(isCallerAuthorizationCurrent(true, "uid-one", "uid-one", 100_000L, 120_000L))
        assertFalse(isCallerAuthorizationCurrent(true, "uid-one", "uid-two", 100_000L, 120_000L))
        assertFalse(isCallerAuthorizationCurrent(true, "uid-one", "uid-one", 80_000L, 120_001L))
        assertFalse(isCallerAuthorizationCurrent(true, "uid-one", "uid-one", 121_000L, 120_000L))
        assertFalse(isCallerAuthorizationCurrent(false, "uid-one", "uid-one", 100_000L, 120_000L))
        assertFalse(isCallerAuthorizationCurrent(true, null, "uid-one", 100_000L, 120_000L))
    }

    @Test fun deviceRouteNeedsOptInKeysAndABlockedServer() {
        assertTrue(useDeviceRoute(true, "bitget", true, true, liveUserAuthorized = true))
        assertFalse(useDeviceRoute(false, "bitget", true, true))
        assertFalse(useDeviceRoute(true, "bitget", false, true))
        assertFalse(useDeviceRoute(true, "bitget", true, false))
        assertFalse(useDeviceRoute(true, "bybit", true, true))
    }

    @Test fun healthReportsTheEgressBlock() {
        assertTrue(classifyProbe(200, """{"ok":true,"tradingMode":"live","liveExecutionReady":false,"bitgetEgressBlocked":true}""").egressBlocked)
        assertFalse(classifyProbe(200, """{"ok":true,"tradingMode":"live","liveExecutionReady":true}""").egressBlocked)
    }

}
