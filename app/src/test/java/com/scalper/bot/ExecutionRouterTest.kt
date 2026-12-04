package com.scalper.bot

import com.scalper.bot.trading.BackendAttempt
import com.scalper.bot.trading.ExchangePositions
import com.scalper.bot.trading.classifyBackendResponse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ExecutionRouterTest {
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

    @Test fun bybitPositionsParseProtection() {
        val body = "{\"retCode\":0,\"result\":{\"list\":[" +
            "{\"symbol\":\"BTCUSDT\",\"side\":\"Buy\",\"size\":\"0.002\",\"avgPrice\":\"50000\",\"markPrice\":\"50010\",\"stopLoss\":\"49900\",\"takeProfit\":\"50225\",\"positionValue\":\"100\"}," +
            "{\"symbol\":\"ETHUSDT\",\"side\":\"Sell\",\"size\":\"1\",\"avgPrice\":\"3000\",\"markPrice\":\"3001\",\"stopLoss\":\"\",\"takeProfit\":\"0\",\"positionValue\":\"3000\"}," +
            "{\"symbol\":\"XRPUSDT\",\"side\":\"\",\"size\":\"0\"}]}}"
        val list = ExchangePositions.fromBybit(body)
        assertNotNull(list)
        assertEquals(2, list!!.size)
        assertTrue(list[0].isProtected)
        assertEquals("LONG", list[0].side)
        assertFalse(list[1].isProtected)
        assertEquals("SHORT", list[1].side)
    }

    @Test fun bitgetPositionsParseAndRejectErrors() {
        val body = "{\"code\":\"00000\",\"data\":[{\"symbol\":\"BTCUSDT\",\"holdSide\":\"long\",\"total\":\"0.002\",\"openPriceAvg\":\"50000\",\"markPrice\":\"50010\",\"stopLoss\":\"49900\",\"takeProfit\":\"50225\"}]}"
        assertEquals(1, ExchangePositions.fromBitget(body)!!.size)
        assertNull(ExchangePositions.fromBitget("{\"code\":\"40009\"}"))
        assertNull(ExchangePositions.fromBybit("not json"))
    }

    @Test fun takeProfitOnlyPositionIsProtectedWithoutAnEntryStop() {
        val body = "{\"ok\":true,\"positions\":[{\"symbol\":\"BTCUSDT\",\"side\":\"LONG\",\"size\":0.002,\"entryPrice\":50000,\"stopLoss\":null,\"takeProfit\":50225,\"notionalUsd\":100}]}"
        val list = ExchangePositions.fromBackend(body)!!
        assertEquals(1, list.size)
        assertNull(list[0].stopLoss)
        assertTrue("TP-only is the expected state: no entry SL", list[0].isProtected)
    }
}
