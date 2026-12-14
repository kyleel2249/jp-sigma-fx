package com.scalper.bot.trading

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.scalper.bot.data.ForexMarketUniverse
import com.scalper.bot.data.ApiClient
import com.scalper.bot.data.AuthRepository
import com.scalper.bot.data.BackendConfig
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

data class ForexPairSelection(val scalping:List<String>,val day:List<String>) {
    val all:List<String> get()=(scalping+day).distinct()
}
object ForexPairStore {
    /**
     * CFD pairs forced into every Scalp and Day selection. Empty: AUDCAD.s (the suffix is case-sensitive) is an optional
     * pair, selected or cleared per department like every other CFD pair, Demo and Live. Kept so existing callers still
     * compile; a non-empty list would force those pairs back on.
     */
    val REQUIRED:List<String> = emptyList()
    /** Appends any missing required pair (none by default) and drops duplicates; existing order is kept. */
    fun withRequired(values:List<String>):List<String> = (values+REQUIRED).distinct()
    private val scope=CoroutineScope(SupervisorJob()+Dispatchers.IO)
    private fun clean(values:List<String>)=values.map{ForexMarketUniverse.normaliseBitgetForexCfdSymbol(it)}
        .filter{it.matches(ForexMarketUniverse.CFD_SYMBOL) && ForexMarketUniverse.isBitgetForexCfd(it)}.distinct().take(200).let(::withRequired)
    private fun saved(value:String?)=clean(value?.split(',')?.filter{it.isNotBlank()} ?: emptyList())
    var selection by mutableStateOf(ForexPairSelection(saved(TradingSettings.forexScalpPairs),saved(TradingSettings.forexDayPairs)))
        private set
    var serverStatus by mutableStateOf("")
        private set

    fun update(next:ForexPairSelection) {
        selection=ForexPairSelection(clean(next.scalping),clean(next.day))
        TradingSettings.forexScalpPairs=selection.scalping.joinToString(",")
        TradingSettings.forexDayPairs=selection.day.joinToString(",")
        sync()
    }
    private suspend fun postSelection(token:String) {
        val body=JSONObject().put("scalping",JSONArray(selection.scalping)).put("day",JSONArray(selection.day)).toString()
        val response=ApiClient.postJson("/api/settings/forex-pairs",body,token)
        serverStatus=if(response.code in 200..299) "Forex selection synced to the server."
            else "Forex selection sync failed (${response.code}); Live entries will be rejected until synced."
    }
    fun sync() {
        if(!BackendConfig.isConfigured) { serverStatus="Local selection only; backend is not configured."; return }
        val hasLocalSelection = TradingSettings.forexScalpPairs != null || TradingSettings.forexDayPairs != null
        if(hasLocalSelection) {
            // Saved selections are re-normalised in place and re-synced.
            selection=ForexPairSelection(clean(selection.scalping),clean(selection.day))
            TradingSettings.forexScalpPairs=selection.scalping.joinToString(",")
            TradingSettings.forexDayPairs=selection.day.joinToString(",")
        }
        scope.launch {
            serverStatus="Syncing Forex selection..."
            try {
                val token=AuthRepository.idToken()
                if(token==null) { serverStatus="Sign in to sync Forex selections for Live execution."; return@launch }
                if(!hasLocalSelection) {
                    val response=ApiClient.get("/api/settings/forex-pairs",token)
                    if(response.code in 200..299) {
                        val body=JSONObject(response.body)
                        if(body.optBoolean("ok")) {
                            fun read(name:String):List<String> {
                                val array=body.optJSONArray(name) ?: return emptyList()
                                return clean((0 until array.length()).mapNotNull { i -> array.optString(i).takeIf { it.isNotBlank() } })
                            }
                            selection=ForexPairSelection(read("scalping"),read("day"))
                            TradingSettings.forexScalpPairs=selection.scalping.joinToString(",")
                            TradingSettings.forexDayPairs=selection.day.joinToString(",")
                            serverStatus="Forex selections loaded from the server."
                            postSelection(token)
                            return@launch
                        }
                    }
                    serverStatus="No saved server Forex selection was available; choose pairs to sync."
                    return@launch
                }
                postSelection(token)
            } catch(e:Exception) { serverStatus="Forex selection sync unavailable; Live entries remain protected." }
        }
    }
}
