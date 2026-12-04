package com.scalper.bot.trading

import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime

/** London and New York are execution sessions. Asia remains an observation-only historical label. */
enum class TradingSession(val label: String, val zone: ZoneId, val openHour: Int, val closeHour: Int) {
    ASIA("Asia", ZoneId.of("Asia/Tokyo"), 9, 18),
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
            return parts.joinToString(" | ").ifEmpty { "Between sessions" }
        }
}

object SessionSchedule {
    /** Study and opportunity scanning starts this long before a session opens. */
    const val STUDY_LEAD_MS = 60 * 60 * 1000L

    private fun at(s: TradingSession, day: ZonedDateTime, hour: Int): Long =
        day.toLocalDate().atTime(hour, 0).atZone(s.zone).toInstant().toEpochMilli()

    fun isOpen(s: TradingSession, nowMs: Long): Boolean {
        if (s == TradingSession.ASIA) return false
        val local = Instant.ofEpochMilli(nowMs).atZone(s.zone)
        return nowMs >= at(s, local, s.openHour) && nowMs < at(s, local, s.closeHour)
    }

    /** Next opening strictly after [nowMs]. */
    fun nextOpen(s: TradingSession, nowMs: Long): Long {
        val local = Instant.ofEpochMilli(nowMs).atZone(s.zone)
        val today = at(s, local, s.openHour)
        return if (today > nowMs) today else at(s, local.plusDays(1), s.openHour)
    }

    fun status(nowMs: Long): SessionStatus {
        val all = listOf(TradingSession.LONDON, TradingSession.NEW_YORK)
        return SessionStatus(
            all.filter { isOpen(it, nowMs) },
            all.filter { !isOpen(it, nowMs) && nextOpen(it, nowMs) - nowMs <= STUDY_LEAD_MS }
        )
    }

    /** The session that opens soonest and its opening time. */
    fun upcoming(nowMs: Long): Pair<TradingSession, Long> =
        listOf(TradingSession.LONDON, TradingSession.NEW_YORK).map { it to nextOpen(it, nowMs) }.minByOrNull { it.second }!!
}
