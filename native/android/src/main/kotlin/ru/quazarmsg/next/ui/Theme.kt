package ru.quazarmsg.next.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.sp
import ru.quazarmsg.next.ThemeChoice

/** Цвета тем сайта (web/src/styles/themes.css). */
@Immutable
class QuazarColors(
    val dark: Boolean,
    val background: Color, val surface: Color, val line: Color,
    val text: Color, val muted: Color, val dim: Color,
    val accent: Color, val accentText: Color, val online: Color, val danger: Color,
    val incoming: Color, val outgoing: Brush, val outgoingText: Color, val outgoingMuted: Color,
    val button: Brush, val buttonText: Color,
    val ring: Color, val jet: Color,
)

val Quazar = QuazarColors(
    dark = true,
    background = Color(0xFF07060F), surface = Color(0xFF14111F), line = Color(0x1FC4B5FD),
    text = Color(0xFFF4F1FF), muted = Color(0xFF9B93B8), dim = Color(0xFF857CA3),
    accent = Color(0xFFA855F7), accentText = Color(0xFFC4A1FF), online = Color(0xFF34D399), danger = Color(0xFFF87171),
    incoming = Color(0xF0241F38), outgoing = Brush.linearGradient(listOf(Color(0xFF8A3BD8), Color(0xFF7B2CBF), Color(0xFF5A189A))),
    outgoingText = Color.White, outgoingMuted = Color(0xFFE3D0FA),
    button = Brush.linearGradient(listOf(Color(0xFF9A48E6), Color(0xFF7C3AED))), buttonText = Color.White,
    ring = Color(0xFFA78BFA), jet = Color(0xFF2EE59D),
)

val Pulsar = QuazarColors(
    dark = false,
    background = Color(0xFFF4F2FA), surface = Color.White, line = Color(0x1F3B2A6B),
    text = Color(0xFF1F1834), muted = Color(0xFF6A6285), dim = Color(0xFF766E90),
    accent = Color(0xFF9333EA), accentText = Color(0xFF7C3AED), online = Color(0xFF0E9F6E), danger = Color(0xFFDC2626),
    incoming = Color.White, outgoing = Brush.linearGradient(listOf(Color(0xFFF1E8FF), Color(0xFFE3D3FF))),
    outgoingText = Color(0xFF140E26), outgoingMuted = Color(0xFF65597F),
    button = Brush.linearGradient(listOf(Color(0xFF9A5CF0), Color(0xFF7C3AED))), buttonText = Color.White,
    ring = Color(0xFF6D28D9), jet = Color(0xFF059669),
)

val LocalQuazar = staticCompositionLocalOf { Quazar }
val colors: QuazarColors @Composable get() = LocalQuazar.current

@Composable
fun isDark(choice: ThemeChoice): Boolean = when (choice) {
    ThemeChoice.System -> isSystemInDarkTheme()
    ThemeChoice.Dark -> true
    ThemeChoice.Light -> false
}

@Composable
fun QuazarTheme(dark: Boolean, content: @Composable () -> Unit) {
    val c = if (dark) Quazar else Pulsar
    val scheme = (if (dark) darkColorScheme() else lightColorScheme()).copy(
        primary = c.accent, onPrimary = Color.White, background = c.background, onBackground = c.text,
        surface = c.surface, onSurface = c.text, onSurfaceVariant = c.muted, surfaceContainerLow = c.surface,
        surfaceContainer = c.surface, surfaceContainerHigh = c.surface, surfaceContainerHighest = c.surface,
        outline = c.dim, outlineVariant = c.line, error = c.danger, secondary = c.accentText,
        surfaceVariant = c.surface, surfaceTint = c.surface,
    )
    MaterialTheme(colorScheme = scheme) {
        CompositionLocalProvider(LocalQuazar provides c, LocalContentColor provides c.text, LocalTextStyle provides TextStyle(fontSize = 16.sp), content = content)
    }
}
