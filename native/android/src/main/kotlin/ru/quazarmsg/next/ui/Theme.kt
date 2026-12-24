package ru.quazarmsg.next.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import ru.quazarmsg.next.R
import ru.quazarmsg.next.ThemeChoice

/** Цвета тем «Квазар» и «Пульсар»: основа — web/src/styles/themes.css, подогнанная под утверждённый макет приложения. */
@Immutable
class QuazarColors(
    val dark: Boolean,
    val background: Color, val surface: Color, val surfaceHigh: Color, val line: Color,
    val text: Color, val muted: Color,
    val accent: Color, val accentText: Color, val selected: Color, val onSelected: Color,
    val online: Color, val onOnline: Color, val danger: Color,
    val incoming: Color, val outgoing: Brush, val outgoingText: Color, val outgoingMuted: Color, val readTick: Color,
    val button: Brush, val buttonText: Color,
    val ring: Color, val jet: Color,
)

val Quazar = QuazarColors(
    dark = true,
    background = Color(0xFF07060F), surface = Color(0xFF14111F), surfaceHigh = Color(0xFF1F1A30), line = Color(0x24C4B5FD),
    text = Color(0xFFF4F1FF), muted = Color(0xFFA79FC4),
    accent = Color(0xFFA855F7), accentText = Color(0xFFC4A1FF), selected = Color(0xFF3A2562), onSelected = Color(0xFFEBDDFF),
    online = Color(0xFF34D399), onOnline = Color(0xFF052E1F), danger = Color(0xFFF87171),
    incoming = Color(0xFF241F38), outgoing = Brush.linearGradient(listOf(Color(0xFF8A3BD8), Color(0xFF7B2CBF), Color(0xFF5A189A))),
    outgoingText = Color.White, outgoingMuted = Color(0xFFE3D0FA), readTick = Color(0xFF6EE7B7),
    button = Brush.linearGradient(listOf(Color(0xFF9A48E6), Color(0xFF7C3AED))), buttonText = Color.White,
    ring = Color(0xFFA78BFA), jet = Color(0xFF2EE59D),
)

val Pulsar = QuazarColors(
    dark = false,
    background = Color(0xFFF4F2FA), surface = Color.White, surfaceHigh = Color(0xFFEAE4F7), line = Color(0x243B2A6B),
    text = Color(0xFF1F1834), muted = Color(0xFF645C80),
    accent = Color(0xFF9333EA), accentText = Color(0xFF7C3AED), selected = Color(0xFFE0D0FC), onSelected = Color(0xFF4C1D95),
    online = Color(0xFF0B7D57), onOnline = Color.White, danger = Color(0xFFC81E1E),
    incoming = Color.White, outgoing = Brush.linearGradient(listOf(Color(0xFFF1E8FF), Color(0xFFE3D3FF))),
    outgoingText = Color(0xFF140E26), outgoingMuted = Color(0xFF65597F), readTick = Color(0xFF0B7D57),
    button = Brush.linearGradient(listOf(Color(0xFF9A5CF0), Color(0xFF7C3AED))), buttonText = Color.White,
    ring = Color(0xFF6D28D9), jet = Color(0xFF059669),
)

/** «Катапультирование» — одного цвета в обеих темах. */
val EjectYellow = Color(0xFFFFD60A)
val OnEjectYellow = Color(0xFF1A1500)

/** Onest (OFL, assets/licenses/Onest.txt): один файл на все насыщенности. */
@OptIn(ExperimentalTextApi::class)
val Onest = FontFamily(listOf(400, 500, 600, 700).map { Font(R.font.onest, FontWeight(it), variationSettings = FontVariation.Settings(FontVariation.weight(it))) })

private val Words = Typography().run {
    fun TextStyle.onest() = copy(fontFamily = Onest)
    Typography(
        displayLarge.onest(), displayMedium.onest(), displaySmall.onest(), headlineLarge.onest(), headlineMedium.onest(), headlineSmall.onest(),
        titleLarge.onest(), titleMedium.onest(), titleSmall.onest(), bodyLarge.onest(), bodyMedium.onest(), bodySmall.onest(),
        labelLarge.onest(), labelMedium.onest(), labelSmall.onest(),
    )
}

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
        outline = c.muted, outlineVariant = c.line, error = c.danger, secondary = c.accentText,
        surfaceVariant = c.surface, surfaceTint = c.surface,
    )
    MaterialTheme(colorScheme = scheme, typography = Words) {
        CompositionLocalProvider(LocalQuazar provides c, LocalContentColor provides c.text, LocalTextStyle provides TextStyle(fontFamily = Onest, fontSize = 16.sp), content = content)
    }
}
