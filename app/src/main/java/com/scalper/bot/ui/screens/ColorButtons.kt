package com.scalper.bot.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.RowScope
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.unit.dp

/** What a button does, shown by the colour of its label. */
internal enum class Tone(val label: Color, val fill: Color) {
    GO(Color(0xFF34E5A8), Color(0xFF0B3D2E)),
    DANGER(Color(0xFFFF7A8A), Color(0xFF4A1620)),
    EDIT(Color(0xFFFFC94D), Color(0xFF45340A)),
    INFO(Color(0xFF5CC8FF), Color(0xFF0C324A)),
    SHARE(Color(0xFFFF8AD8), Color(0xFF441237)),
    PLAIN(Color(0xFFB9A6FF), Color(0xFF2A2152))
}

/** Label colour of an unselected option, so it still reads differently from the selected one. */
internal val LabelIdle = Color(0xFF8FA8D8)
private val DisabledLabel = Color(0xFF7A808C)
private val DisabledFill = Color(0xFF25272C)

@Composable
internal fun ColorButton(
    tone: Tone, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true,
    shape: Shape = ButtonDefaults.shape, contentPadding: PaddingValues = ButtonDefaults.ContentPadding,
    content: @Composable RowScope.() -> Unit
) = Button(
    onClick = onClick, modifier = modifier, enabled = enabled, shape = shape, contentPadding = contentPadding,
    colors = ButtonDefaults.buttonColors(containerColor = tone.fill, contentColor = tone.label,
        disabledContainerColor = DisabledFill, disabledContentColor = DisabledLabel),
    content = content
)

@Composable
internal fun ColorTextButton(
    tone: Tone, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true,
    contentPadding: PaddingValues = ButtonDefaults.TextButtonContentPadding,
    content: @Composable RowScope.() -> Unit
) = TextButton(
    onClick = onClick, modifier = modifier, enabled = enabled, contentPadding = contentPadding,
    colors = ButtonDefaults.textButtonColors(contentColor = tone.label, disabledContentColor = DisabledLabel),
    content = content
)

@Composable
internal fun ColorOutlinedButton(
    tone: Tone, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true,
    content: @Composable RowScope.() -> Unit
) = OutlinedButton(
    onClick = onClick, modifier = modifier, enabled = enabled,
    border = BorderStroke(1.dp, if (enabled) tone.label else DisabledFill),
    colors = ButtonDefaults.outlinedButtonColors(contentColor = tone.label, disabledContentColor = DisabledLabel),
    content = content
)
