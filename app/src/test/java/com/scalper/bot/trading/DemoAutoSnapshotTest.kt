package com.scalper.bot.trading

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DemoAutoSnapshotTest {
    private fun snapshot(live: Boolean, demo: Boolean) =
        AutoTradeSnapshot(live, AutoConfig(), null, null, null, null, null, wasDemoRunning = demo)

    @Test fun demoSwitchSurvivesRestartWithoutArmingLive() {
        val back = AutoTradeSnapshot.fromJson(snapshot(live = false, demo = true).toJson())!!
        assertFalse(back.wasRunning)
        assertTrue(back.wasDemoRunning)
    }

    @Test fun olderSnapshotsLeaveDemoOff() {
        assertEquals(false, AutoTradeSnapshot.fromJson("""{"wasRunning":true}""")!!.wasDemoRunning)
    }
}
