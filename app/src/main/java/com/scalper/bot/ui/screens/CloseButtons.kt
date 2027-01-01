package com.scalper.bot.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private val CloseColours = Brush.horizontalGradient(listOf(Color(0xFFD6245C), Color(0xFFE8590C)))
private val CloseAllColours = Brush.horizontalGradient(listOf(Color(0xFF6D28D9), Color(0xFFD6245C), Color(0xFFE8590C)))
private val BusyColours = Brush.horizontalGradient(listOf(Color(0xFF4A4E57), Color(0xFF5C616B)))

/** Closes one position. Turns grey with a spinner the moment it is pressed. */
@Composable
fun CloseTradeButton(busy: Boolean, label: String, what: String, modifier: Modifier = Modifier, onClick: () -> Unit) =
    ColourButton(busy, "✕ $label", "Closing…", "Close trade $what", CloseColours, modifier, onClick)

/** Closes every listed position. */
@Composable
fun CloseAllButton(count: Int, busy: Boolean, onClick: () -> Unit) =
    ColourButton(busy, "✕ CLOSE ALL ($count)", "Closing…", "Close all $count positions", CloseAllColours, Modifier.fillMaxWidth(), onClick)

@Composable
private fun ColourButton(busy: Boolean, label: String, busyLabel: String, description: String, colours: Brush, modifier: Modifier, onClick: () -> Unit) {
    Row(
        modifier
            .heightIn(min = 44.dp)
            .clip(RoundedCornerShape(22.dp))
            .background(if (busy) BusyColours else colours)
            .clickable(enabled = !busy, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = description }
            .padding(horizontal = 16.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (busy) {
            CircularProgressIndicator(Modifier.size(14.dp), color = Color.White, strokeWidth = 2.dp)
            Spacer(Modifier.width(8.dp))
        }
        Text(if (busy) busyLabel else label, color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.Bold)
    }
}
