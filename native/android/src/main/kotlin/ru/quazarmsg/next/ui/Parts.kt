package ru.quazarmsg.next.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.random.Random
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

/** Ночное небо под экраном: отсветы туманности, в тёмной теме — звёзды. */
@Composable
fun Modifier.sky(starCount: Int = 46): Modifier {
    val dark = colors.dark
    return drawWithCache {
        val unit = 1.dp.toPx()
        fun glow(color: Long, x: Float, y: Float, radius: Float) =
            Brush.radialGradient(listOf(Color(color), Color(color).copy(alpha = 0f)), Offset(size.width * x, size.height * y), radius * unit)
        val glows = if (dark) listOf(glow(0x4D7C3AED, 0.85f, 0.15f, 300f), glow(0x422B28BE, 0f, 0.85f, 280f)) else listOf(glow(0x1FA855F7, 0.9f, 0.1f, 320f))
        // Звёзды всегда на одних и тех же местах.
        val random = Random(4)
        val stars = if (dark) List(starCount) { Triple(random.nextFloat(), random.nextFloat(), 0.6f + random.nextFloat() * 0.8f) } else emptyList()
        onDrawBehind {
            glows.forEach { drawRect(it) }
            stars.forEach { (x, y, r) -> drawCircle(Color.White.copy(alpha = 0.45f), r * unit, Offset(x * size.width, y * size.height)) }
        }
    }
}

/** Тот же знак, светящийся в темноте: форма и цвета прежние, вокруг — ореол. */
@Composable
fun GlowingMark(size: Dp, modifier: Modifier = Modifier) {
    val ring = colors.ring
    val jet = colors.jet
    Box(modifier.size(size), Alignment.Center) {
        Canvas(Modifier.fillMaxSize()) {
            val k = this.size.width / 60f
            val heart = Offset(30 * k, 30 * k)
            drawCircle(Brush.radialGradient(listOf(ring.copy(alpha = 0.34f), ring.copy(alpha = 0.1f), Color.Transparent), heart, 46 * k), 46 * k, heart)
            // Свет гаснет от линии наружу: много широких прозрачных обводок вместо размытия, его нет до Android 12.
            for (i in 1..14) {
                val spread = i * 0.9f * k
                drawCircle(ring.copy(alpha = 0.035f), 18 * k, heart, style = Stroke(5 * k + spread))
                drawLine(jet.copy(alpha = 0.035f), Offset(37 * k, 37 * k), Offset(50.1f * k, 50.1f * k), 5 * k + spread, StrokeCap.Round)
                drawCircle(jet.copy(alpha = 0.04f), 4.5f * k + spread / 2, heart)
            }
        }
        QuazarMark(size)
    }
}

private val AVATARS = listOf(
    0xFF17806A to 0xFF0F5F55, 0xFFD42E7C to 0xFFA31C5E, 0xFF2F74E0 to 0xFF1E55B5, 0xFF9A48E6 to 0xFF6D28D9,
    0xFFC2571A to 0xFF93380F, 0xFF1583A0 to 0xFF0D5C74,
).map { (from, to) -> Brush.linearGradient(listOf(Color(from), Color(to))) }

fun initials(name: String): String {
    val words = name.trim().split(Regex("\\s+")).filter { it.isNotEmpty() && it[0].isLetterOrDigit() }
    return when (words.size) { 0 -> "?"; 1 -> words[0].take(2); else -> "${words[0][0]}${words[1][0]}" }.uppercase()
}

@Composable
fun Avatar(name: String, id: String, path: String?, size: Dp, modifier: Modifier = Modifier, icon: ImageVector? = null, online: Boolean = false, behind: Color = colors.background) {
    val pictures = LocalPictures.current
    var image by remember(path) { mutableStateOf(path?.let(pictures::cachedAvatar)) }
    LaunchedEffect(path) { if (path != null && image == null) image = (pictures.avatar(path) as? Picture.Ready)?.image }
    Box(modifier.size(size)) {
        Box(Modifier.fillMaxSize().clip(CircleShape).background(AVATARS[(id.hashCode() and Int.MAX_VALUE) % AVATARS.size]), Alignment.Center) {
            val picture = image
            when {
                picture != null -> Image(picture, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                icon != null -> Icon(icon, null, Modifier.size(size * 0.46f), Color.White)
                else -> Text(initials(name), color = Color.White, fontWeight = FontWeight.SemiBold, fontSize = (size.value * 0.35f).sp)
            }
        }
        if (online) Box(Modifier.align(Alignment.BottomEnd).size(size * 0.28f).background(behind, CircleShape).padding(2.dp).background(colors.online, CircleShape))
    }
}

@Composable
fun MainButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, busy: Boolean = false) {
    val active = enabled && !busy
    Box(
        modifier.fillMaxWidth().heightIn(min = 56.dp).alpha(if (enabled) 1f else 0.45f).clip(RoundedCornerShape(28.dp)).background(colors.button)
            .clickable(active, role = Role.Button, onClick = onClick).padding(horizontal = 16.dp, vertical = 12.dp),
        Alignment.Center,
    ) {
        if (busy) CircularProgressIndicator(Modifier.size(22.dp), colors.buttonText, 2.dp)
        else Text(text, color = colors.buttonText, fontWeight = FontWeight.SemiBold, fontSize = 16.sp, textAlign = TextAlign.Center)
    }
}

@Composable
fun SecondButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, danger: Boolean = false, icon: (@Composable () -> Unit)? = null) {
    Box(
        modifier.fillMaxWidth().heightIn(min = 56.dp).alpha(if (enabled) 1f else 0.45f).clip(RoundedCornerShape(28.dp)).background(colors.surfaceHigh)
            .clickable(enabled, role = Role.Button, onClick = onClick).padding(horizontal = 16.dp, vertical = 12.dp),
        Alignment.Center,
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            icon?.invoke()
            Text(text, color = if (danger) colors.danger else colors.text, fontWeight = FontWeight.SemiBold, fontSize = 16.sp, textAlign = TextAlign.Center)
        }
    }
}

@Composable
fun LinkButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) =
    TextButton(onClick, modifier.heightIn(min = 48.dp), enabled) { Text(text, color = if (enabled) colors.accentText else colors.muted, fontSize = 15.sp) }

@Composable
fun Hint(text: String, modifier: Modifier = Modifier, center: Boolean = false, color: Color = colors.muted) =
    Text(text, modifier, color = color, fontSize = 14.sp, lineHeight = 20.sp, textAlign = if (center) TextAlign.Center else TextAlign.Start)

@Composable
fun Field(
    value: String, onChange: (String) -> Unit, label: String, modifier: Modifier = Modifier, enabled: Boolean = true, error: String? = null,
    keyboard: KeyboardOptions = KeyboardOptions.Default, actions: KeyboardActions = KeyboardActions.Default,
    visual: VisualTransformation = VisualTransformation.None, placeholder: String? = null, style: TextStyle = TextStyle(fontSize = 18.sp),
    trailing: (@Composable () -> Unit)? = null,
) = OutlinedTextField(
    value, onChange, modifier.fillMaxWidth(), enabled = enabled, singleLine = true, label = { Text(label) },
    placeholder = placeholder?.let { { Text(it, color = colors.muted) } }, isError = error != null,
    supportingText = error?.let { { Text(it, fontSize = 13.sp) } }, keyboardOptions = keyboard, keyboardActions = actions,
    visualTransformation = visual, textStyle = LocalTextStyle.current.merge(style), shape = RoundedCornerShape(18.dp), trailingIcon = trailing,
    colors = OutlinedTextFieldDefaults.colors(
        focusedContainerColor = colors.surface, unfocusedContainerColor = colors.surface, disabledContainerColor = colors.surface,
        errorContainerColor = colors.surface, unfocusedBorderColor = colors.line, focusedLabelColor = colors.accentText,
    ),
)

@Composable
fun IconAction(icon: ImageVector, label: String, onClick: () -> Unit, modifier: Modifier = Modifier, tint: Color = colors.text, enabled: Boolean = true) =
    Box(modifier.size(48.dp).clip(CircleShape).clickable(enabled, onClickLabel = label, role = Role.Button, onClick = onClick), Alignment.Center) {
        Icon(icon, label, Modifier.size(24.dp), if (enabled) tint else colors.muted)
    }

/**
 * Содержимое плавно гаснет у верхнего края, а не обрывается по линии. Кладётся в Box поверх прокрутки.
 * Если экран прокручивается под строку состояния, закрывает и её: часы и значки читаются.
 * scrolled — на сколько пикселей прокрутили: пока список в начале, затемнения нет.
 */
@Composable
fun TopFade(scrolled: () -> Int) {
    val color = colors.background
    Box(
        Modifier.fillMaxWidth().graphicsLayer { alpha = (scrolled() / FadeHeight.toPx()).coerceIn(0f, 1f) }.drawWithCache {
            // Под строкой состояния почти сплошной цвет, вся плавность — ниже неё.
            val bar = 1 - FadeHeight.toPx() / size.height
            fun at(part: Float) = bar + (1 - bar) * part
            val fade = Brush.verticalGradient(
                0f to color, bar to color.copy(alpha = 0.94f), at(0.3f) to color.copy(alpha = 0.74f),
                at(0.6f) to color.copy(alpha = 0.34f), at(0.85f) to color.copy(alpha = 0.08f), 1f to color.copy(alpha = 0f),
            )
            onDrawBehind { drawRect(fade) }
        }.statusBarsPadding().height(FadeHeight),
    )
}

private val FadeHeight = 28.dp

/** Для TopFade: дальше первой строки точное расстояние не важно. */
fun LazyListState.scrolled() = if (firstVisibleItemIndex > 0) Int.MAX_VALUE else firstVisibleItemScrollOffset

/** Верхняя полоса экрана. */
@Composable
fun TopBar(onBack: (() -> Unit)?, title: @Composable RowScope.() -> Unit, background: Color = colors.background, actions: @Composable RowScope.() -> Unit = {}) = Row(
    Modifier.fillMaxWidth().background(background).windowInsetsPadding(WindowInsets.statusBars).heightIn(min = 64.dp).padding(horizontal = 4.dp),
    verticalAlignment = Alignment.CenterVertically,
) {
    if (onBack != null) IconAction(Icons.Back, "Назад", onBack)
    Row(Modifier.weight(1f).padding(start = if (onBack == null) 10.dp else 2.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically, title)
    actions()
}

@Composable
fun Title(text: String, modifier: Modifier = Modifier) =
    Text(text, modifier, fontSize = 22.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)

/** Поле поиска. onClose — закончить поиск; без него крестик только очищает. before — значок слева. */
@Composable
fun SearchField(
    value: String, onChange: (String) -> Unit, placeholder: String, modifier: Modifier = Modifier, onClose: (() -> Unit)? = null,
    before: @Composable () -> Unit = { Icon(Icons.Search, null, Modifier.size(22.dp), colors.muted) },
) = BasicTextField(
    value, onChange, modifier.fillMaxWidth(), singleLine = true, textStyle = LocalTextStyle.current.merge(TextStyle(colors.text, fontSize = 16.sp)), cursorBrush = SolidColor(colors.accent),
    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
    decorationBox = { inner ->
        Row(
            Modifier.heightIn(min = 56.dp).background(colors.surfaceHigh, RoundedCornerShape(28.dp)).padding(start = 16.dp, end = 4.dp),
            Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
        ) {
            before()
            Box(Modifier.weight(1f), Alignment.CenterStart) {
                if (value.isEmpty()) Text(placeholder, color = colors.muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                inner()
            }
            if (onClose != null) IconAction(Icons.Close, "Закрыть поиск", onClose, tint = colors.muted)
            else if (value.isNotEmpty()) IconAction(Icons.Close, "Очистить", { onChange("") }, tint = colors.muted)
        }
    },
)

@Composable
fun Subtitle(text: String, modifier: Modifier = Modifier) =
    Text(text, modifier.padding(start = 16.dp, end = 16.dp, top = 18.dp, bottom = 6.dp), colors.muted, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)

enum class Tab(val title: String, val icon: ImageVector) { Chats("Чаты", Icons.Chats), Calls("Звонки", Icons.Phone), Stars("Созвездие", Icons.Stars), Settings("Настройки", Icons.Settings) }

/** Сколько раз упомянули в Звёздах. Остальное непрочитанное видно в самом «Созвездии»: в общих Спутниках его слишком много для значка. */
val LocalMentions = compositionLocalOf { 0 }

/** Нижнее меню. Здесь только готовые разделы. Все одной ширины, «Созвездие» — в тонком кружке. */
@Composable
fun BottomMenu(now: Tab, unread: Int, onTab: (Tab) -> Unit) = Column(Modifier.background(colors.surface)) {
    Box(Modifier.fillMaxWidth().height(1.dp).background(colors.line))
    // Крупный шрифт на узком телефоне: подпись остаётся в одну строку, «Созвездие» и «Настройки» — самые длинные.
    BoxWithConstraints { val label = with(LocalDensity.current) { minOf(12.sp.toDp(), maxWidth / Tab.entries.size / 5.9f).toSp() }; Row(Modifier.fillMaxWidth().navigationBarsPadding().selectableGroup()) {
        Tab.entries.forEach { tab ->
            val chosen = tab == now
            val center = tab == Tab.Stars
            Column(
                Modifier.weight(1f).selectable(chosen, role = Role.Tab) { if (!chosen) onTab(tab) }.padding(top = 9.dp, bottom = 7.dp),
                Arrangement.spacedBy(4.dp), Alignment.CenterHorizontally,
            ) {
                Box(Modifier.size(60.dp, 32.dp)) {
                    Box(Modifier.fillMaxSize().background(if (chosen) colors.selected else Color.Transparent, CircleShape), Alignment.Center) {
                        if (center && !chosen) Box(Modifier.size(32.dp).background(colors.accent.copy(alpha = 0.16f), CircleShape).border(1.dp, colors.accent.copy(alpha = 0.55f), CircleShape))
                        Icon(tab.icon, null, Modifier.size(if (center) 20.dp else 23.dp), if (chosen) colors.onSelected else if (center) colors.accentText else colors.muted)
                    }
                    val count = when (tab) { Tab.Chats -> unread; Tab.Stars -> LocalMentions.current; else -> 0 }
                    if (count > 0) Counter(count, Modifier.align(Alignment.TopEnd).offset((-5).dp, (-3).dp), small = true)
                }
                Text(tab.title, color = if (chosen || center) colors.text else colors.muted, fontSize = label, lineHeight = label * 1.33f, fontWeight = if (chosen) FontWeight.SemiBold else FontWeight.Medium, maxLines = 1)
            }
        }
    } }
}

@Composable
fun Counter(count: Int, modifier: Modifier = Modifier, small: Boolean = false) {
    val side = if (small) 18.dp else 22.dp
    val top = if (small) 99 else 999
    Box(modifier.heightIn(min = side).widthIn(min = side).background(colors.online, CircleShape).padding(horizontal = if (small) 5.dp else 7.dp), Alignment.Center) {
        Text(if (count > top) "$top+" else count.toString(), color = colors.onOnline, fontSize = if (small) 11.sp else 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Bold)
    }
}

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
fun WithPictures(source: PictureSource, media: MediaSource = MediaSource.None, stickers: StickerSource = StickerSource.None, content: @Composable () -> Unit) =
    CompositionLocalProvider(LocalPictures provides source, LocalMedia provides media, LocalStickers provides stickers, content = content)
