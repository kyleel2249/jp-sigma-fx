package com.scalper.bot.trading

import android.content.Context
import android.content.SharedPreferences
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/** Persisted Gold agent switches plus each agent's latest status, observable by Compose. */
object GoldStore {
    private var prefs: SharedPreferences? = null

    var enabled by mutableStateOf(true)
        private set
    /** Cross agents order the USD gold contract as a proxy. Off until the user accepts that difference. */
    var crossProxyOrders by mutableStateOf(false)
        private set
    var disabled by mutableStateOf<Set<String>>(emptySet())
        private set
    val status = mutableStateMapOf<GoldAgent, String>()

    fun init(context: Context) {
        if (prefs != null) return
        val p = context.applicationContext.getSharedPreferences("jp_sigma_gold", Context.MODE_PRIVATE)
        prefs = p
        enabled = p.getBoolean("enabled", true)
        crossProxyOrders = p.getBoolean("cross_proxy", false)
        disabled = p.getString("disabled", "").orEmpty().split(',').filter { it.isNotBlank() }.toSet()
    }

    fun agentOn(a: GoldAgent): Boolean = a.name !in disabled

    fun setEnabledAll(on: Boolean) { enabled = on; save() }
    fun setCrossProxy(on: Boolean) { crossProxyOrders = on; save() }
    fun toggle(a: GoldAgent) { disabled = if (a.name in disabled) disabled - a.name else disabled + a.name; save() }

    private fun save() {
        prefs?.edit()?.putBoolean("enabled", enabled)?.putBoolean("cross_proxy", crossProxyOrders)
            ?.putString("disabled", disabled.joinToString(","))?.apply()
    }
}
