package com.scalper.bot.history

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionTradesTest {
    @Test fun noTradeMeansNoReport() {
        assertFalse(SessionTrades.executed(100, 200, emptyList(), emptyList(), emptyList()))
        assertFalse(SessionTrades.executed(100, 200, emptyList(), listOf(99L, 201L), listOf(50L)))
    }

    @Test fun liveCloseOrDemoFillInTheSessionCounts() {
        assertTrue(SessionTrades.executed(100, 200, emptyList(), listOf(150L), emptyList()))
        assertTrue(SessionTrades.executed(100, 200, emptyList(), emptyList(), listOf(200L)))
    }
}
