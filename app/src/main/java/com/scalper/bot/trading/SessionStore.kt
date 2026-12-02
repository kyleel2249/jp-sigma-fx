package com.scalper.bot.trading

import android.content.Context
import android.content.SharedPreferences
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

data class Opportunity(val symbol: String, val broker: String, val strategyId: String?, val side: String?, val note: String)

/** Sessions-only switch (on by default) and the opportunities found while studying. */
object SessionStore {
    @Volatile private var prefs: SharedPreferences? = null
    var sessionsOnly by mutableStateOf(true)
        private set
    var opportunities by mutableStateOf<List<Opportunity>>(emptyList())
        private set

    @Synchronized
    fun init(context: Context) {
        if (prefs != null) return
        val p = context.applicationContext.getSharedPreferences("jp_sigma_sessions", Context.MODE_PRIVATE)
        prefs = p
        sessionsOnly = p.getBoolean("sessions_only", true)
        opportunities = p.getString("brief", "").orEmpty().split('\n').mapNotNull { line ->
            val f = line.split('\t')
            if (f.size < 5) null else Opportunity(f[0], f[1], f[2].ifEmpty { null }, f[3].ifEmpty { null }, f[4])
        }
    }

    fun updateSessionsOnly(value: Boolean) {
        sessionsOnly = value
        prefs?.edit()?.putBoolean("sessions_only", value)?.apply()
    }

    fun add(o: Opportunity) = save((listOf(o) + opportunities.filterNot { it.symbol == o.symbol && it.broker == o.broker }).take(20))
    fun clear() = save(emptyList())

    private fun save(next: List<Opportunity>) {
        opportunities = next
        prefs?.edit()?.putString("brief", next.joinToString("\n") {
            listOf(it.symbol, it.broker, it.strategyId.orEmpty(), it.side.orEmpty(), it.note.replace('\n', ' ').replace('\t', ' ')).joinToString("\t")
        })?.apply()
    }
}
