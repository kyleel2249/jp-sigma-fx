package com.scalper.bot.data

import org.json.JSONObject

data class Kline(val t: Long, val o: Double, val h: Double, val l: Double, val c: Double, val v: Double)
data class Ticker(val symbol: String, val last: Double, val change24hPct: Double?, val fundingRate: Double?)

/** Pure parsers for the backend's normalised JSON so they can be unit tested on the JVM. */
object MarketParsers {
    fun parseKlines(body: String): List<Kline> {
        val root = JSONObject(body)
        if (!root.optBoolean("ok", false)) return emptyList()
        val arr = root.optJSONArray("candles") ?: return emptyList()
        val out = ArrayList<Kline>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.getJSONObject(i)
            out += Kline(o.getLong("t"), o.getDouble("o"), o.getDouble("h"), o.getDouble("l"), o.getDouble("c"), o.optDouble("v", 0.0))
        }
        return out
    }

    fun parseTickers(body: String): List<Ticker> {
        val root = JSONObject(body)
        if (!root.optBoolean("ok", false)) return emptyList()
        val arr = root.optJSONArray("tickers") ?: return emptyList()
        val out = ArrayList<Ticker>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.getJSONObject(i)
            out += Ticker(
                symbol = o.getString("symbol"),
                last = o.getDouble("last"),
                change24hPct = if (o.isNull("change24hPct")) null else o.optDouble("change24hPct"),
                fundingRate = if (o.isNull("fundingRate")) null else o.optDouble("fundingRate")
            )
        }
        return out
    }

    fun parseOrderResult(body: String): OrderResult {
        val o = JSONObject(body)
        return OrderResult(
            accepted = o.optBoolean("ok", false),
            mode = o.optString("mode", "unknown"),
            message = o.optString("message", o.optString("error", "")),
            exchangeOrderId = if (o.isNull("exchangeOrderId")) null else o.optString("exchangeOrderId")
        )
    }
}

data class OrderResult(val accepted: Boolean, val mode: String, val message: String, val exchangeOrderId: String?)
