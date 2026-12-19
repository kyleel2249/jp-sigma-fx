package com.scalper.bot.trading

import java.time.DayOfWeek
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime

/** JP SIGMA FX strategy sessions: London and New York only. The Bitget perpetual itself trades 24/7. */
enum class TradingSession(val label: String, val zone: ZoneId, val openHour: Int, val closeHour: Int) {
    /** Retained only for persisted-data compatibility; it is never an active trading session. */
    ASIA("Asia (inactive)", ZoneId.of("Asia/Tokyo"), 9, 18),
    LONDON("London", ZoneId.of("Europe/London"), 8, 17),
    NEW_YORK("New York", ZoneId.of("America/New_York"), 8, 17)
}

data class SessionStatus(val open: List<TradingSession>, val studying: List<TradingSession>) {
    val canTrade: Boolean get() = open.isNotEmpty()
    val label: String
        get() {
            val parts = ArrayList<String>()
            if (open.isNotEmpty()) parts += "Trading: " + open.joinToString(" + ") { it.label }
            if (studying.isNotEmpty()) parts += "Studying for: " + studying.joinToString(" + ") { it.label }
            return parts.joinToString(" | ").ifEmpty { "Between London and New York sessions" }
        }
}

object SessionSchedule {
    /** Study and opportunity scanning starts this long before a session opens. */
    const val STUDY_LEAD_MS = 60 * 60 * 1000L
    private val ACTIVE_SESSIONS = listOf(TradingSession.LONDON, TradingSession.NEW_YORK)

    private fun at(s: TradingSession, day: ZonedDateTime, hour: Int): Long =
        day.toLocalDate().atTime(hour, 0).atZone(s.zone).toInstant().toEpochMilli()

    private fun weekend(local: ZonedDateTime) =
        local.dayOfWeek == DayOfWeek.SATURDAY || local.dayOfWeek == DayOfWeek.SUNDAY

    fun isOpen(s: TradingSession, nowMs: Long): Boolean {
        if (s == TradingSession.ASIA) return false
        val local = Instant.ofEpochMilli(nowMs).atZone(s.zone)
        if (weekend(local)) return false
        return nowMs >= at(s, local, s.openHour) && nowMs < at(s, local, s.closeHour)
    }

    /** Next opening strictly after [nowMs]. */
    fun nextOpen(s: TradingSession, nowMs: Long): Long {
        require(s != TradingSession.ASIA) { "Asia is not an active JP SIGMA FX session" }
        val local = Instant.ofEpochMilli(nowMs).atZone(s.zone)
        var day = local
        while (weekend(day) || at(s, day, s.openHour) <= nowMs) day = day.plusDays(1)
        return at(s, day, s.openHour)
    }

    fun status(nowMs: Long): SessionStatus = SessionStatus(
        ACTIVE_SESSIONS.filter { isOpen(it, nowMs) },
        ACTIVE_SESSIONS.filter { !isOpen(it, nowMs) && nextOpen(it, nowMs) - nowMs <= STUDY_LEAD_MS }
    )

    /** The next active London or New York opening. */
    fun upcoming(nowMs: Long): Pair<TradingSession, Long> =
        ACTIVE_SESSIONS.map { it to nextOpen(it, nowMs) }.minByOrNull { it.second }!!
}
