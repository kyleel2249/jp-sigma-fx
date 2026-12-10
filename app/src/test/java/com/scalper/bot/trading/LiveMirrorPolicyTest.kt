package com.scalper.bot.trading

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveMirrorPolicyTest {
    @Test fun anAgentDemoOrderIsCopiedToLive() {
        assertTrue(LiveMirrorPolicy.applies(true, "demo", "demo", "day_vector"))
    }

    @Test fun manualLiveSwitchedOffOrChangedAccountIsNotCopied() {
        assertFalse(LiveMirrorPolicy.applies(true, "demo", "demo", null))
        assertFalse(LiveMirrorPolicy.applies(true, "live", "live", "day_vector"))
        assertFalse(LiveMirrorPolicy.applies(false, "demo", "demo", "day_vector"))
        assertFalse(LiveMirrorPolicy.applies(true, "demo", "live", "day_vector"))
    }

    @Test fun liveNeverUsesMoreThanTheConfiguredCapital() {
        assertEquals(5.0, LiveMirrorPolicy.capital(10.0, 5.0), 1e-9)
        assertEquals(3.0, LiveMirrorPolicy.capital(3.0, 5.0), 1e-9)
    }

    @Test fun everyCopyCarriesAStrategyId() {
        assertEquals("AGENT:atlas", LiveMirrorPolicy.strategyId(null, "atlas"))
        assertEquals("FXBR:EURUSD", LiveMirrorPolicy.strategyId("FXBR:EURUSD", "fx-eurusd"))
    }

    @Test fun retestAgentsMayOrderLive() {
        assertTrue(RetestPolicy.LIVE_ORDERS)
    }
}
