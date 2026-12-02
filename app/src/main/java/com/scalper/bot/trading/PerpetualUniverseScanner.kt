package com.scalper.bot.trading

import com.scalper.bot.data.InstrumentRepository
import com.scalper.bot.data.MarketRepository
import com.scalper.bot.engine.TradableCandidate
import com.scalper.bot.engine.TradeSignalType
import kotlinx.coroutines.CancellationException
import java.util.Locale
import kotlin.math.abs

/**
 * Cached full-universe scanner for active USDT perpetuals on Bybit and Bitget.
 *
 * InstrumentRepository owns the durable on-device catalogue and refreshes it from the backend/public
 * exchange endpoints. This class refreshes exchange-wide ticker snapshots and ranks the complete
 * eligible catalogue; it never manufactures prices or includes MT5/spot instruments.
 */
object PerpetualUniverseScanner {
    private const val SNAPSHOT_TTL_MS = 12_000L
    private const val MIN_ABS_MOVE_PCT = 0.12
    private const val MAX_ABS_MOVE_PCT = 25.0
    private const val MIN_CONFIDENCE = 58

    data class Status(
        val instruments: Int = 0,
        val tickers: Int = 0,
        val eligible: Int = 0,
        val refreshedAt: Long = 0L,
        val source: String = "not_scanned",
        val warning: String? = null
    )

    @Volatile private var cached: List<TradableCandidate> = emptyList()
    @Volatile private var cachedAt = 0L
    @Volatile var status: Status = Status()
        private set

    @Synchronized
    private fun fresh(now: Long): List<TradableCandidate>? =
        cached.takeIf { it.isNotEmpty() && now - cachedAt < SNAPSHOT_TTL_MS }

    suspend fun scan(forceRefresh: Boolean = false): List<TradableCandidate> {
        val now = System.currentTimeMillis()
        if (!forceRefresh) fresh(now)?.let { return it }
        try {
            InstrumentRepository.sync(force = false)
            val instruments = InstrumentRepository.all.value
                .filter { it.quote.equals("USDT", true) && it.exchange in setOf("bybit", "bitget") }
            if (instruments.isEmpty()) {
                status = status.copy(warning = "Perpetual catalogue is empty; waiting for a successful exchange sync.")
                return cached
            }

            val bybit = try { MarketRepository.tickers("Bybit") } catch (e: CancellationException) { throw e } catch (_: Exception) { emptyList() }
            val bitget = try { MarketRepository.tickers("Bitget") } catch (e: CancellationException) { throw e } catch (_: Exception) { emptyList() }
            val tickerMap = mapOf("bybit" to bybit.associateBy { it.symbol }, "bitget" to bitget.associateBy { it.symbol })
            val candidates = instruments.mapNotNull { instrument ->
                val ticker = tickerMap[instrument.exchange]?.get(instrument.symbol) ?: return@mapNotNull null
                val move = ticker.change24hPct ?: return@mapNotNull null
                if (!ticker.last.isFinite() || ticker.last <= 0.0 || !move.isFinite()) return@mapNotNull null
                val magnitude = abs(move)
                val favorable = magnitude in MIN_ABS_MOVE_PCT..MAX_ABS_MOVE_PCT
                val confidence = (MIN_CONFIDENCE + (magnitude * 1.6).toInt()).coerceIn(MIN_CONFIDENCE, 88)
                val signal = when {
                    move >= 1.25 -> TradeSignalType.ALPHA_BUY
                    move > 0.0 -> TradeSignalType.BUY
                    move <= -1.25 -> TradeSignalType.ALPHA_SELL
                    else -> TradeSignalType.SELL
                }
                val funding = ticker.fundingRate?.let { String.format(Locale.US, "%.5f%%", it * 100.0) } ?: "n/a"
                TradableCandidate(
                    symbol = instrument.symbol,
                    broker = instrument.brokerLabel,
                    marketType = "Perp",
                    price = ticker.last,
                    spreadScoreOk = true,
                    regimeFavorable = favorable,
                    signal = signal,
                    confidence = confidence,
                    fundingOrSwapInfo = "24h ${String.format(Locale.US, "%+.2f", move)}% • funding $funding"
                )
            }.sortedWith(
                compareByDescending<TradableCandidate> { it.regimeFavorable }
                    .thenByDescending { it.confidence }
                    .thenByDescending { abs(it.fundingOrSwapInfo.substringAfter("24h ").substringBefore("%").toDoubleOrNull() ?: 0.0) }
            )

            // Preserve the last good snapshot for an exchange whose ticker feed failed, while still
            // incorporating fresh data from the exchange that answered successfully.
            val freshExchanges = buildSet {
                if (bybit.isNotEmpty()) add("Bybit")
                if (bitget.isNotEmpty()) add("Bitget")
            }
            val merged = if (freshExchanges.size == 2) candidates else {
                val retained = cached.filter { it.broker !in freshExchanges }
                (candidates + retained).distinctBy { it.broker.lowercase(Locale.US) to it.symbol }
                    .sortedWith(compareByDescending<TradableCandidate> { it.regimeFavorable }.thenByDescending { it.confidence })
            }
            if (merged.isNotEmpty() && freshExchanges.isNotEmpty()) {
                cached = merged
                cachedAt = now
            }
            status = Status(
                instruments = instruments.size,
                tickers = bybit.size + bitget.size,
                eligible = merged.count { it.regimeFavorable && it.confidence >= MIN_CONFIDENCE },
                refreshedAt = if (freshExchanges.isNotEmpty()) now else cachedAt,
                source = freshExchanges.joinToString("+").ifEmpty { "cache" },
                warning = when {
                    bybit.isEmpty() && bitget.isEmpty() -> "Ticker endpoints unavailable; retained last valid scanner snapshot."
                    bybit.isEmpty() || bitget.isEmpty() -> "Partial ticker refresh; retained the last good snapshot for the unavailable exchange."
                    merged.isEmpty() -> "No valid ticker matched the synced perpetual catalogue."
                    else -> null
                }
            )
            return cached
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            status = status.copy(warning = "Scanner refresh failed; retained last valid snapshot: ${e.message ?: e.javaClass.simpleName}")
            return cached
        }
    }

    fun clearCacheForTests() {
        cached = emptyList()
        cachedAt = 0L
        status = Status()
    }
}
