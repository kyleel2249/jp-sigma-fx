package com.scalper.bot

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The account (Demo or Live) may only be changed by the user's confirmed tap on the Trade screen. */
class ModeSwitchGuardTest {
    @Test fun onlyTheTradeScreenCanChangeTheAccount() {
        val root = listOf("src/main/java", "app/src/main/java").map(::File).first { it.isDirectory }
        val callers = root.walk().filter { it.extension == "kt" && it.name != "TradingModeStore.kt" }
            .filter { file -> file.readText().let { "setByUser(" in it || "TradingModeStore.set(" in it } }
            .map { it.name }.toList()
        assertEquals(listOf("TradeScreen.kt"), callers)
    }
    @Test fun executionModeIsLiveOnlyAndLegacySimulationStateIsPurged() {
        val root = listOf("src/main/java", "app/src/main/java").map(::File).first { it.isDirectory }
        val source = root.resolve("com/scalper/bot/data/TradingModeStore.kt").readText()
        assertTrue(source.contains("fun current(): String = LIVE"))
        assertTrue(source.contains("require(mode == LIVE)"))
        assertTrue(source.contains("remove(LEGACY_SIM_WALLET_KEY)"))
        assertTrue(source.contains("remove(LEGACY_SIM_BALANCE_KEY)"))
    }

    @Test fun primaryTradingScreensDoNotExposeDemoExecution() {
        val root = listOf("src/main/java", "app/src/main/java").map(::File).first { it.isDirectory }
        val screens = listOf("HomeScreen.kt", "AssetsScreen.kt", "TradeScreen.kt")
            .map { name -> root.walk().first { it.name == name }.readText() }
        screens.forEach { source ->
            assertFalse(source.contains("TradingModeStore.DEMO"))
            assertFalse(source.contains("Demo balance"))
            assertFalse(source.contains("simulated fills"))
        }
    }

}
