package com.scalper.bot.history

import java.io.ByteArrayOutputStream
import java.io.OutputStream
import java.util.zip.DeflaterOutputStream

/**
 * Minimal streaming PDF writer for plain text reports (A4, Courier). Pages are written as they fill, so long
 * histories do not have to fit in memory.
 */
object PdfTextWriter {
    const val CHARS_PER_LINE = 104
    const val LINES_PER_PAGE = 74

    /** Courier with WinAnsi covers Latin-1; common symbols used in the logs are transliterated. */
    fun sanitize(s: String): String = buildString {
        for (ch in s) {
            when (ch) {
                '\u2022', '\u00B7' -> append('*')
                '\u2013', '\u2014', '\u2212' -> append('-')
                '\u2192' -> append("->")
                '\u2018', '\u2019' -> append('\'')
                '\u201C', '\u201D' -> append('"')
                '\u2026' -> append("...")
                '\u2264' -> append("<=")
                '\u2265' -> append(">=")
                '\t' -> append("    ")
                else -> if (ch.code in 32..126 || ch.code in 160..255) append(ch) else append('?')
            }
        }
    }

    fun wrap(line: String, width: Int = CHARS_PER_LINE): List<String> =
        if (line.length <= width) listOf(line) else line.chunked(width)

    private fun deflate(data: ByteArray): ByteArray {
        val buffer = ByteArrayOutputStream(data.size / 3 + 64)
        DeflaterOutputStream(buffer).use { it.write(data) }
        return buffer.toByteArray()
    }

    /**
     * [compress] stores every page with Flate, which every PDF reader understands. A complete session package holds the
     * full logs of a session, so it is kept small this way; the default keeps the plain, greppable layout.
     */
    fun write(out: OutputStream, title: String, lines: Sequence<String>, compress: Boolean = false) {
        var position = 0L
        val offsets = HashMap<Int, Long>()
        fun raw(s: String) {
            val bytes = s.toByteArray(Charsets.ISO_8859_1)
            out.write(bytes)
            position += bytes.size
        }
        fun binary(bytes: ByteArray) {
            out.write(bytes)
            position += bytes.size
        }
        fun obj(id: Int, body: String) {
            offsets[id] = position
            raw("$id 0 obj\n$body\nendobj\n")
        }
        fun escape(s: String) = s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

        raw("%PDF-1.4\n")
        obj(1, "<< /Type /Catalog /Pages 2 0 R >>")
        obj(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>")
        val pages = ArrayList<Int>()
        var next = 4
        fun page(content: List<String>) {
            val pageId = next++
            val streamId = next++
            pages += pageId
            val body = buildString {
                append("BT /F1 8 Tf 10 TL 36 806 Td\n")
                append("(").append(escape(sanitize("$title - page ${pages.size}").take(CHARS_PER_LINE))).append(") Tj T* T*\n")
                content.forEach { append("(").append(escape(it)).append(") Tj T*\n") }
                append("ET")
            }
            obj(pageId, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents $streamId 0 R >>")
            val bytes = body.toByteArray(Charsets.ISO_8859_1)
            if (compress) {
                val packed = deflate(bytes)
                offsets[streamId] = position
                raw("$streamId 0 obj\n<< /Length ${packed.size} /Filter /FlateDecode >>\nstream\n")
                binary(packed)
                raw("\nendstream\nendobj\n")
            } else {
                obj(streamId, "<< /Length ${bytes.size} >>\nstream\n$body\nendstream")
            }
        }

        val buffer = ArrayList<String>(LINES_PER_PAGE)
        for (line in lines) {
            for (part in wrap(sanitize(line))) {
                buffer += part
                if (buffer.size == LINES_PER_PAGE) {
                    page(buffer)
                    buffer.clear()
                }
            }
        }
        if (buffer.isNotEmpty() || pages.isEmpty()) page(buffer)

        obj(2, "<< /Type /Pages /Count ${pages.size} /Kids [${pages.joinToString(" ") { "$it 0 R" }}] >>")
        val xref = position
        raw("xref\n0 $next\n0000000000 65535 f \n")
        for (id in 1 until next) raw(offsets.getValue(id).toString().padStart(10, '0') + " 00000 n \n")
        raw("trailer\n<< /Size $next /Root 1 0 R >>\nstartxref\n$xref\n%%EOF\n")
        out.flush()
    }
}
