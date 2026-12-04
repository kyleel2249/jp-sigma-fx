package com.scalper.bot

import com.scalper.bot.data.HttpResult
import com.scalper.bot.data.Instrument
import com.scalper.bot.data.VenueCredentials
import com.scalper.bot.trading.DirectExchange
import com.scalper.bot.trading.DirectHttp
import com.scalper.bot.trading.DirectOrder
import com.scalper.bot.trading.DirectStatus
import com.scalper.bot.trading.OrderLookup
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException

class DirectExchangeTest {
    private class FakeHttp(vararg replies: Any) : DirectHttp {
        private val queue = replies.toMutableList()
        val calls = ArrayList<Triple<String, String, String?>>()
        override suspend fun send(method: String, url: String, headers: Map<String, String>, body: String?): HttpResult {
            calls += Triple(method, url, body)
            val next = queue.removeAt(0)
            if (next is Exception) throw next
            return next as HttpResult
        }
    }

    private val creds = VenueCredentials("key", "secret", "pass")
    private val bybitInst = Instrument("BTCUSDT", "bybit", "BTC", "USDT", 0.1, 0.001, 0.001, 100.0, 5.0, 100.0, 1.0)
    private val bitgetInst = Instrument("BTCUSDT", "bitget", "BTC", "USDT", 0.1, 0.001, 0.001, 100.0, 5.0, 100.0, 1.0)
    private val order = DirectOrder("test-order-0001", "BTCUSDT", "LONG", 10.0, 10, 0.45, 0.2)
    private fun ok(body: String) = HttpResult(200, body)

    @Test fun bybitHappyPathSetsLeverageThenOrdersWithExchangeSideExits() = runBlocking {
        val http = FakeHttp(ok("{\"retCode\":0}"), ok("{\"retCode\":0,\"result\":{\"orderId\":\"123\"}}"))
        val out = DirectExchange(http).placeBybit(creds, order, bybitInst, 50000.0)
        assertEquals(DirectStatus.ACCEPTED, out.status)
        assertEquals("123", out.exchangeOrderId)
        assertEquals(2, http.calls.size)
        assertTrue(http.calls[0].second.endsWith("/v5/position/set-leverage"))
        assertTrue(http.calls[1].second.endsWith("/v5/order/create"))
        val body = JSONObject(http.calls[1].third!!)
        assertEquals("0.002", body.getString("qty"))
        assertEquals("50225.0", body.getString("takeProfit"))
        assertTrue("structural stop attached to the entry", body.getString("stopLoss").toDouble() < 50000.0)
        assertEquals("Buy", body.getString("side"))
        assertEquals("test-order-0001", body.getString("orderLinkId"))
    }

    @Test fun bybitLeverageAlreadySetIsNotAnError() = runBlocking {
        val http = FakeHttp(ok("{\"retCode\":110043}"), ok("{\"retCode\":0,\"result\":{\"orderId\":\"9\"}}"))
        assertEquals(DirectStatus.ACCEPTED, DirectExchange(http).placeBybit(creds, order, bybitInst, 50000.0).status)
    }

    @Test fun connectFailureBeforeAnythingIsSentIsNotSent() = runBlocking {
        val http = FakeHttp(ConnectException("Failed to connect to api.bybit.com"))
        val out = DirectExchange(http).placeBybit(creds, order, bybitInst, 50000.0)
        assertEquals(DirectStatus.NOT_SENT, out.status)
        assertEquals(1, http.calls.size)
    }

    @Test fun timeoutAfterTheOrderWasSentIsAmbiguousAndNeverRetried() = runBlocking {
        val http = FakeHttp(ok("{\"retCode\":0}"), SocketTimeoutException("timeout"))
        val out = DirectExchange(http).placeBybit(creds, order, bybitInst, 50000.0)
        assertEquals(DirectStatus.AMBIGUOUS, out.status)
        assertEquals(2, http.calls.size)
    }

    @Test fun exchangeRefusalIsRejected() = runBlocking {
        val http = FakeHttp(ok("{\"retCode\":0}"), ok("{\"retCode\":10001,\"retMsg\":\"params error\"}"))
        val out = DirectExchange(http).placeBybit(creds, order, bybitInst, 50000.0)
        assertEquals(DirectStatus.REJECTED, out.status)
        assertTrue(out.message.contains("10001"))
    }

    @Test fun tooSmallCapitalIsRejectedLocallyWithoutAnyRequest() = runBlocking {
        val http = FakeHttp()
        val out = DirectExchange(http).placeBybit(creds, order.copy(capitalUsd = 0.01), bybitInst, 50000.0)
        assertEquals(DirectStatus.REJECTED, out.status)
        assertTrue(http.calls.isEmpty())
    }

    @Test fun bitgetHappyPathUsesPresetExits() = runBlocking {
        val http = FakeHttp(ok("{\"code\":\"00000\",\"data\":{}}"), ok("{\"code\":\"00000\",\"data\":{\"orderId\":\"77\",\"clientOid\":\"test-order-0001\"}}"))
        val out = DirectExchange(http).placeBitget(creds, order, bitgetInst, 50000.0)
        assertEquals(DirectStatus.ACCEPTED, out.status)
        assertEquals("77", out.exchangeOrderId)
        val body = JSONObject(http.calls[1].third!!)
        assertEquals("buy", body.getString("side"))
        assertEquals("50225.0", body.getString("presetStopSurplusPrice"))
        assertTrue("structural stop attached to the entry", body.getString("presetStopLossPrice").toDouble() < 50000.0)
        assertEquals("test-order-0001", body.getString("clientOid"))
    }

    @Test fun bybitLookupFindsAndMissesByClientId() = runBlocking {
        val found = FakeHttp(ok("{\"retCode\":0,\"result\":{\"list\":[{\"orderStatus\":\"Filled\",\"orderId\":\"55\",\"avgPrice\":\"50000\"}]}}"))
        val r = DirectExchange(found).lookupOrder("bybit", creds, "BTCUSDT", "test-order-0001")
        assertTrue(r is OrderLookup.Found)
        assertEquals("55", (r as OrderLookup.Found).exchangeOrderId)
        val empty = "{\"retCode\":0,\"result\":{\"list\":[]}}"
        val miss = FakeHttp(ok(empty), ok(empty))
        assertTrue(DirectExchange(miss).lookupOrder("bybit", creds, "BTCUSDT", "test-order-0001") is OrderLookup.NotFound)
        val down = FakeHttp(UnknownHostException("x"))
        assertTrue(DirectExchange(down).lookupOrder("bybit", creds, "BTCUSDT", "test-order-0001") is OrderLookup.Unknown)
    }

    @Test fun onlyPreSendFailuresCountAsDefinitelyNotSent() {
        assertTrue(DirectExchange.definitelyNotSent(UnknownHostException("x")))
        assertTrue(DirectExchange.definitelyNotSent(ConnectException("x")))
        assertTrue(DirectExchange.definitelyNotSent(SocketTimeoutException("connect timed out")))
        assertFalse(DirectExchange.definitelyNotSent(SocketTimeoutException("timeout")))
        assertFalse(DirectExchange.definitelyNotSent(java.io.IOException("unexpected end of stream")))
    }
}
