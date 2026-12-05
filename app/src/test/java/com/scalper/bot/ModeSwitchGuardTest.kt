package com.scalper.bot

import org.junit.Assert.assertEquals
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
}
