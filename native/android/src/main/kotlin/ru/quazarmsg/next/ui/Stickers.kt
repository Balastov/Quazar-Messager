package ru.quazarmsg.next.ui

import android.animation.ValueAnimator
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.airbnb.lottie.LottieComposition
import com.airbnb.lottie.compose.LottieAnimation
import com.airbnb.lottie.compose.LottieConstants
import com.airbnb.lottie.compose.animateLottieCompositionAsState
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import ru.quazarmsg.core.api.StickerPack
import ru.quazarmsg.core.chat.Content

/** Откуда экраны берут стикеры; в проверках экранов подменяется. */
interface StickerSource {
    val packs: StateFlow<List<StickerPack>>
    /** Обновить каталог. Текст — почему не вышло. */
    suspend fun refresh(): String?
    fun cached(sticker: Content.Sticker): LottieComposition?
    suspend fun load(sticker: Content.Sticker): LottieComposition?

    object None : StickerSource {
        override val packs = MutableStateFlow(emptyList<StickerPack>())
        override suspend fun refresh(): String? = null
        override fun cached(sticker: Content.Sticker): LottieComposition? = null
        override suspend fun load(sticker: Content.Sticker): LottieComposition? = null
    }
}

val LocalStickers = staticCompositionLocalOf<StickerSource> { StickerSource.None }

/** Стикер в чате: играет, пока виден. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun StickerView(sticker: Content.Sticker, onMenu: () -> Unit, modifier: Modifier = Modifier) {
    var attempt by remember(sticker) { mutableIntStateOf(0) }
    Box(
        modifier.size(160.dp).clip(RoundedCornerShape(20.dp)).combinedClickable(onLongClickLabel = "Действия с сообщением", onLongClick = onMenu, onClick = { attempt++ })
            .semantics { contentDescription = sticker.preview() },
    ) { Animation(sticker, sticker.emoji, playing = true, attempt = attempt, emojiSize = 88) }
}

/** Пока рисунка нет (или он не загрузился), на его месте обычный эмодзи. */
@Composable
private fun Animation(sticker: Content.Sticker, emoji: String?, playing: Boolean, attempt: Int, emojiSize: Int) {
    val source = LocalStickers.current
    var composition by remember(sticker) { mutableStateOf(source.cached(sticker)) }
    LaunchedEffect(sticker, attempt) { if (composition == null) composition = source.load(sticker) }
    val drawing = composition
    if (drawing == null) return Box(Modifier.fillMaxSize().clearAndSetSemantics {}, Alignment.Center) {
        if (emoji != null) Text(emoji, fontSize = emojiSize.sp) else Text("Стикер", color = colors.muted)
    }
    // Анимация в системе выключена — стикер стоит на месте.
    val moving = playing && remember { ValueAnimator.areAnimatorsEnabled() }
    val progress by animateLottieCompositionAsState(drawing, isPlaying = moving, iterations = LottieConstants.IterateForever)
    // На первом кадре многие лица ещё без выражения: стоячий стикер показываем с середины.
    LottieAnimation(drawing, { if (moving) progress else 0.5f }, Modifier.fillMaxSize())
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun StickerSheet(onPick: (Content.Sticker) -> Unit, onClose: () -> Unit) = ModalBottomSheet(onClose, containerColor = colors.surface) { StickerPanel(onPick) }

@Composable
fun StickerPanel(onPick: (Content.Sticker) -> Unit) {
    val source = LocalStickers.current
    val packs by source.packs.collectAsStateWithLifecycle()
    var attempt by remember { mutableIntStateOf(0) }
    var problem by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(attempt) { problem = null; problem = source.refresh() }
    if (packs.isEmpty()) return Box(Modifier.fillMaxWidth().height(240.dp), Alignment.Center) {
        when (val text = problem) {
            null -> CircularProgressIndicator(Modifier.size(32.dp), colors.accent, 3.dp)
            else -> Column(horizontalAlignment = Alignment.CenterHorizontally) { Hint(text, center = true); LinkButton("Повторить", { attempt++ }) }
        }
    }
    LazyVerticalGrid(
        GridCells.Adaptive(72.dp), Modifier.fillMaxWidth(),
        contentPadding = PaddingValues(start = 12.dp, end = 12.dp, bottom = 12.dp + WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()),
    ) {
        for (pack in packs) {
            item("pack/${pack.id}", { GridItemSpan(maxLineSpan) }, "pack") {
                Column(Modifier.padding(horizontal = 6.dp, vertical = 8.dp)) {
                    Text(pack.title, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                    // Автора и лицензию показываем рядом со стикерами: этого требует CC BY.
                    Text(buildAnnotatedString {
                        append(pack.author)
                        if (pack.author.isNotEmpty() && pack.license.isNotEmpty()) append(" · ")
                        if (pack.licenseUrl.startsWith("https://")) withLink(LinkAnnotation.Url(pack.licenseUrl)) { append(pack.license) } else append(pack.license)
                    }, color = colors.muted, fontSize = 13.sp)
                }
            }
            items(pack.stickers, { "${pack.id}/${it.id}" }, contentType = { "sticker" }) { info ->
                val sticker = remember(pack.id, info.id) { Content.Sticker(pack.id, info.id) }
                Box(
                    Modifier.aspectRatio(1f).clip(RoundedCornerShape(16.dp)).clickable(onClickLabel = "Отправить", role = Role.Button) { onPick(sticker) }
                        .padding(8.dp).semantics { contentDescription = "Стикер ${info.emoji}".trim() },
                ) { Animation(sticker, info.emoji.ifEmpty { null }, playing = false, attempt = 0, emojiSize = 34) }
            }
        }
    }
}
