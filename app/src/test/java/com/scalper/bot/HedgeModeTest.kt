package com.scalper.bot

import com.scalper.bot.data.HttpResult
import com.scalper.bot.data.VenueCredentials
import com.scalper.bot.trading.BitgetGateway
import com.scalper.bot.trading.DirectHttp
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** The scalper and the day trader must be able to hold opposite sides, so a one-way account is switched when it can be. */
class HedgeModeTest {
    private class Account(val switchable: Boolean) : DirectHttp {
        val calls = ArrayList<Pair<String, String?>>()
        override suspend fun send(method: String, url: String, headers: Map<String, String>, body: String?): HttpResult {
            val path = url.removePrefix("https://api.bitget.com")
            calls += path to body
            fun ok(data: String) = HttpResult(200, "{\"code\":\"00000\",\"data\":$data}")
            return when {
                path.startsWith("/api/v2/mix/") -> HttpResult(400, "{\"code\":\"40085\"}")
                path.startsWith("/api/v3/account/settings") -> ok("{\"holdMode\":\"one_way_mode\"}")
                path == "/api/v3/account/set-hold-mode" && !switchable -> HttpResult(400, "{\"code\":\"25010\"}")
                path.startsWith("/api/v3/position/current-position") ->
                    ok("{\"list\":[{\"symbol\":\"GBPUSDUSDT\",\"posSide\":\"long\",\"total\":\"1\"}]}")
                else -> ok("{}")
            }
        }
    }

    @Before fun forget() = BitgetGateway.reset()
    @After fun forgetAfter() = BitgetGateway.reset()

    private fun sell(account: Account) = runBlocking {
        BitgetGateway(account, VenueCredentials("key", "secret", "pass")) { 1_800_000_000_000L }.send(
            "POST", "/api/v2/mix/order/place-order",
            "{\"symbol\":\"GBPUSDUSDT\",\"side\":\"sell\",\"tradeSide\":\"open\",\"size\":\"1\",\"orderType\":\"market\",\"clientOid\":\"entry-1234\"}"
        )
    }

    @Test fun aSwitchableAccountOpensTheShortInHedgeMode() {
        val account = Account(switchable = true)
        sell(account)
        assertTrue(account.calls.any { it.first == "/api/v3/account/set-hold-mode" })
        val order = JSONObject(account.calls.single { it.first == "/api/v3/trade/place-order" }.second!!)
        assertEquals("short", order.getString("posSide"))
    }

    @Test fun aRefusedSwitchNeverNetsAgainstTheOppositePosition() {
        val account = Account(switchable = false)
        assertEquals("one_way_opposite_position", JSONObject(sell(account).body).getString("code"))
        assertTrue(account.calls.none { it.first == "/api/v3/trade/place-order" })
    }
}
