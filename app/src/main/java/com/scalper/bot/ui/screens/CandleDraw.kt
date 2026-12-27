package com.scalper.bot.ui.screens

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.drawscope.DrawScope
import com.scalper.bot.trading.CandleBuckets
import com.scalper.bot.ui.theme.BearRed
import com.scalper.bot.ui.theme.BullCyan

/** Candlesticks across the full width; [yOf] maps a value to a pixel height. */
internal fun DrawScope.drawCandles(candles: List<CandleBuckets.Ohlc>, yOf: (Double) -> Float) {
    if (candles.isEmpty()) return
    val slot = size.width / candles.size
    val body = (slot * 0.68f).coerceIn(1f, 16f)
    candles.forEachIndexed { i, c ->
        val x = i * slot + slot / 2f
        val color = if (c.rising) BullCyan else BearRed
        drawLine(color, Offset(x, yOf(c.high)), Offset(x, yOf(c.low)), 1.6f)
        val top = yOf(maxOf(c.open, c.close))
        val bottom = yOf(minOf(c.open, c.close))
        drawRect(color, Offset(x - body / 2f, top), Size(body, (bottom - top).coerceAtLeast(2f)))
    }
}
