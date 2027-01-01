package com.scalper.bot.data

import java.util.Locale

/** The manual changes a user can make to the virtual Demo wallet. Live balances have no equivalent. */
enum class DemoWalletEdit(val action: String, val title: String, val help: String) {
    BALANCE("set_balance", "Set wallet balance", "Sets the virtual cash. Open Demo positions stay open."),
    EQUITY("set_equity", "Set equity", "Sets wallet plus open profit and loss to this amount. Open Demo positions stay open."),
    RESET("reset", "Reset Demo account", "Discards all open Demo positions and starts again from this amount. Closed trades and orders are kept. Live is not affected.")
}

/** Input rules for the wallet dialog. The server applies the same limits and has the final say. */
object DemoWalletInput {
    const val MIN_USDT = 1.0
    const val MAX_USDT = 1_000_000_000.0
    val PRESETS = listOf(100.0, 1_000.0, 10_000.0, 100_000.0)
    private val PLAIN_NUMBER = Regex("""\d+(\.\d{0,8})?""")

    /** Accepts "2500", "2,500" or "2500.75"; null for anything else or outside the limits. */
    fun parse(text: String): Double? {
        val cleaned = text.trim().replace(",", "")
        if (!PLAIN_NUMBER.matches(cleaned)) return null
        return cleaned.toDoubleOrNull()?.takeIf { it in MIN_USDT..MAX_USDT }
    }

    fun text(value: Double): String = String.format(Locale.US, "%.2f", value)

    fun failure(error: String, httpCode: Int, minimumUsdt: Double): String = when (error) {
        "demo_amount_invalid" -> "Enter an amount from 1 to 1,000,000,000 USDT."
        "demo_amount_below_reserved_margin" ->
            "Open positions need more margin than that." +
                (if (minimumUsdt.isFinite()) " Enter at least ${text(minimumUsdt)} USDT, or close positions first." else "")
        "demo_market_data_stale" -> "Fresh prices are not available, so equity cannot be worked out. Try again, or set the wallet balance."
        "demo_execution_disabled" -> "Demo is disabled on the server."
        "rate_limited" -> "Too many changes. Wait a minute and try again."
        else -> "The change was not saved (${error.ifBlank { "HTTP $httpCode" }})."
    }
}
