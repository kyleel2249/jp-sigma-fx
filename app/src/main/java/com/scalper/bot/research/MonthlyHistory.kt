package com.scalper.bot.research

import java.time.YearMonth

/** One month of an averaged price series. */
data class MonthlyPoint(val month: YearMonth, val average: Double)

/**
 * GBP/USD monthly AVERAGES of daily noon New York rates (US Federal Reserve series EXUSUK), January 1971 onwards.
 * They are not GBPUSDT candles: there is no open, high, low or close, so no intraday strategy can be tested on them.
 * To add newer months, append `yyyy-MM,value` rows to the resource file; months after [MonthlyResearch.FROZEN_AT]
 * are scored as forward test.
 */
object MonthlyHistory {
    const val RESOURCE = "history/gbpusd_monthly_avg.csv"

    /** Strict: a gap, duplicate, unordered or non-positive value would silently corrupt every result, so it is refused. */
    fun parse(text: String): List<MonthlyPoint> {
        val rows = text.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.toList()
        require(rows.isNotEmpty() && rows.first() == "month,average") { "expected header month,average" }
        val points = rows.drop(1).map { row ->
            val parts = row.split(',')
            require(parts.size == 2) { "malformed row: $row" }
            val value = parts[1].toDouble()
            require(value.isFinite() && value > 0.0) { "bad value: $row" }
            MonthlyPoint(YearMonth.parse(parts[0]), value)
        }
        points.zipWithNext().forEach { (a, b) -> require(a.month.plusMonths(1) == b.month) { "months must be consecutive: ${a.month} then ${b.month}" } }
        return points
    }

    fun load(): List<MonthlyPoint> {
        val stream = requireNotNull(MonthlyHistory::class.java.classLoader?.getResourceAsStream(RESOURCE)) { "missing $RESOURCE" }
        return parse(stream.bufferedReader().use { it.readText() })
    }
}
