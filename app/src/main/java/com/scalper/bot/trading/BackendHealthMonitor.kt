package com.scalper.bot.trading

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import com.scalper.bot.data.ApiClient
import com.scalper.bot.data.BackendConfig
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import kotlin.random.Random

enum class BackendState { UNKNOWN, ONLINE, DEGRADED, OFFLINE }

data class BackendHealth(
    val state: BackendState = BackendState.UNKNOWN,
    val latencyMs: Long? = null,
    val lastOkAt: Long? = null,
    val lastCheckAt: Long? = null,
    val consecutiveFailures: Int = 0,
    val nextRetryMs: Long = 0L,
    val reconnects: Int = 0,
    val backendMode: String? = null,
    val detail: String = "Not checked yet"
) {
    /** True when orders may be sent to the backend. UNKNOWN counts as usable so a cold start is not blocked. */
    val usable: Boolean get() = state != BackendState.OFFLINE
}

/**
 * Probes /api/health on a schedule, classifies the backend as ONLINE / DEGRADED / OFFLINE, retries with exponential
 * backoff while it is down and announces a reconnect so trades and positions can be re-synchronised.
 */
object BackendHealthMonitor {
    private const val SLOW_MS = 2_500L
    private const val OFFLINE_AFTER_FAILURES = 2

    private val _health = MutableStateFlow(BackendHealth())
    val health: StateFlow<BackendHealth> = _health.asStateFlow()

    @Volatile var onReconnect: (() -> Unit)? = null
    private var job: Job? = null
    private val kicker = Channel<Unit>(Channel.CONFLATED)
    @Volatile private var netRegistered = false

    @Synchronized
    fun start(scope: CoroutineScope) {
        if (job?.isActive == true) return
        job = scope.launch {
            while (isActive) {
                probe()
                val wait = nextDelayMs(_health.value)
                _health.update { it.copy(nextRetryMs = wait) }
                withTimeoutOrNull(wait) { kicker.receive() }
            }
        }
    }

    /** Probe again right now (network came back, an order call failed, the user pressed retry). */
    fun kick() { kicker.trySend(Unit) }

    fun attachNetwork(context: Context) {
        if (netRegistered) return
        val cm = context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        try {
            cm.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) { kick() }
            })
            netRegistered = true
        } catch (_: Exception) { /* permission or OEM quirk: the timer-based probe still runs */ }
    }

    /** Called by the execution router when a real order request failed at network level, which is stronger evidence than a probe. */
    fun reportFailure(detail: String) {
        applyFailure(detail)
        kick()
    }

    suspend fun probe() {
        val now = System.currentTimeMillis()
        if (!BackendConfig.isConfigured) {
            _health.update { it.copy(state = BackendState.OFFLINE, lastCheckAt = now, detail = "Backend is not configured", consecutiveFailures = maxOf(it.consecutiveFailures, OFFLINE_AFTER_FAILURES)) }
            return
        }
        val t0 = System.nanoTime()
        try {
            val r = ApiClient.get("/api/health")
            val latency = (System.nanoTime() - t0) / 1_000_000L
            var ok = r.code == 200
            var mode: String? = null
            if (ok) {
                try {
                    val j = JSONObject(r.body)
                    if (j.has("ok") && !j.optBoolean("ok", true)) ok = false
                    mode = j.optString("tradingMode").takeIf { it.isNotEmpty() }
                } catch (_: Exception) { /* a non-JSON 200 still proves the host answers */ }
            }
            if (ok) applySuccess(latency, mode) else applyFailure("HTTP ${r.code}")
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            applyFailure(e.message ?: e.javaClass.simpleName)
        }
    }

    private fun applySuccess(latency: Long, mode: String?) {
        val now = System.currentTimeMillis()
        var reconnected = false
        _health.update { prev ->
            reconnected = prev.state == BackendState.OFFLINE || prev.consecutiveFailures >= OFFLINE_AFTER_FAILURES
            val slow = latency >= SLOW_MS
            prev.copy(
                state = if (slow) BackendState.DEGRADED else BackendState.ONLINE,
                latencyMs = latency, lastOkAt = now, lastCheckAt = now, consecutiveFailures = 0,
                reconnects = prev.reconnects + if (reconnected) 1 else 0,
                backendMode = mode ?: prev.backendMode,
                detail = if (slow) "Slow response (${latency} ms)" else "Healthy (${latency} ms)"
            )
        }
        if (reconnected) try { onReconnect?.invoke() } catch (_: Exception) { }
    }

    private fun applyFailure(detail: String) {
        val now = System.currentTimeMillis()
        _health.update { prev ->
            val failures = prev.consecutiveFailures + 1
            prev.copy(
                state = if (failures >= OFFLINE_AFTER_FAILURES) BackendState.OFFLINE else BackendState.DEGRADED,
                lastCheckAt = now, consecutiveFailures = failures, detail = detail.take(120)
            )
        }
    }

    internal fun nextDelayMs(h: BackendHealth): Long = when (h.state) {
        BackendState.ONLINE -> 15_000L + Random.nextLong(0, 2_000)
        BackendState.DEGRADED, BackendState.UNKNOWN -> 6_000L
        BackendState.OFFLINE -> 2_000L shl (h.consecutiveFailures - 1).coerceIn(0, 5) // 2s, 4s ... capped at 64s
    }
}
