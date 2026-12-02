package com.scalper.bot.trading

import com.scalper.bot.engine.ActiveScalpPosition
import com.scalper.bot.engine.AlphaAgentPersona
import com.scalper.bot.engine.ScalperBotPersona
import org.json.JSONObject

/** Everything the auto-trader needs from the UI. Held by [AutoTradeController] so it outlives any screen. */
data class AutoConfig(
    val capitalUsd: Double = 1.0,
    val leverage: Int = 20,
    val marginMode: String = "Cross",
    val orderType: String = "Limit",
    val tpSlEnabled: Boolean = true,
    val tpPercent: Double = 0.45,
    val slPercent: Double = 0.20,
    val protectCapital: Boolean = false,
    val bot: ScalperBotPersona = ScalperBotPersona.CIPHER,
    val alphaAgent: AlphaAgentPersona = AlphaAgentPersona.ATLAS
) {
    /** Clamps anything unusable (NaN, infinity, non-positive) back to a safe default so an exit rule can never become unreachable. */
    fun sanitized(): AutoConfig {
        val d = AutoConfig()
        return copy(
            capitalUsd = capitalUsd.takeIf { it.isFinite() && it >= 1.0 } ?: d.capitalUsd,
            leverage = leverage.takeIf { it in 1..125 } ?: d.leverage,
            tpPercent = tpPercent.takeIf { it.isFinite() && it > 0.0 } ?: d.tpPercent,
            slPercent = slPercent.takeIf { it.isFinite() && it > 0.0 } ?: d.slPercent,
            protectCapital = false
        )
    }

    fun toJson(): JSONObject = JSONObject()
        .put("capitalUsd", capitalUsd)
        .put("leverage", leverage)
        .put("marginMode", marginMode)
        .put("orderType", orderType)
        .put("tpSlEnabled", tpSlEnabled)
        .put("tpPercent", tpPercent)
        .put("slPercent", slPercent)
        .put("protectCapital", protectCapital)
        .put("bot", bot.name)
        .put("alphaAgent", alphaAgent.name)

    companion object {
        fun fromJson(o: JSONObject): AutoConfig {
            val d = AutoConfig()
            return AutoConfig(
                capitalUsd = o.optDouble("capitalUsd", d.capitalUsd),
                leverage = o.optInt("leverage", d.leverage),
                marginMode = o.optString("marginMode", d.marginMode),
                orderType = o.optString("orderType", d.orderType),
                tpSlEnabled = o.optBoolean("tpSlEnabled", d.tpSlEnabled),
                tpPercent = o.optDouble("tpPercent", d.tpPercent),
                slPercent = o.optDouble("slPercent", d.slPercent),
                protectCapital = false,
                bot = runCatching { ScalperBotPersona.valueOf(o.optString("bot")) }.getOrDefault(d.bot),
                alphaAgent = runCatching { AlphaAgentPersona.valueOf(o.optString("alphaAgent")) }.getOrDefault(d.alphaAgent)
            ).sanitized()
        }
    }
}

/**
 * Durable copy of the auto-trader's state so a process kill (low memory, OEM task killer) does not lose an open Demo
 * position or the running flag. Pure data + JSON, no Android dependencies, unit-tested.
 */
internal data class AutoTradeSnapshot(
    val wasRunning: Boolean,
    val config: AutoConfig,
    val position: ActiveScalpPosition?,
    val tpPercent: Double?,
    val slPercent: Double?,
    val strategyId: String?,
    val leverage: Int?,
    val trailingState: TrailingStopState? = null
) {
    fun toJson(): String {
        val o = JSONObject()
            .put("wasRunning", wasRunning)
            .put("config", config.toJson())
        position?.let { p ->
            o.put("position", JSONObject()
                .put("id", p.id)
                .put("symbol", p.symbol)
                .put("broker", p.broker)
                .put("side", p.side)
                .put("botName", p.botName)
                .put("allocatedCapitalUsd", p.allocatedCapitalUsd)
                .put("entryPrice", p.entryPrice)
                .put("currentPrice", p.currentPrice)
                .put("stopLossPrice", p.stopLossPrice)
                .put("takeProfitPrice", p.takeProfitPrice)
                .put("unrealizedPnlUsd", p.unrealizedPnlUsd)
                .put("capitalProtected", p.capitalProtected))
        }
        if (tpPercent != null && slPercent != null) o.put("tpPercent", tpPercent).put("slPercent", slPercent)
        trailingState?.let { t ->
            o.put("trailing", JSONObject().put("stopPrice", t.stopPrice).put("bestPrice", t.bestPrice)
                .put("activated", t.activated).put("breakEvenLocked", t.breakEvenLocked).put("stage", t.stage)
                .put("favorableR", t.favorableR).put("initialRiskDistance", t.initialRiskDistance))
        }
        strategyId?.let { o.put("strategyId", it) }
        leverage?.let { o.put("leverage", it) }
        return o.toString()
    }

    companion object {
        fun fromJson(raw: String?): AutoTradeSnapshot? {
            if (raw.isNullOrBlank()) return null
            return try {
                val o = JSONObject(raw)
                val position = o.optJSONObject("position")?.let { p ->
                    val nums = listOf("allocatedCapitalUsd", "entryPrice", "currentPrice", "stopLossPrice", "takeProfitPrice", "unrealizedPnlUsd")
                        .map { p.optDouble(it, Double.NaN) }
                    if (nums.any { !it.isFinite() } || p.optDouble("entryPrice", 0.0) <= 0.0) null
                    else ActiveScalpPosition(
                        id = p.getString("id"),
                        symbol = p.getString("symbol"),
                        broker = p.getString("broker"),
                        side = p.getString("side"),
                        botName = p.optString("botName", ""),
                        allocatedCapitalUsd = nums[0],
                        entryPrice = nums[1],
                        currentPrice = nums[2],
                        stopLossPrice = nums[3],
                        takeProfitPrice = nums[4],
                        unrealizedPnlUsd = nums[5],
                        capitalProtected = false
                    )
                }
                AutoTradeSnapshot(
                    wasRunning = o.optBoolean("wasRunning", false),
                    config = o.optJSONObject("config")?.let { AutoConfig.fromJson(it) } ?: AutoConfig(),
                    position = position,
                    tpPercent = if (o.has("tpPercent")) o.optDouble("tpPercent").takeIf { it.isFinite() } else null,
                    slPercent = if (o.has("slPercent")) o.optDouble("slPercent").takeIf { it.isFinite() } else null,
                    strategyId = if (o.has("strategyId")) o.getString("strategyId") else null,
                    leverage = if (o.has("leverage")) o.optInt("leverage").takeIf { it in 1..125 } else null,
                    trailingState = o.optJSONObject("trailing")?.let { t ->
                        val nums = listOf("stopPrice", "bestPrice", "favorableR", "initialRiskDistance").map { t.optDouble(it, Double.NaN) }
                        if (nums.all { it.isFinite() } && nums[0] > 0.0 && nums[1] > 0.0 && nums[3] > 0.0)
                            TrailingStopState(nums[0], nums[1], t.optBoolean("activated"), t.optBoolean("breakEvenLocked"), t.optString("stage", "INITIAL"), nums[2], nums[3])
                        else null
                    }
                )
            } catch (e: Exception) {
                null
            }
        }
    }
}
