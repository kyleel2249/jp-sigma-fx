package com.scalper.bot.trading

import org.junit.Assert.assertEquals
import org.junit.Test

class TradeCountsTest {
    @Test fun liveShowsTheLedgerNumbers() {
        assertEquals(TradeCounts("2", "1", "7", "1"), TradeCounts.live(2, 1, 7))
    }

    @Test fun demoShowsItsOwnNumbersAndMarksCappedLists() {
        assertEquals(TradeCounts("3", "100+", "12", "0"), TradeCounts.demo(true, 3, 100, 12))
    }

    @Test fun unsyncedDemoShowsNoInventedZero() {
        assertEquals(TradeCounts("—", "—", "—", "—"), TradeCounts.demo(false, 0, 0, 0))
    }
}
