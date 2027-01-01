package com.scalper.bot.trading

/** The numbers shown on the Trade page for one environment. Pure Kotlin. */
data class TradeCounts(val positions: String, val orders: String, val results: String, val pending: String) {
    companion object {
        /** The Demo ledger returns at most this many orders and closed trades. */
        const val DEMO_PAGE = 100
        private const val UNKNOWN = "—"

        fun live(open: Int, working: Int, closed: Int) =
            TradeCounts(open.toString(), working.toString(), closed.toString(), working.toString())

        /** [synced] is false until the Demo ledger has answered once; no zero is shown for what is not known. */
        fun demo(synced: Boolean, open: Int, orders: Int, closed: Int): TradeCounts {
            if (!synced) return TradeCounts(UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN)
            fun capped(n: Int) = if (n >= DEMO_PAGE) "$DEMO_PAGE+" else n.toString()
            // Demo fills at once, so nothing waits.
            return TradeCounts(open.toString(), capped(orders), capped(closed), "0")
        }
    }
}
