package com.scalper.bot

import com.scalper.bot.history.BundleSources
import com.scalper.bot.history.EventType
import com.scalper.bot.history.JournalEvent
import com.scalper.bot.history.LogLine
import com.scalper.bot.history.ModeTimeline
import com.scalper.bot.history.PdfTextWriter
import com.scalper.bot.history.SessionBundle
import com.scalper.bot.history.SessionReport
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.time.Instant
import java.time.ZoneOffset
import java.util.zip.InflaterInputStream

/** The one-PDF session package: Demo and Live stay apart, and the compressed PDF is a valid, readable file. */
class SessionBundleTest {
    private fun ms(iso: String) = Instant.parse(iso).toEpochMilli()
    private val switchAt = ms("2026-12-03T04:00:00Z")
    private val switchEvent = JournalEvent(switchAt, EventType.ACTIVITY, "MARKET", ModeTimeline.summary("demo", "live"))

    @Test fun timelineKnowsWhichAccountWasSelected() {
        val timeline = ModeTimeline(listOf(switchEvent), "live")
        assertEquals("DEMO", timeline.at(switchAt - 1))
        assertEquals("LIVE", timeline.at(switchAt))
        assertEquals("LIVE", ModeTimeline(emptyList(), "live").at(0L))
        assertEquals(1, timeline.between(switchAt - 10, switchAt + 10).size)
    }

    @Test fun packageTagsLogsWithTheAccountAndListsTheSwitch() {
        val window = SessionReport.ended(ms("2026-12-03T08:00:00Z"), ms("2026-12-03T09:00:00Z")).single()
        val sources = BundleSources(
            journal = emptyList(), events = listOf(switchEvent), modeSwitches = listOf(switchEvent), orders = emptyList(),
            desk = emptyList(), departments = emptyList(), openPositions = emptyList(),
            logs = { sequenceOf(LogLine(switchAt - 1000, "before"), LogLine(switchAt + 1000, "after")) },
            modeNow = "live"
        )
        val text = SessionBundle.lines(window, window.startMs, ZoneOffset.UTC, sources, ms("2026-12-03T09:05:00Z")).joinToString("\n")
        assertTrue(text.contains("[DEMO] 2026-12-03 03:59:59"))
        assertTrue(text.contains("[LIVE] 2026-12-03 04:00:01"))
        assertTrue(text.contains("MODE SWITCHES DURING THE SESSION (1)"))
        assertTrue(text.contains("DEMO -> LIVE"))
    }

    @Test fun aSourceThatFailsLeavesAVisibleNoteAndTheRestOfThePackage() {
        val window = SessionReport.ended(ms("2026-12-03T08:00:00Z"), ms("2026-12-03T09:00:00Z")).single()
        val sources = BundleSources(
            journal = emptyList(), events = emptyList(), modeSwitches = emptyList(), orders = emptyList(),
            desk = emptyList(), departments = emptyList(), openPositions = emptyList(),
            logs = { error("disk unavailable") }, modeNow = "demo"
        )
        val text = SessionBundle.lines(window, window.startMs, ZoneOffset.UTC, sources, ms("2026-12-03T09:05:00Z")).joinToString("\n")
        assertTrue(text.contains("could not be read completely: disk unavailable"))
        assertTrue(text.contains("END OF SESSION PACKAGE"))
    }

    @Test fun compressedPdfKeepsValidOffsetsAndInflatesToTheText() {
        val out = ByteArrayOutputStream()
        PdfTextWriter.write(out, "T", (1..200).asSequence().map { "row $it" }, compress = true)
        val bytes = out.toByteArray()
        val pdf = String(bytes, Charsets.ISO_8859_1)
        assertTrue(pdf.contains("/Count 3"))
        assertTrue(pdf.contains("/FlateDecode"))
        val xref = pdf.substringAfter("startxref\n").substringBefore("\n").toInt()
        assertTrue(pdf.substring(xref).startsWith("xref"))
        pdf.substring(xref).lines().drop(3).takeWhile { it.endsWith("n ") }.forEachIndexed { i, line ->
            assertTrue(pdf.substring(line.take(10).toInt()).startsWith("${i + 1} 0 obj"))
        }
        val start = pdf.indexOf("stream\n") + "stream\n".length
        val end = pdf.indexOf("\nendstream", start)
        val inflated = InflaterInputStream(ByteArrayInputStream(bytes, start, end - start)).readBytes().toString(Charsets.ISO_8859_1)
        assertTrue(inflated.contains("(row 1) Tj"))
    }

    @Test fun anOrderIsOnlySentForTheAccountThatIsSelected() {
        assertNull(com.scalper.bot.data.ExecutionRepository.accountMismatch("live", "live"))
        assertNull(com.scalper.bot.data.ExecutionRepository.accountMismatch("demo", "demo"))
        assertTrue(com.scalper.bot.data.ExecutionRepository.accountMismatch("live", "demo")!!.contains("Nothing was sent"))
        assertTrue(com.scalper.bot.data.ExecutionRepository.accountMismatch("demo", "live")!!.contains("LIVE is selected now"))
    }
}
