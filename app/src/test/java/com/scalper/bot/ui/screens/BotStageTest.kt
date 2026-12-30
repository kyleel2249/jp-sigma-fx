package com.scalper.bot.ui.screens

import org.junit.Assert.assertEquals
import org.junit.Test

class BotStageTest {
    @Test fun tracksOnlyRealActivity() {
        assertEquals(0, botStage(closed = false, orderState = null, signal = false))
        assertEquals(1, botStage(closed = false, orderState = null, signal = true))
        assertEquals(2, botStage(closed = false, orderState = "SUBMITTED", signal = true))
        assertEquals(3, botStage(closed = false, orderState = "CONFIRMED", signal = false))
        assertEquals(0, botStage(closed = true, orderState = "CONFIRMED", signal = true))
    }
}
