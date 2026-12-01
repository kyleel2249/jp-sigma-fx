package com.scalper.bot.data

import android.content.Context

/** Per-device execution preference. DEMO is the safe default and never submits an exchange order. */
object TradingModeStore {
    const val DEMO = "demo"
    const val LIVE = "live"
    @Volatile private var prefs: android.content.SharedPreferences? = null

    fun init(context: Context) {
        if (prefs == null) synchronized(this) {
            if (prefs == null) prefs = context.applicationContext.getSharedPreferences("jp_sigma_execution", Context.MODE_PRIVATE)
        }
    }

    fun current(): String = prefs?.getString("mode", DEMO)?.takeIf { it == DEMO || it == LIVE } ?: DEMO

    fun set(mode: String) {
        require(mode == DEMO || mode == LIVE) { "Unsupported execution mode" }
        prefs?.edit()?.putString("mode", mode)?.apply()
    }
}
