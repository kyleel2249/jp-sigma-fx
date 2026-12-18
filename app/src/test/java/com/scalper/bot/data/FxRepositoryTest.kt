package com.scalper.bot.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class FxRepositoryTest {
    private val now = 1_790_000_000_000L
    private val h1 = 3_600_000L

    private fun body(n: Int, end: Long = now, ok: Boolean = true): String {
        val last = end / h1 * h1 - h1
        val rows = (0 until n).joinToString(",") { i ->
            val t = last - (n - 1 - i) * h1
            """{"t":$t,"o":0.65,"h":0.651,"l":0.649,"c":0.65,"v":0}"""
        }
        return """{"ok":$ok,"pair":"AUDUSD","interval":"1h","provider":"twelve_data","candles":[$rows]}"""
    }

    @Test fun anySelectedPairIsSupportedHoweverItIsWritten() {
        for (written in listOf("EURCHF", "EURCHF.s", "EUR/CHF", "eurchf", "AUDCAD.s", "NZDJPY.pro", "GBPUSDUSDT")) assertTrue(written, FxRepository.supports(written))
        assertEquals("EURCHF", FxRepository.canonical("EURCHF.s"))
        assertEquals("AUDCAD", FxRepository.canonical("AUD/CAD"))
        assertEquals("GBPUSD", FxRepository.canonical("GBPUSDUSDT"))
        for (notPair in listOf("BTCUSDT", "XAUUSD", "EUREUR", "")) assertTrue(notPair, !FxRepository.supports(notPair))
    }

    @Test fun aValidatedFeedIsReturnedWithItsProvider() {
        val feed = FxRepository.evaluate("AUDUSD", "1h", 200, body(250), now)
        assertTrue(feed is FxFeed.Ok)
        assertEquals("twelve_data", (feed as FxFeed.Ok).provider)
        assertEquals(250, feed.klines.size)
    }

    @Test fun missingStaleAndShortFeedsAreUnavailableWithAReason() {
        fun reason(f: FxFeed) = (f as FxFeed.Unavailable).reason
        assertEquals("providers_unavailable", reason(FxRepository.evaluate("AUDUSD", "1h", 503, """{"ok":false,"status":"data_unavailable"}""", now)))
        assertEquals("http_500", reason(FxRepository.evaluate("AUDUSD", "1h", 500, "oops", now)))
        assertEquals("invalid_payload", reason(FxRepository.evaluate("AUDUSD", "1h", 200, "not json", now)))
        assertEquals("rejected:insufficient_history", reason(FxRepository.evaluate("AUDUSD", "1h", 200, body(50), now)))
        // The strategy needs 232 hourly bars so the 200-period EMA is warm; 201 no longer passes.
        assertEquals("rejected:insufficient_history", reason(FxRepository.evaluate("AUDUSD", "1h", 200, body(RetestDataRequirements.MIN_BARS_1H - 1), now)))
        assertTrue(FxRepository.evaluate("AUDUSD", "1h", 200, body(RetestDataRequirements.MIN_BARS_1H), now) is FxFeed.Ok)
        assertEquals("rejected:stale_feed", reason(FxRepository.evaluate("AUDUSD", "1h", 200, body(250, now - 30 * h1), now)))
        assertEquals("rejected:no_candles", reason(FxRepository.evaluate("AUDUSD", "1h", 200, body(250, ok = false), now)))
        assertEquals("unsupported_interval", reason(FxRepository.evaluate("AUDUSD", "5m", 200, body(250), now)))
    }
}
