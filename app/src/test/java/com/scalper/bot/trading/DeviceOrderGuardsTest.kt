package com.scalper.bot.trading

import com.scalper.bot.data.Instrument
import com.scalper.bot.agents.TradingSession
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DeviceOrderGuardsTest {
    private val id = "DEPT:SCALPING:scalping:breakout"
    private val approval = DeptApproval(id, "LONG", TradingSession.LONDON, 1_000_000L)
    private fun check(a: DeptApproval?, side: String = "LONG", session: TradingSession? = TradingSession.LONDON, now: Long = 1_001_000L) =
        DeptApprovals.refusal(a, id, side, session, now)

    @Test fun aFreshMatchingDepartmentSignalIsApproved() = assertNull(check(approval))

    @Test fun missingStaleOrMismatchedSignalsAreRefused() {
        assertNotNull(check(null))
        assertNotNull(check(approval, side = "SHORT"))
        assertNotNull(check(approval, now = 1_040_000L))
        assertNotNull(check(approval, session = TradingSession.NEW_YORK))
        assertNotNull(check(approval, session = null))
        assertNull(check(approval.copy(session = TradingSession.ASIA), session = TradingSession.ASIA))
    }

    @Test fun departmentOrdersNeedOptInKeysAndALiveServer() {
        assertTrue(useDepartmentDeviceRoute(true, "bitget", true, true, "live", liveUserAuthorized = true))
        assertFalse(useDepartmentDeviceRoute(false, "bitget", true, true, "live"))
        assertFalse(useDepartmentDeviceRoute(true, "bitget", false, true, "live"))
        assertFalse(useDepartmentDeviceRoute(true, "bitget", true, false, "live"))
        assertFalse(useDepartmentDeviceRoute(true, "bitget", true, true, "forward"))
    }

    @Test fun egressRefusalIsMarkedSoTheDeviceRouteCanTakeOver() {
        val attempt = classifyBackendResponse(503, """{"ok":false,"error":"bitget_egress_blocked"}""")
        assertTrue((attempt as BackendAttempt.Done).egressBlocked)
        val other = classifyBackendResponse(403, """{"ok":false,"error":"live_execution_not_enabled"}""")
        assertFalse((other as BackendAttempt.Done).egressBlocked)
    }

    @Test fun smallRequestedSizeIsRaisedToBitgetMinimumNotionalAndLotStep() {
        val instrument = Instrument("GBPUSDUSDT", "bitget", "GBP", "USD", 0.00001, 0.01, 0.01, 1000.0, 5.0, 100.0, 1.0)
        val sized = OrderMath.size(instrument, "LONG", 0.01, 1, 0.5, 0.0, 1.2)
        assertNull(sized.error)
        assertNotNull(sized.order)
        assertTrue(sized.order!!.notionalUsd >= 5.0)
        assertTrue(sized.order!!.qtyValue >= 0.01)
    }

    @Test fun applicationExposureAndDuplicatePositionLimitsNeverBlockAnOrder() {
        val config = RiskConfig()
        val held = listOf(ExchangePosition("GBPUSDUSDT", "LONG", 1.0, 1.2, null, 1.3, 1000000.0))
        assertNull(DeviceExposure.refusal(null, "GBPUSDUSDT", 500000.0, config, true))
        assertNull(DeviceExposure.refusal(held, "GBPUSDUSDT", 500000.0, config, true))
        assertNull(DeviceExposure.refusal(held, "EURUSDUSDT", 500000.0, config, false))
    }
}
