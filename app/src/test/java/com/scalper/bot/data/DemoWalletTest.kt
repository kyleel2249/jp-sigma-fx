package com.scalper.bot.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DemoWalletTest {
    private fun balanced(w: DemoWallet) = assertEquals(w.balanceUsd, w.depositedUsd - w.withdrawnUsd + w.realizedUsd + w.writtenOffUsd, 1e-6)

    @Test fun refillAddsMoneyWithoutLookingLikeProfit() {
        val w = DemoWallet().realize(-400.0).refill(500.0, 1L)
        assertEquals(1100.0, w.balanceUsd, 1e-9)
        assertEquals(-400.0, w.realizedUsd, 1e-9)
        assertEquals(1500.0, w.depositedUsd, 1e-9)
        assertEquals(DemoEntryKind.REFILL, w.entries.first().kind)
        balanced(w)
    }

    @Test fun lossNeverTakesBalanceBelowZeroAndRefillRevivesIt() {
        val w = DemoWallet().realize(-1200.0)
        assertEquals(0.0, w.balanceUsd, 1e-9)
        assertEquals(200.0, w.writtenOffUsd, 1e-9)
        assertEquals(100.0, w.refill(100.0, 1L).balanceUsd, 1e-9)
        balanced(w.refill(100.0, 1L))
    }

    @Test fun badRefillsAreRefused() {
        val w = DemoWallet()
        listOf(0.0, -5.0, 0.5, Double.NaN, Double.POSITIVE_INFINITY, DemoWallet.MAX_REFILL_USD + 1).forEach { assertNotNull(w.refillRefusal(it)) }
        assertNull(w.refillRefusal(250.0))
    }

    @Test fun marginBehindOpenTradesCannotBeWithdrawn() {
        val w = DemoWallet()
        assertNotNull(w.withdrawRefusal(500.0, 600.0))
        val after = w.withdraw(400.0, 600.0, 1L)
        assertEquals(600.0, after.balanceUsd, 1e-9)
        balanced(after)
    }

    @Test fun autoRefillOnlyWhenOnAndShort() {
        val empty = DemoWallet().realize(-1000.0)
        assertNull(empty.autoRefillAmount(50.0, 0.0))
        val on = empty.withAuto(AutoRefill(true, 300.0))
        assertEquals(300.0, on.autoRefillAmount(50.0, 0.0)!!, 1e-9)
        assertEquals(800.0, on.autoRefillAmount(800.0, 0.0)!!, 1e-9)
        assertNull(DemoWallet().withAuto(AutoRefill(true)).autoRefillAmount(50.0, 0.0))
    }

    @Test fun autoRefillCoversMarginAlreadyInUse() {
        val w = DemoWallet(balanceUsd = 100.0, auto = AutoRefill(true, 200.0))
        val added = w.autoRefillAmount(50.0, 150.0)!!
        assertEquals(200.0, w.refill(added, 1L, DemoEntryKind.AUTO_REFILL).availableUsd(150.0), 1e-9)
    }

    @Test fun resetKeepsSettingsAndHistory() {
        val w = DemoWallet().withAuto(AutoRefill(true, 250.0)).refill(10.0, 1L).realize(-30.0).reset(2L)
        assertEquals(DemoWallet.START_USD, w.balanceUsd, 1e-9)
        assertEquals(0.0, w.realizedUsd, 1e-9)
        assertTrue(w.auto.enabled)
        assertEquals(2, w.entries.size)
    }

    @Test fun savedWalletReadsBackAndOldBalanceCarriesOver() {
        val w = DemoWallet().withAuto(AutoRefill(true, 750.0)).refill(25.0, 5L).realize(3.5)
        assertEquals(w, DemoWallet.decode(w.encode()))
        assertNull(DemoWallet.decode("not json"))
        val old = DemoWallet.fromLegacy(820.0)
        assertEquals(820.0, old.balanceUsd, 1e-9)
        balanced(old)
    }

    @Test fun historyIsBounded() {
        var w = DemoWallet()
        repeat(DemoWallet.MAX_ENTRIES + 20) { w = w.refill(1.0, it.toLong()) }
        assertEquals(DemoWallet.MAX_ENTRIES, w.entries.size)
    }
}
