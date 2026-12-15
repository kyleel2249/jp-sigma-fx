package com.scalper.bot.trading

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
        assertNotNull(check(approval.copy(session = TradingSession.ASIA), session = TradingSession.ASIA))
    }

    @Test fun departmentOrdersNeedOptInKeysAndALiveServer() {
        assertTrue(useDepartmentDeviceRoute(true, "bitget", true, true, "live", liveUserAuthorized = true))
        assertFalse(useDepartmentDeviceRoute(false, "bitget", true, true, "live"))
        assertFalse(useDepartmentDeviceRoute(true, "bitget", false, true, "live"))
        assertFalse(useDepartmentDeviceRoute(true, "bitget", true, false, "live"))
        assertFalse(useDepartmentDeviceRoute(true, "bitget", true, true, "paper"))
    }

    @Test fun egressRefusalIsMarkedSoTheDeviceRouteCanTakeOver() {
        val attempt = classifyBackendResponse(503, """{"ok":false,"error":"bitget_egress_blocked"}""")
        assertTrue((attempt as BackendAttempt.Done).egressBlocked)
        val other = classifyBackendResponse(403, """{"ok":false,"error":"live_execution_not_enabled"}""")
        assertFalse((other as BackendAttempt.Done).egressBlocked)
    }

    @Test fun accountExposureIsCheckedBeforeAnAutomatedDeviceOrder() {
        val config = RiskConfig()
        val held = listOf(ExchangePosition("XAUTUSDT", "LONG", 1.0, 100.0, 99.0, null, 100.0))
        assertNull(DeviceExposure.refusal(emptyList(), "SOLUSDT", 50.0, config, false))
        assertNotNull(DeviceExposure.refusal(null, "SOLUSDT", 50.0, config, false))
        assertNotNull(DeviceExposure.refusal(held, "XAUTUSDT", 50.0, config, true))
        assertNull(DeviceExposure.refusal(held, "XAUTUSDT", 50.0, config, false))
        assertNotNull(DeviceExposure.refusal(held, "SOLUSDT", 3000.0, config, false))
        assertNotNull(DeviceExposure.refusal(held, "XAUTUSDT", 950.0, config, false))
        assertNotNull(DeviceExposure.refusal(held, "SOLUSDT", 50.0, config.copy(maxOpenPositions = 1), false))
    }
}
