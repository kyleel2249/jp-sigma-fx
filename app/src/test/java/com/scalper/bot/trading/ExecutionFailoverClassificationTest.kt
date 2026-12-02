package com.scalper.bot.trading

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Regression tests for live backend-first routing: never duplicate an order with an uncertain outcome. */
class ExecutionFailoverClassificationTest {
    @Test fun infrastructure5xxWithoutJsonIsSafeToFailOver() {
        val result = classifyBackendResponse(503, "<html>upstream unavailable</html>")
        assertTrue(result is BackendAttempt.NotSent)
    }

    @Test fun gatewayTimeoutIsAmbiguousAndMustNotFailOver() {
        val result = classifyBackendResponse(504, "upstream timeout")
        assertTrue(result is BackendAttempt.Ambiguous)
    }

    @Test fun backendExchangeUnreachableIsAmbiguous() {
        val result = classifyBackendResponse(502, """{"ok":false,"error":"exchange_unreachable"}""")
        assertTrue(result is BackendAttempt.Ambiguous)
    }

    @Test fun backendRiskDecisionIsAuthoritativeAndMustNotFailOver() {
        val result = classifyBackendResponse(403, """{"ok":false,"error":"risk_limit","message":"risk blocked"}""")
        assertTrue(result is BackendAttempt.Done)
        assertEquals(false, (result as BackendAttempt.Done).result.accepted)
    }

    @Test fun backendAcceptedLiveOrderIsAuthoritative() {
        val result = classifyBackendResponse(200, """{"ok":true,"accepted":true,"exchangeOrderId":"123","message":"accepted"}""")
        assertTrue(result is BackendAttempt.Done)
    }
}
