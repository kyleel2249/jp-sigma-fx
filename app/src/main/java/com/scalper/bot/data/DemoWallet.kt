package com.scalper.bot.data

import org.json.JSONArray
import org.json.JSONObject

enum class DemoEntryKind(val label: String) { REFILL("Refill"), AUTO_REFILL("Auto refill"), WITHDRAW("Withdraw"), RESET("Reset") }

/** One movement of paper money that is not a trade result. */
data class DemoEntry(val atMs: Long, val kind: DemoEntryKind, val amountUsd: Double, val balanceAfterUsd: Double)

/** When on, an entry that Demo cannot fund first tops the free balance up to [targetUsd] (or the entry's size, if larger). */
data class AutoRefill(val enabled: Boolean = false, val targetUsd: Double = DemoWallet.START_USD)

/**
 * The Demo account's own money, kept entirely apart from the exchange account. Refills and withdrawals are booked
 * separately from trade results, so adding funds never looks like profit. Pure Kotlin.
 *
 * Invariant: balance = deposited - withdrawn + realized + writtenOff.
 */
data class DemoWallet(
    val balanceUsd: Double = START_USD,
    val depositedUsd: Double = START_USD,
    val withdrawnUsd: Double = 0.0,
    /** True net result of every Demo close since the last reset. */
    val realizedUsd: Double = 0.0,
    /** Losses beyond an empty account; the balance never goes below zero. */
    val writtenOffUsd: Double = 0.0,
    val auto: AutoRefill = AutoRefill(),
    /** Newest first. */
    val entries: List<DemoEntry> = emptyList()
) {
    /** Free money: the balance less the margin held by open Demo positions. */
    fun availableUsd(lockedUsd: Double): Double = (balanceUsd - lockedUsd.coerceAtLeast(0.0)).coerceAtLeast(0.0)

    fun equityUsd(unrealizedUsd: Double): Double = (balanceUsd + unrealizedUsd).coerceAtLeast(0.0)

    fun realize(pnlUsd: Double): DemoWallet {
        require(pnlUsd.isFinite())
        val raw = balanceUsd + pnlUsd
        return copy(balanceUsd = raw.coerceAtLeast(0.0), realizedUsd = realizedUsd + pnlUsd, writtenOffUsd = writtenOffUsd + (-raw).coerceAtLeast(0.0))
    }

    /** Why [amountUsd] cannot be added, or null when it can. */
    fun refillRefusal(amountUsd: Double): String? = when {
        !amountUsd.isFinite() || amountUsd < MIN_MOVE_USD -> "Enter at least ${MIN_MOVE_USD.toInt()} USDT"
        amountUsd > MAX_REFILL_USD -> "One refill is limited to ${MAX_REFILL_USD.toLong()} USDT"
        balanceUsd + amountUsd > MAX_BALANCE_USD -> "The Demo balance is limited to ${MAX_BALANCE_USD.toLong()} USDT"
        else -> null
    }

    fun refill(amountUsd: Double, atMs: Long, kind: DemoEntryKind = DemoEntryKind.REFILL): DemoWallet {
        require(refillRefusal(amountUsd) == null) { refillRefusal(amountUsd).orEmpty() }
        val next = balanceUsd + amountUsd
        return copy(balanceUsd = next, depositedUsd = depositedUsd + amountUsd, entries = log(DemoEntry(atMs, kind, amountUsd, next)))
    }

    /** Only free money can leave; margin behind open positions stays. */
    fun withdrawRefusal(amountUsd: Double, lockedUsd: Double): String? = when {
        !amountUsd.isFinite() || amountUsd < MIN_MOVE_USD -> "Enter at least ${MIN_MOVE_USD.toInt()} USDT"
        amountUsd > availableUsd(lockedUsd) + 1e-9 -> "Only ${"%.2f".format(java.util.Locale.US, availableUsd(lockedUsd))} USDT is free to withdraw"
        else -> null
    }

    fun withdraw(amountUsd: Double, lockedUsd: Double, atMs: Long): DemoWallet {
        require(withdrawRefusal(amountUsd, lockedUsd) == null) { withdrawRefusal(amountUsd, lockedUsd).orEmpty() }
        val next = (balanceUsd - amountUsd).coerceAtLeast(0.0)
        return copy(balanceUsd = next, withdrawnUsd = withdrawnUsd + amountUsd, entries = log(DemoEntry(atMs, DemoEntryKind.WITHDRAW, amountUsd, next)))
    }

    /** Top-up needed before an entry of [requiredUsd] margin; null when auto refill is off or the entry is already funded. */
    fun autoRefillAmount(requiredUsd: Double, lockedUsd: Double): Double? {
        if (!auto.enabled || !requiredUsd.isFinite() || requiredUsd <= 0.0) return null
        val free = availableUsd(lockedUsd)
        if (free + 1e-9 >= requiredUsd && free >= MIN_MOVE_USD) return null
        // The shortfall includes margin already promised beyond the balance.
        val shortfall = maxOf(auto.targetUsd, requiredUsd, MIN_MOVE_USD) + lockedUsd.coerceAtLeast(0.0) - balanceUsd
        val amount = minOf(shortfall, MAX_REFILL_USD, MAX_BALANCE_USD - balanceUsd)
        return amount.takeIf { it >= MIN_MOVE_USD }
    }

    fun withAuto(next: AutoRefill): DemoWallet =
        copy(auto = next.copy(targetUsd = if (next.targetUsd.isFinite()) next.targetUsd.coerceIn(MIN_TARGET_USD, MAX_REFILL_USD) else START_USD))

    /** A fresh account; the auto refill choice and the movement history are kept. */
    fun reset(atMs: Long): DemoWallet = DemoWallet(auto = auto, entries = log(DemoEntry(atMs, DemoEntryKind.RESET, START_USD, START_USD)))

    private fun log(e: DemoEntry): List<DemoEntry> = (listOf(e) + entries).take(MAX_ENTRIES)

    fun encode(): String = JSONObject()
        .put("balance", balanceUsd).put("deposited", depositedUsd).put("withdrawn", withdrawnUsd)
        .put("realized", realizedUsd).put("writtenOff", writtenOffUsd)
        .put("autoEnabled", auto.enabled).put("autoTarget", auto.targetUsd)
        .put("entries", JSONArray().also { a ->
            entries.forEach { a.put(JSONObject().put("at", it.atMs).put("kind", it.kind.name).put("amount", it.amountUsd).put("after", it.balanceAfterUsd)) }
        })
        .toString()

    companion object {
        const val START_USD = 1000.0
        const val MIN_MOVE_USD = 1.0
        const val MIN_TARGET_USD = 10.0
        const val MAX_REFILL_USD = 1_000_000.0
        const val MAX_BALANCE_USD = 10_000_000.0
        const val MAX_ENTRIES = 100
        val PRESETS_USD = listOf(100.0, 500.0, 1000.0, 5000.0)

        /** Carries over the single balance figure kept by earlier versions. */
        fun fromLegacy(balanceUsd: Double): DemoWallet {
            val b = if (balanceUsd.isFinite()) balanceUsd.coerceIn(0.0, MAX_BALANCE_USD) else START_USD
            return DemoWallet(balanceUsd = b, realizedUsd = b - START_USD)
        }

        /** Null when the text is not a readable wallet. */
        fun decode(text: String): DemoWallet? = runCatching {
            val o = JSONObject(text)
            val a = o.optJSONArray("entries") ?: JSONArray()
            val entries = (0 until a.length()).mapNotNull { i ->
                runCatching {
                    val e = a.getJSONObject(i)
                    DemoEntry(e.getLong("at"), DemoEntryKind.valueOf(e.getString("kind")), e.getDouble("amount"), e.getDouble("after"))
                }.getOrNull()
            }
            DemoWallet(
                balanceUsd = o.getDouble("balance").coerceAtLeast(0.0), depositedUsd = o.getDouble("deposited"), withdrawnUsd = o.getDouble("withdrawn"),
                realizedUsd = o.getDouble("realized"), writtenOffUsd = o.optDouble("writtenOff", 0.0),
                auto = AutoRefill(o.optBoolean("autoEnabled", false), o.optDouble("autoTarget", START_USD)), entries = entries
            )
        }.getOrNull()
    }
}
