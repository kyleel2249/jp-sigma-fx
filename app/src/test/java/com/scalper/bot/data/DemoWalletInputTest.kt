package com.scalper.bot.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DemoWalletInputTest {
    @Test fun acceptsPlainAndGroupedAmounts() {
        assertEquals(2500.0, DemoWalletInput.parse("2,500")!!, 0.0)
        assertEquals(2500.75, DemoWalletInput.parse(" 2500.75 ")!!, 0.0)
        assertEquals(1.0, DemoWalletInput.parse("1")!!, 0.0)
    }

    @Test fun rejectsEverythingElse() {
        listOf("", "0", "0.5", "-10", "1e6", "NaN", "Infinity", "12abc", "2000000000").forEach {
            assertNull(it, DemoWalletInput.parse(it))
        }
    }

    @Test fun everyPresetIsValidAndResetUsesTheServerAction() {
        DemoWalletInput.PRESETS.forEach { assertEquals(it, DemoWalletInput.parse(DemoWalletInput.text(it))!!, 0.0) }
        assertEquals("reset", DemoWalletEdit.RESET.action)
    }

    @Test fun marginRefusalNamesTheMinimum() {
        assertTrue(DemoWalletInput.failure("demo_amount_below_reserved_margin", 422, 100.0).contains("100.00"))
    }
}
