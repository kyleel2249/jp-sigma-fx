package com.scalper.bot.data

import org.json.JSONObject

data class ForexCfdInstrument(
    val symbol:String,val category:String,val digits:Int,val tradeTime:String?,
    val minVolume:Double,val maxVolume:Double,val stepVolume:Double,val tickSize:Double,
    val leverage:Double,val contractSize:Double
)
data class ForexCfdQuote(val symbol:String,val bid:Double,val ask:Double,val mid:Double,val spread:Double,val spreadBps:Double,val quoteTime:Long)
data class ForexCfdSnapshot(val instruments:List<ForexCfdInstrument>,val quotes:Map<String,ForexCfdQuote>,val fetchedAt:Long)

object ForexCfdRepository {
    suspend fun snapshot():ForexCfdSnapshot {
        val catalog=ApiClient.get("/api/market/forex-instruments")
        require(catalog.code==200) { "Bitget Forex catalogue unavailable (${catalog.code})" }
        val root=JSONObject(catalog.body)
        require(root.optBoolean("ok")) { root.optString("error","Forex catalogue unavailable") }
        val rows=root.optJSONArray("instruments") ?: return ForexCfdSnapshot(emptyList(),emptyMap(),System.currentTimeMillis())
        val instruments=(0 until rows.length()).mapNotNull { i ->
            val o=rows.optJSONObject(i) ?: return@mapNotNull null
            val symbol=o.optString("symbol").uppercase()
            val min=o.optDouble("minVolume, Double.NaN")
            val max=o.optDouble("maxVolume",Double.NaN)
            val step=o.optDouble("stepVolume",Double.NaN)
            val tick=o.optDouble("tickSize",Double.NaN)
            if (!symbol.matches(Regex("^[A-Z]{6}(?:\\.(?:S|PRO))?$")) || !min.isFinite() || !max.isFinite() ||
                !step.isFinite() || !tick.isFinite() || min<=0 || max<min || step<=0 || tick<=0) null
            else ForexCfdInstrument(symbol,o.optString("symbolCategory",symbol),o.optInt("digits",5),
                o.optString("tradeTime").takeIf { it.isNotBlank() },min,max,step,tick,
                o.optDouble("leverage",0.0),o.optDouble("contractSize",0.0))
        }.sortedBy { it.category }
        val tickResponse=ApiClient.get("/api/market/forex-tickers")
        val quotes=if(tickResponse.code==200) {
            val body=JSONObject(tickResponse.body); val arr=body.optJSONArray("tickers")
            if(body.optBoolean("ok") && arr!=null) (0 until arr.length()).mapNotNull { i ->
                val o=arr.optJSONObject(i) ?: return@mapNotNull null
                val bid=o.optDouble("bid",Double.NaN); val ask=o.optDouble("ask",Double.NaN)
                if(!bid.isFinite() || !ask.isFinite() || bid<=0 || ask<bid) null
                else ForexCfdQuote(o.optString("symbol"),bid,ask,o.optDouble("mid",(bid+ask)/2),
                    o.optDouble("spread",ask-bid),o.optDouble("spreadBps",0.0),o.optLong("quoteTime"))
            }.associateBy { it.symbol } else emptyMap()
        } else emptyMap()
        return ForexCfdSnapshot(instruments,quotes,System.currentTimeMillis())
    }
}
