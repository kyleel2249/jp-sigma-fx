package com.scalper.bot.trading

import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId

/**
 * The interbank FX week, in New York time: opens Sunday 17:00 and closes Friday 17:00. Bitget's FX perpetuals keep trading
 * outside it on thin books, so automated entries stop while the underlying market is shut and around the daily rollover.
 */
object FxMarketHours {
    private val NEW_YORK = ZoneId.of("America/New_York")
    private val ROLLOVER = LocalTime.of(17, 0)
    private val ROLLOVER_FROM = LocalTime.of(16, 45)
    private val ROLLOVER_TO = LocalTime.of(17, 15)

    /**
     * Christmas Day or New Year's Day interbank closure: from 17:00 New York the evening before to 17:00 New York that
     * day (the same rule as backend fx-market-hours.js).
     */
    fun isHoliday(nowMs: Long): Boolean {
        val t = Instant.ofEpochMilli(nowMs).atZone(NEW_YORK)
        // Trading day = the New York date that starts at 17:00 the evening before.
        val tradingDay = if (t.toLocalTime().isBefore(ROLLOVER)) t.toLocalDate() else t.toLocalDate().plusDays(1)
        return (tradingDay.monthValue == 12 && tradingDay.dayOfMonth == 25) || (tradingDay.monthValue == 1 && tradingDay.dayOfMonth == 1)
    }

    fun isOpen(nowMs: Long): Boolean {
        if (isHoliday(nowMs)) return false
        val t = Instant.ofEpochMilli(nowMs).atZone(NEW_YORK)
        return when (t.dayOfWeek) {
            DayOfWeek.SATURDAY -> false
            DayOfWeek.SUNDAY -> !t.toLocalTime().isBefore(ROLLOVER)
            DayOfWeek.FRIDAY -> t.toLocalTime().isBefore(ROLLOVER)
            else -> true
        }
    }

    fun isRollover(nowMs: Long): Boolean {
        val t = Instant.ofEpochMilli(nowMs).atZone(NEW_YORK).toLocalTime()
        return !t.isBefore(ROLLOVER_FROM) && t.isBefore(ROLLOVER_TO)
    }

    /** Why a new automated entry must wait, or null. */
    fun refusal(nowMs: Long): String? = when {
        isHoliday(nowMs) -> "The FX market is closed for Christmas or New Year; automated entries wait for 17:00 New York."
        !isOpen(nowMs) -> "The FX market is closed for the weekend; automated entries wait for Sunday 17:00 New York."
        isRollover(nowMs) -> "Daily FX rollover (16:45-17:15 New York): spreads widen, so automated entries wait."
        else -> null
    }
}
