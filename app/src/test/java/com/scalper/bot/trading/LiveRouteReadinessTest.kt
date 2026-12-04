package com.scalper.bot.trading

import com.scalper.bot.data.Instrument
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveRouteReadinessTest {
    private val btc = Instrument("BTCUSDT", "bitget", "BTC", "USDT", 0.1, 0.001, 0.001, 100.0, 5.0, 125.0, 0.001)

    @Test fun healthSurfacesTheFirstLiveBlocker() {
        val outcome = classifyProbe(200, """{"ok":true,"tradingMode":"live","liveExecutionReady":false,"blockers":["Deploy the relay."]}""")
        assertTrue(outcome.ok)
        assertEquals("Deploy the relay.", outcome.liveBlocker)
    }

    @Test fun readyAndPaperBackendsHaveNoBlocker() {
        assertNull(classifyProbe(200, """{"ok":true,"tradingMode":"live","liveExecutionReady":true,"blockers":[]}""").liveBlocker)
        assertNull(classifyProbe(200, """{"ok":true,"tradingMode":"paper","liveExecutionReady":false}""").liveBlocker)
    }

    @Test fun egressBlockIsARefusalThatIsNeitherAmbiguousNorRetriedDirect() {
        val attempt = classifyBackendResponse(503, """{"ok":false,"error":"bitget_egress_blocked"}""")
        assertTrue(attempt is BackendAttempt.Done)
        assertTrue((attempt as BackendAttempt.Done).result.message.contains("relay"))
    }

    @Test fun directOrderWithoutAUsableStopIsNeverSized() {
        val result = OrderMath.size(btc, "LONG", 100.0, 10, 1.0, 0.0, 60_000.0)
        assertNull(result.order)
        assertTrue(result.error!!.contains("Stop-loss"))
    }

    @Test fun directOrderWithBothExitsIsSized() {
        assertNotNull(OrderMath.size(btc, "SHORT", 100.0, 10, 1.0, 0.5, 60_000.0).order)
    }
}
