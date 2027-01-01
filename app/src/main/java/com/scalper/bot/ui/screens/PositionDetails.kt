package com.scalper.bot.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Locale

/** One labelled figure of a position, with the colour its value is shown in. */
internal data class Figure(val label: String, val value: String, val color: Color)

internal object FigureColors {
    val profit = Color(0xFF34E5A8)
    val loss = Color(0xFFFF7A8A)
    val entry = Color(0xFF5CC8FF)
    val price = Color(0xFFFFFFFF)
    val size = Color(0xFFB9A6FF)
    val margin = Color(0xFFFF8AD8)
    val cost = Color(0xFFFFA45C)
    val warn = Color(0xFFFFC94D)
    val none = Color(0xFF8FA8D8)
    fun signedValue(v: Double?) = if (v == null) none else if (v >= 0.0) profit else loss
}

internal fun figurePrice(v: Double?) = v?.let { String.format(Locale.US, "%.5f", it) } ?: "—"
internal fun figureUsd(v: Double?) = v?.let { String.format(Locale.US, "%.4f USDT", it) } ?: "—"
internal fun figureSigned(v: Double?) = v?.let { String.format(Locale.US, "%+.4f USDT", it) } ?: "—"
internal fun figureQty(v: Double) = String.format(Locale.US, "%.4f", v)
internal fun figureLeverage(v: Double?) = v?.let { if (it % 1.0 == 0.0) "${it.toInt()}x" else String.format(Locale.US, "%.2fx", it) } ?: "—"
/** Net result as a share of the margin. */
internal fun figureRoe(net: Double?, margin: Double?) =
    if (net == null || margin == null || margin <= 0.0) "—" else String.format(Locale.US, "%+.2f%%", net / margin * 100.0)

/** Two columns of colour-coded figures. */
@Composable
internal fun PositionFigures(figures: List<Figure>) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        figures.chunked(2).forEach { pair ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                pair.forEach { figure ->
                    Column(
                        Modifier.weight(1f).clip(RoundedCornerShape(8.dp)).background(figure.color.copy(alpha = 0.10f))
                            .padding(horizontal = 8.dp, vertical = 5.dp).semantics(mergeDescendants = true) {}
                    ) {
                        Text(figure.label, color = FigureColors.none, fontSize = 9.sp)
                        Text(figure.value, color = figure.color, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                    }
                }
                if (pair.size == 1) Spacer(Modifier.weight(1f))
            }
        }
    }
}
