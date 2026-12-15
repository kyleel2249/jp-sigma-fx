package com.scalper.bot

import com.scalper.bot.trading.BackendAttempt
import com.scalper.bot.trading.ExchangePositions
import com.scalper.bot.trading.classifyBackendResponse
import com.scalper.bot.trading.callerEvidenceRefusal
import com.scalper.bot.trading.shouldReconcileBeforeLiveEntry
import com.scalper.bot.trading.shouldUseDirectDeviceRoute
import com.scalper.bot.trading.useDeviceRoute
import com.scalper.bot.trading.useDepartmentDeviceRoute
import org.json.JSONObject
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ExecutionRouterTest {
    @Test fun liveEntryRefreshesAgingPositionReconciliationButNotAnEmptyAccount() {
        assertFalse(shouldReconcileBeforeLiveEntry(0, null, 100_000L))
        assertTrue(shouldReconcileBeforeLiveEntry(1, null, 100_000L))
        assertTrue(shouldReconcileBeforeLiveEntry(1, 40_000L, 100_000L))
        assertFalse(shouldReconcileBeforeLiveEntry(1, 60_000L, 100_000L))
        assertTrue(shouldReconcileBeforeLiveEntry(1, 110_000L, 100_000L))
    }

    @Test fun automatedOrdersRequireServerPreflightBeforeDeviceFallback() {
        assertFalse(shouldUseDirectDeviceRoute("bot_vega", departmentOrder = false, deviceReady = true))
        assertTrue(shouldUseDirectDeviceRoute(null, departmentOrder = false, deviceReady = true))
        assertTrue(shouldUseDirectDeviceRoute("day_atlas", departmentOrder = true, deviceReady = true))
        assertFalse(shouldUseDirectDeviceRoute("bot_vega", departmentOrder = false, deviceReady = false))
        assertFalse(shouldUseDirectDeviceRoute("day_atlas", departmentOrder = true, deviceReady = false))
    }

    @Test fun directDeviceExecutionRequiresTheSameExplicitUidAuthorizationAsServerLive() {
        assertFalse(useDeviceRoute(true, "bitget", true, true, false))
        assertTrue(useDeviceRoute(true, "bitget", true, true, true))
        assertFalse(useDeviceRoute(true, "bitget", true, false, true))
        assertFalse(useDepartmentDeviceRoute(true, "bitget", true, true, "live", false))
        assertTrue(useDepartmentDeviceRoute(true, "bitget", true, true, "live", true))
        assertFalse(useDepartmentDeviceRoute(true, "bitget", true, false, "live", true))
    }

    @Test fun acceptedBackendAnswerIsFinal() {
        val a = classifyBackendResponse(200, "{\"ok\":true,\"mode\":\"live\",\"exchangeOrderId\":\"1\",\"message\":\"ok\"}")
        assertTrue(a is BackendAttempt.Done)
        assertTrue((a as BackendAttempt.Done).result.accepted)
    }

    @Test fun backendRefusalNeverTriggersFallback() {
        val a = classifyBackendResponse(422, "{\"ok\":false,\"error\":\"risk\",\"message\":\"weekend guard\"}")
        assertTrue(a is BackendAttempt.Done)
        assertFalse((a as BackendAttempt.Done).result.accepted)
        assertFalse(a.serverFailure)
    }

    @Test fun exchangeUnreachableAnswerIsAmbiguousNotRetryable() {
        val a = classifyBackendResponse(502, "{\"ok\":false,\"error\":\"exchange_unreachable\",\"message\":\"exchange_unreachable\"}")
        assertTrue(a is BackendAttempt.Ambiguous)
    }

    @Test fun genericGateway5xxErrorsAreAmbiguousAndNeverTriggerBlindRetry() {
        assertTrue(classifyBackendResponse(500, "<html>Internal server error</html>") is BackendAttempt.Ambiguous)
        assertTrue(classifyBackendResponse(502, "<html>Bad gateway</html>") is BackendAttempt.Ambiguous)
        assertTrue(classifyBackendResponse(503, "") is BackendAttempt.Ambiguous)
    }

    @Test fun gatewayTimeoutsAreAmbiguous() {
        assertTrue(classifyBackendResponse(504, "") is BackendAttempt.Ambiguous)
        assertTrue(classifyBackendResponse(524, "<html>timeout</html>") is BackendAttempt.Ambiguous)
    }

    @Test fun rejectedSignInIsNotAnOutage() {
        assertTrue(classifyBackendResponse(401, "") is BackendAttempt.Done)
    }

    @Test fun bitgetPositionsParseAndRejectErrors() {
        val body = "{\"code\":\"00000\",\"data\":[{\"symbol\":\"BTCUSDT\",\"holdSide\":\"long\",\"total\":\"0.002\",\"openPriceAvg\":\"50000\",\"markPrice\":\"50010\",\"stopLoss\":\"49900\",\"takeProfit\":\"50225\"}]}"
        assertEquals(1, ExchangePositions.fromBitget(body)!!.size)
        assertNull(ExchangePositions.fromBitget("{\"code\":\"40009\"}"))
        assertNull(ExchangePositions.fromBitget("not json"))
    }

    @Test fun takeProfitAloneIsNotProtection() {
        val body = "{\"ok\":true,\"positions\":[{\"symbol\":\"BTCUSDT\",\"side\":\"LONG\",\"size\":0.002,\"entryPrice\":50000,\"stopLoss\":null,\"takeProfit\":50225,\"notionalUsd\":100}]}"
        val list = ExchangePositions.fromBackend(body)!!
        assertEquals(1, list.size)
        assertNull(list[0].stopLoss)
        assertFalse("a position without an exchange stop is unprotected", list[0].isProtected)
    }
    @Test fun callerEvidenceRejectsOpposingTimeframesAndStaleEvidence() {
        val now = 1_000_000L
        val aligned = JSONObject().put("observedAtMs", now).put("h4Bias", "LONG").put("h1Bias", "LONG")
            .put("m5Bias", "LONG").put("trendAnalysis", JSONObject().put("direction", "LONG")
                .put("timeframes", JSONArray().put(JSONObject().put("timeframe", "H4").put("direction", "LONG"))
                    .put(JSONObject().put("timeframe", "H1").put("direction", "LONG"))))
        assertNull(callerEvidenceRefusal(aligned, "LONG", now))
        val opposed = JSONObject(aligned.toString()).put("h1Bias", "SHORT")
        assertTrue(callerEvidenceRefusal(opposed, "LONG", now)?.contains("h1Bias") == true)
        val stale = JSONObject(aligned.toString()).put("observedAtMs", now - 60_001L)
        assertNotNull(callerEvidenceRefusal(stale, "LONG", now))
    }

    @Test fun forexMtfAllowsCountertrendM5PullbackOnlyWithMatchingRetestAndMeasuredBook() {
        val now = 1_000_000L
        val valid = JSONObject().put("setupType", "forex_mtf_break_retest").put("observedAtMs", now)
            .put("h4Bias", "SHORT").put("h1Bias", "SHORT").put("m5Bias", "LONG")
            .put("h1CloseBreakout", true).put("m5Retest", true).put("m5Rejection", true)
            .put("m5RejectionDirection", "SHORT").put("marketDataFresh", true)
            .put("spreadBps", 3.0).put("expectedSlippageBps", 2.0)
            .put("intelligenceDirection", "SHORT").put("intelligenceScore", 65)
            .put("intelligenceApproved", true)
            .put("trendAnalysis", JSONObject().put("direction", "SHORT")
                .put("timeframes", JSONArray().put(JSONObject().put("timeframe", "H4").put("direction", "SHORT"))
                    .put(JSONObject().put("timeframe", "H1").put("direction", "SHORT"))
                    .put(JSONObject().put("timeframe", "M5").put("direction", "LONG"))))
        assertNull(callerEvidenceRefusal(valid, "SHORT", now))
        assertNotNull(callerEvidenceRefusal(JSONObject(valid.toString()).put("m5RejectionDirection", "LONG"), "SHORT", now))
        assertNotNull(callerEvidenceRefusal(JSONObject(valid.toString()).put("h1Bias", "LONG"), "SHORT", now))
        assertNotNull(callerEvidenceRefusal(JSONObject(valid.toString()).put("marketDataFresh", false), "SHORT", now))
        assertNotNull(callerEvidenceRefusal(JSONObject(valid.toString()).put("expectedSlippageBps", 9.0), "SHORT", now))
    }

    @Test fun callerEvidenceNeverExecutesZeroScoreOrExplicitlyRejectedIntelligence() {
        val now = 1_000_000L
        val base = JSONObject().put("observedAtMs", now)
        assertNotNull(callerEvidenceRefusal(JSONObject(base.toString()).put("intelligenceScore", 0), "SHORT", now))
        assertNotNull(callerEvidenceRefusal(JSONObject(base.toString()).put("intelligenceApproved", false), "SHORT", now))
    }
}
