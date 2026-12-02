package com.scalper.bot

import com.scalper.bot.data.VaultField
import com.scalper.bot.data.VaultFormat
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VaultFormatTest {
    private val goodKey = "AbCdEf1234567890"
    private val goodSecret = "s3cr3tValue-XYZ"

    @Test fun normalizesVenueNames() {
        assertEquals("bitget", VaultFormat.normalizeVenue(" Bitget "))
        assertEquals("mt5", VaultFormat.normalizeVenue("MT5"))
        assertEquals("MT5", VaultFormat.displayName("mt5"))
    }

    @Test fun masksAllButLastFour() {
        assertEquals("••••7890", VaultFormat.mask(goodKey))
        assertEquals("••••", VaultFormat.mask("abcd"))
        assertEquals("••••", VaultFormat.mask(""))
    }

    @Test fun bybitNeedsOnlyKeyAndSecret() {
        assertNull(VaultFormat.validate("Bybit", goodKey, goodSecret, ""))
    }

    @Test fun bitgetRequiresPassphrase() {
        val p = VaultFormat.validate("Bitget", goodKey, goodSecret, "  ")
        assertNotNull(p)
        assertEquals(VaultField.EXTRA, p!!.field)
        assertNull(VaultFormat.validate("Bitget", goodKey, goodSecret, "myPassphrase1"))
    }

    @Test fun blankKeyAndSecretAreRejectedWithTheirField() {
        assertEquals(VaultField.KEY, VaultFormat.validate("Bybit", " ", goodSecret, "")!!.field)
        assertEquals(VaultField.SECRET, VaultFormat.validate("Bybit", goodKey, "\n", "")!!.field)
    }

    @Test fun exchangeKeysWithInnerWhitespaceAreRejected() {
        assertEquals(VaultField.KEY, VaultFormat.validate("Bybit", "abc def", goodSecret, "")!!.field)
        assertEquals(VaultField.SECRET, VaultFormat.validate("Bybit", goodKey, "abc\ndef", "")!!.field)
    }

    @Test fun surroundingWhitespaceFromPastingIsTolerated() {
        assertNull(VaultFormat.validate("Bybit", "  $goodKey\n", "\t$goodSecret ", ""))
    }

    @Test fun mt5PasswordMayContainSpaces() {
        assertNull(VaultFormat.validate("MT5", "12345678", "pass word 1", "wss://bridge.example.com/mt5"))
    }

    @Test fun mt5BridgeMustBeSecureAndComplete() {
        assertEquals(VaultField.EXTRA, VaultFormat.validate("MT5", "12345678", goodSecret, "")!!.field)
        assertEquals(VaultField.EXTRA, VaultFormat.validate("MT5", "12345678", goodSecret, "ws://bridge.example.com")!!.field)
        assertEquals(VaultField.EXTRA, VaultFormat.validate("MT5", "12345678", goodSecret, "http://bridge.example.com")!!.field)
        assertEquals(VaultField.EXTRA, VaultFormat.validate("MT5", "12345678", goodSecret, "wss://")!!.field)
        assertEquals(VaultField.EXTRA, VaultFormat.validate("MT5", "12345678", goodSecret, "bridge.example.com")!!.field)
        assertNull(VaultFormat.validate("MT5", "12345678", goodSecret, "WSS://bridge.example.com/mt5"))
        assertNull(VaultFormat.validate("MT5", "12345678", goodSecret, "https://bridge.example.com"))
    }

    @Test fun unknownVenueIsRejected() {
        assertNotNull(VaultFormat.validate("Binance", goodKey, goodSecret, ""))
    }

    @Test fun oversizedInputIsRejected() {
        assertNotNull(VaultFormat.validate("Bybit", "a".repeat(300), goodSecret, ""))
        assertNotNull(VaultFormat.validate("Bybit", goodKey, "a".repeat(600), ""))
    }

    @Test fun labelsMatchVenue() {
        assertEquals("MT5 Login ID", VaultFormat.labels("MT5").first)
        assertEquals("Bitget Passphrase", VaultFormat.labels("Bitget").third)
        assertNull(VaultFormat.labels("Bybit").third)
        assertTrue(VaultFormat.VENUES.containsAll(listOf("Bitget", "Bybit", "MT5")))
    }
}
