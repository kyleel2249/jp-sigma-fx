package com.scalper.bot.trading

/** One public trade print. [buy] is true when the aggressor lifted the ask. */
data class TapePrint(val id: String, val atMs: Long, val price: Double, val size: Double, val buy: Boolean)

/** Aggression over the recent window: [buyShare] is aggressive buy volume / total; [cvd] is buy minus sell volume. */
data class TapeReading(
    val prints: Int, val buyShare: Double, val delta: Double, val cvd: Double, val cvdSlope: Double,
    /** Price change across the window, in percent. Aggression without progress means it is being absorbed. */
    val priceChangePct: Double = 0.0
)

/** Rolling, de-duplicated tape for one symbol, built from repeated polls of the exchange's recent trades. */
class TradeTape(private val keepMs: Long = 5 * 60_000L, private val windowMs: Long = 60_000L) {
    companion object {
        const val MIN_PRINTS = 20
    }

    private val prints = LinkedHashMap<String, TapePrint>()

    @Synchronized
    fun add(batch: List<TapePrint>, nowMs: Long) {
        batch.sortedBy { it.atMs }.forEach { p ->
            if (p.size.isFinite() && p.size > 0.0 && p.price.isFinite() && p.price > 0.0) prints[p.id] = p
        }
        prints.values.removeAll { nowMs - it.atMs > keepMs }
    }

    /** Null when there are too few recent prints to say anything. */
    @Synchronized
    fun reading(nowMs: Long): TapeReading? {
        val recent = prints.values.filter { nowMs - it.atMs <= windowMs }
        if (recent.size < MIN_PRINTS) return null
        val buy = recent.filter { it.buy }.sumOf { it.size }
        val total = recent.sumOf { it.size }
        if (total <= 0.0) return null
        val cvd = prints.values.sumOf { if (it.buy) it.size else -it.size }
        val delta = buy - (total - buy)
        val ordered = recent.sortedBy { it.atMs }
        val change = (ordered.last().price / ordered.first().price - 1.0) * 100.0
        return TapeReading(recent.size, buy / total, delta, cvd, delta / total, change)
    }
}
