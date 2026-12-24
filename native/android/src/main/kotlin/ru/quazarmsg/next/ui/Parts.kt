package ru.quazarmsg.next.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ru.quazarmsg.core.chat.ImageRef
import ru.quazarmsg.next.Picture

/** Откуда экраны берут картинки; в проверках экранов подменяется. */
interface PictureSource {
    fun cachedAvatar(path: String): ImageBitmap?
    suspend fun avatar(path: String): Picture
    fun cachedPhoto(ref: ImageRef, side: Int): ImageBitmap?
    suspend fun photo(chatId: String, ref: ImageRef, side: Int): Picture

    object None : PictureSource {
        override fun cachedAvatar(path: String): ImageBitmap? = null
        override suspend fun avatar(path: String): Picture = Picture.Gone
        override fun cachedPhoto(ref: ImageRef, side: Int): ImageBitmap? = null
        override suspend fun photo(chatId: String, ref: ImageRef, side: Int): Picture = Picture.Gone
    }
}

val LocalPictures = staticCompositionLocalOf<PictureSource> { PictureSource.None }

/** Знак «Q-джет», как web/src/components/brand/QuazarMark.tsx. */
@Composable
fun QuazarMark(size: Dp, modifier: Modifier = Modifier) {
    val ring = colors.ring
    val jet = colors.jet
    Canvas(modifier.size(size)) {
        val k = this.size.width / 60f
        drawCircle(ring, 18 * k, Offset(30 * k, 30 * k), style = Stroke(5 * k))
        drawLine(jet, Offset(37 * k, 37 * k), Offset(50.1f * k, 50.1f * k), 5 * k, StrokeCap.Round)
        drawCircle(jet, 4.5f * k, Offset(30 * k, 30 * k))
    }
}

private val AVATARS = listOf(
    0xFF7C3AED to 0xFFA855F7, 0xFF2563EB to 0xFF38BDF8, 0xFF0F766E to 0xFF34D399, 0xFFB45309 to 0xFFF59E0B,
    0xFFBE185D to 0xFFF472B6, 0xFF4338CA to 0xFF818CF8,
).map { (from, to) -> Brush.linearGradient(listOf(Color(from), Color(to))) }

fun initials(name: String): String {
    val words = name.trim().split(Regex("\\s+")).filter { it.isNotEmpty() && it[0].isLetterOrDigit() }
    return when (words.size) { 0 -> "?"; 1 -> words[0].take(2); else -> "${words[0][0]}${words[1][0]}" }.uppercase()
}

@Composable
fun Avatar(name: String, id: String, path: String?, size: Dp, modifier: Modifier = Modifier, icon: ImageVector? = null, online: Boolean = false) {
    val pictures = LocalPictures.current
    var image by remember(path) { mutableStateOf(path?.let(pictures::cachedAvatar)) }
    LaunchedEffect(path) { if (path != null && image == null) image = (pictures.avatar(path) as? Picture.Ready)?.image }
    Box(modifier.size(size)) {
        Box(Modifier.fillMaxSize().clip(CircleShape).background(AVATARS[(id.hashCode() and Int.MAX_VALUE) % AVATARS.size]), Alignment.Center) {
            val picture = image
            when {
                picture != null -> Image(picture, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                icon != null -> Icon(icon, null, Modifier.size(size * 0.5f), Color.White)
                else -> Text(initials(name), color = Color.White, fontWeight = FontWeight.SemiBold, fontSize = (size.value * 0.36f).sp)
            }
        }
        if (online) Box(Modifier.align(Alignment.BottomEnd).size(size * 0.28f).background(colors.background, CircleShape).padding(2.dp).background(colors.online, CircleShape))
    }
}

@Composable
fun MainButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, busy: Boolean = false) {
    val active = enabled && !busy
    Box(
        modifier.fillMaxWidth().heightIn(min = 52.dp).alpha(if (enabled) 1f else 0.45f).clip(RoundedCornerShape(16.dp)).background(colors.button)
            .clickable(active, role = Role.Button, onClick = onClick).padding(horizontal = 16.dp, vertical = 12.dp),
        Alignment.Center,
    ) {
        if (busy) CircularProgressIndicator(Modifier.size(22.dp), colors.buttonText, 2.dp)
        else Text(text, color = colors.buttonText, fontWeight = FontWeight.SemiBold, fontSize = 16.sp, textAlign = TextAlign.Center)
    }
}

@Composable
fun SecondButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, danger: Boolean = false, icon: (@Composable () -> Unit)? = null) {
    val shape = RoundedCornerShape(16.dp)
    Box(
        modifier.fillMaxWidth().heightIn(min = 52.dp).alpha(if (enabled) 1f else 0.45f).clip(shape).background(colors.surface).border(1.dp, colors.line, shape)
            .clickable(enabled, role = Role.Button, onClick = onClick).padding(horizontal = 16.dp, vertical = 12.dp),
        Alignment.Center,
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            icon?.invoke()
            Text(text, color = if (danger) colors.danger else colors.text, fontWeight = FontWeight.Medium, fontSize = 16.sp, textAlign = TextAlign.Center)
        }
    }
}

@Composable
fun LinkButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) =
    TextButton(onClick, modifier.heightIn(min = 48.dp), enabled) { Text(text, color = if (enabled) colors.accentText else colors.dim, fontSize = 15.sp) }

@Composable
fun Hint(text: String, modifier: Modifier = Modifier, center: Boolean = false, color: Color = colors.muted) =
    Text(text, modifier, color = color, fontSize = 14.sp, lineHeight = 20.sp, textAlign = if (center) TextAlign.Center else TextAlign.Start)

@Composable
fun Field(
    value: String, onChange: (String) -> Unit, label: String, modifier: Modifier = Modifier, enabled: Boolean = true, error: String? = null,
    keyboard: KeyboardOptions = KeyboardOptions.Default, actions: KeyboardActions = KeyboardActions.Default,
    visual: VisualTransformation = VisualTransformation.None, placeholder: String? = null, style: TextStyle = TextStyle(fontSize = 17.sp),
    trailing: (@Composable () -> Unit)? = null,
) = OutlinedTextField(
    value, onChange, modifier.fillMaxWidth(), enabled = enabled, singleLine = true, label = { Text(label) },
    placeholder = placeholder?.let { { Text(it, color = colors.dim) } }, isError = error != null,
    supportingText = error?.let { { Text(it, fontSize = 13.sp) } }, keyboardOptions = keyboard, keyboardActions = actions,
    visualTransformation = visual, textStyle = style, shape = RoundedCornerShape(16.dp), trailingIcon = trailing,
    colors = OutlinedTextFieldDefaults.colors(
        focusedContainerColor = colors.surface, unfocusedContainerColor = colors.surface, disabledContainerColor = colors.surface,
        errorContainerColor = colors.surface, unfocusedBorderColor = colors.line, focusedLabelColor = colors.accentText,
    ),
)

@Composable
fun IconAction(icon: ImageVector, label: String, onClick: () -> Unit, modifier: Modifier = Modifier, tint: Color = colors.text, enabled: Boolean = true) =
    Box(modifier.size(48.dp).clip(CircleShape).clickable(enabled, onClickLabel = label, role = Role.Button, onClick = onClick), Alignment.Center) {
        Icon(icon, label, Modifier.size(24.dp), if (enabled) tint else colors.dim)
    }

/** Верхняя полоса экрана. */
@Composable
fun TopBar(onBack: (() -> Unit)?, title: @Composable RowScope.() -> Unit, actions: @Composable RowScope.() -> Unit = {}) = Row(
    Modifier.fillMaxWidth().background(colors.background).windowInsetsPadding(WindowInsets.statusBars).heightIn(min = 60.dp).padding(horizontal = 6.dp),
    verticalAlignment = Alignment.CenterVertically,
) {
    if (onBack != null) IconAction(Icons.Back, "Назад", onBack)
    Row(Modifier.weight(1f).padding(start = if (onBack == null) 10.dp else 2.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically, title)
    actions()
}

@Composable
fun Title(text: String, modifier: Modifier = Modifier) =
    Text(text, modifier, fontSize = 20.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)

/** Полоска-предупреждение с действием. */
@Composable
fun Notice(text: String, action: String, onAction: () -> Unit, onClose: (() -> Unit)? = null) {
    val shape = RoundedCornerShape(16.dp)
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp).clip(shape).background(colors.surface).border(1.dp, colors.line, shape).padding(start = 16.dp, end = 4.dp, top = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f).padding(top = 4.dp)) {
            Text(text, fontSize = 14.sp, lineHeight = 19.sp)
            Text(action, Modifier.clip(RoundedCornerShape(8.dp)).clickable(role = Role.Button, onClick = onAction).padding(vertical = 14.dp), colors.accentText, fontSize = 15.sp, fontWeight = FontWeight.Medium)
        }
        if (onClose != null) IconAction(Icons.Close, "Скрыть", onClose, tint = colors.muted)
    }
}

@Composable
fun Centered(modifier: Modifier = Modifier, content: @Composable () -> Unit) =
    Column(modifier.fillMaxSize().padding(32.dp), Arrangement.spacedBy(12.dp, Alignment.CenterVertically), Alignment.CenterHorizontally) { content() }

@Composable
fun WithPictures(source: PictureSource, media: MediaSource = MediaSource.None, content: @Composable () -> Unit) =
    CompositionLocalProvider(LocalPictures provides source, LocalMedia provides media, content = content)
