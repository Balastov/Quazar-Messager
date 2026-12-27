package ru.quazarmsg.next.ui

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Locale
import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.chat.Block
import ru.quazarmsg.core.chat.Content
import ru.quazarmsg.core.chat.FileRef
import ru.quazarmsg.core.chat.ImageRef
import ru.quazarmsg.core.chat.LinkPreview
import ru.quazarmsg.core.chat.Mark
import ru.quazarmsg.core.chat.Markup
import ru.quazarmsg.core.chat.Payloads
import ru.quazarmsg.core.chat.Span
import ru.quazarmsg.core.star.GatheringStep
import ru.quazarmsg.next.Movie
import ru.quazarmsg.next.Picture
import ru.quazarmsg.next.Pictures

/** Что показать в одном пузыре — и отправленное, и ещё стоящее в очереди. */
data class BubbleData(
    val key: String, val payload: String, val mine: Boolean, val createdAt: String,
    val message: Message? = null,
    /** Имя над сообщением — в группах, у первого подряд. */
    val author: String? = null,
    val replyAuthor: String? = null, val replyPayload: String? = null,
    /** Сообщение того же автора чуть раньше: отступ меньше. */
    val joined: Boolean = false,
    /** Последнее подряд: уголок у края острый. */
    val tail: Boolean = true,
    val showStatus: Boolean = true,
    /** Для очереди: null — ждёт, иначе причина отказа. */
    val error: String? = null,
    /** Только в Спутниках. */
    val poll: PollView? = null, val gathering: GatheringView? = null, val replies: Replies? = null,
)

@OptIn(ExperimentalFoundationApi::class, ExperimentalLayoutApi::class)
@Composable
fun Bubble(
    data: BubbleData, chatId: String, myId: String, maxWidth: Int,
    onMenu: () -> Unit, onPhoto: (List<ImageRef>, Int) -> Unit, onVideo: (FileRef) -> Unit, onReaction: (String) -> Unit, onReplyClick: () -> Unit, movie: Movie? = null, flash: Boolean = false,
    onThread: () -> Unit = {}, onVote: (List<Int>) -> Unit = {}, onClosePoll: () -> Unit = {}, onGathering: (GatheringStep) -> Unit = {}, onRemind: () -> Unit = {},
) {
    val opened = remember(data.payload) { Payloads.open(data.payload) }
    val c = colors
    val textColor = if (data.mine) c.outgoingText else c.text
    val video = (opened.content as? Content.File)?.ref?.video
    val round = video?.round == true && video.thumb != null
    // Кружок и стикер висят прямо на фоне чата, без пузыря.
    val free = round || opened.content is Content.Sticker
    val quiet = if (free) c.muted else if (data.mine) c.outgoingMuted else c.muted
    val shape = RoundedCornerShape(20.dp, 20.dp, if (data.mine && data.tail) 6.dp else 20.dp, if (data.mine || !data.tail) 20.dp else 6.dp)
    val haptic = LocalHapticFeedback.current
    val hold = { haptic.performHapticFeedback(HapticFeedbackType.LongPress); onMenu() }
    val glow by animateColorAsState(if (flash) c.accent.copy(alpha = 0.28f) else Color.Transparent, tween(400), "подсветка")
    Column(
        Modifier.fillMaxWidth().background(glow).padding(start = 12.dp, end = 12.dp, top = if (data.joined) 3.dp else 8.dp),
        horizontalAlignment = if (data.mine) Alignment.End else Alignment.Start,
    ) {
        Column(
            Modifier.widthIn(max = maxWidth.dp).clip(shape)
                .then(if (free) Modifier else if (data.mine) Modifier.background(c.outgoing) else Modifier.background(c.incoming))
                .then(if (free) Modifier else Modifier.border(1.dp, c.line, shape))
                .combinedClickable(onLongClickLabel = "Действия с сообщением", onLongClick = hold, onClick = { if (data.error != null) onMenu() }),
        ) {
            val inset = Modifier.padding(horizontal = 12.dp)
            val media = LocalMedia.current
            // Фото или видео без подписей над ним прижимается к краю пузыря.
            val bare = (opened.content is Content.Photos || video?.thumb != null) && data.author == null && opened.forwardedFrom == null && data.replyPayload == null
            Spacer(Modifier.height(if (bare) 4.dp else 9.dp))
            if (data.author != null) Text(data.author, inset.padding(bottom = 2.dp), c.accentText, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
            if (opened.forwardedFrom != null) Text("Переслано от ${opened.forwardedFrom}", inset.padding(bottom = 2.dp), quiet, fontSize = 13.sp, fontStyle = FontStyle.Italic)
            if (data.replyPayload != null) Quoted(
                data.replyAuthor, data.replyPayload, if (free) c.text else textColor, if (data.mine && c.dark) c.readTick else c.accentText,
                Modifier.padding(start = 9.dp, end = 9.dp, bottom = 6.dp).clip(RoundedCornerShape(12.dp)).background(if (c.dark) Color.White.copy(alpha = 0.1f) else c.accentText.copy(alpha = 0.12f))
                    .combinedClickable(onLongClick = hold, onClick = onReplyClick),
            )
            if (data.poll != null) PollCard(data.poll, textColor, quiet, inset, onVote, onClosePoll)
            else if (data.gathering != null) GatheringCard(data.gathering, textColor, quiet, inset, onGathering, onRemind)
            else when (val content = opened.content) {
                is Content.Text -> MarkupText(content.text, textColor, quiet, inset)
                is Content.Photos -> {
                    Photos(chatId, content.images, maxWidth - 8, onPhoto, hold)
                    if (content.caption.isNotBlank()) MarkupText(content.caption, textColor, quiet, inset.padding(top = 6.dp))
                }
                is Content.Voice -> VoiceRow(chatId, content.ref, textColor, quiet, inset, hold)
                is Content.File -> {
                    val open = { if (content.ref.isVideo) onVideo(content.ref) else media.open(chatId, content.ref) }
                    val thumb = video?.thumb
                    if (round && thumb != null) RoundVideo(chatId, content.ref, video!!, thumb, movie?.takeIf { it.file.id == content.ref.id }, textColor, quiet, hold, open)
                    else if (thumb != null) VideoCover(chatId, content.ref, video, thumb, maxWidth - 8, textColor, quiet, hold, open)
                    else FileRow(content.ref, textColor, quiet, inset, hold, open)
                    if (content.caption.isNotBlank()) MarkupText(content.caption, textColor, quiet, inset.padding(top = 6.dp))
                }
                is Content.Sticker -> StickerView(content, hold)
                Content.Unsupported -> Later("Сообщение нового вида", textColor, quiet, inset)
                Content.Locked -> Row(inset, Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                    Icon(Icons.Lock, null, Modifier.size(18.dp), quiet)
                    Text("Сообщение пока не читается на этом телефоне", color = quiet, fontSize = 15.sp, lineHeight = 20.sp)
                }
            }
            if (opened.link != null) LinkCard(opened.link!!, textColor, quiet, inset.padding(top = 6.dp))
            Row(Modifier.align(Alignment.End).padding(start = 12.dp, end = 10.dp, top = 2.dp, bottom = 6.dp), Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
                if (data.message?.editedAt != null) Text("изменено", color = quiet, fontSize = 11.sp)
                Text(Dates.clock(data.createdAt), color = quiet, fontSize = 11.sp)
                when {
                    !data.mine || !data.showStatus -> {}
                    data.message == null -> if (data.error == null) Icon(Icons.Clock, "Ждёт отправки", Modifier.size(14.dp), quiet)
                    else -> OutgoingStatus(data.message.status, quiet)
                }
            }
        }
        if (data.error != null) Text("Не отправлено: ${data.error}. Нажмите на сообщение, чтобы повторить или удалить", Modifier.widthIn(max = maxWidth.dp).padding(4.dp), c.danger, fontSize = 13.sp)
        if (data.replies != null) RepliesChip(data.replies, onThread)
        val reactions = data.message?.reactions.orEmpty()
        if (reactions.isNotEmpty()) FlowRow(Modifier.widthIn(max = maxWidth.dp).padding(top = 3.dp), Arrangement.spacedBy(4.dp), Arrangement.spacedBy(4.dp)) {
            reactions.groupBy { it.payload }.forEach { (emoji, who) ->
                val own = who.any { it.userId == myId }
                Row(
                    Modifier.clip(CircleShape).background(if (own) c.selected else c.surfaceHigh).border(1.dp, if (own) c.accent else c.line, CircleShape)
                        .clickable(onClickLabel = if (own) "Снять реакцию" else "Поставить такую же") { onReaction(emoji) }.padding(horizontal = 9.dp, vertical = 5.dp),
                    Arrangement.spacedBy(4.dp), Alignment.CenterVertically,
                ) {
                    Text(emoji, fontSize = 14.sp)
                    if (who.size > 1) Text(who.size.toString(), fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = if (own) c.onSelected else c.text)
                }
            }
        }
    }
}

@Composable
private fun OutgoingStatus(status: String, tint: Color) = when (status) {
    Message.READ -> Icon(Icons.Read, "Прочитано", Modifier.size(16.dp), colors.readTick)
    Message.DELIVERED -> Icon(Icons.Read, "Доставлено", Modifier.size(16.dp), tint)
    else -> Icon(Icons.Sent, "Отправлено", Modifier.size(16.dp), tint)
}

@Composable
fun Quoted(author: String?, payload: String, text: Color, accent: Color, modifier: Modifier = Modifier) {
    val preview = remember(payload) { Payloads.open(payload).content.preview() }
    Column(modifier.padding(horizontal = 10.dp, vertical = 5.dp)) {
        Text(author ?: "Сообщение", color = accent, fontSize = 13.sp, lineHeight = 17.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(preview, color = text, fontSize = 13.sp, lineHeight = 17.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** То, что эта сборка ещё не открывает. */
@Composable
private fun Later(title: String, text: Color, quiet: Color, modifier: Modifier) = Column(modifier) {
    Text(title, color = text, fontSize = 16.sp, fontWeight = FontWeight.Medium)
    Text("Откроется на сайте quazar-msg.ru", color = quiet, fontSize = 13.sp)
}

fun fileSize(bytes: Long): String {
    val ru = Locale.forLanguageTag("ru")
    return when {
        bytes < 1024 -> "$bytes Б"
        bytes < 1024 * 1024 -> "${bytes / 1024} КБ"
        else -> String.format(ru, "%.1f МБ", bytes / 1024.0 / 1024.0)
    }
}

@Composable
private fun LinkCard(link: LinkPreview, text: Color, quiet: Color, modifier: Modifier) = Row(modifier.height(IntrinsicSize.Min), Arrangement.spacedBy(8.dp)) {
    Box(Modifier.width(3.dp).fillMaxHeight().background(quiet, CircleShape))
    Column(Modifier.padding(vertical = 2.dp)) {
        if (link.site.isNotBlank()) Text(link.site, color = quiet, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(buildAnnotatedString { withLink(LinkAnnotation.Url(link.url)) { append(link.title) } }, color = text, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (link.description.isNotBlank()) Text(link.description, color = quiet, fontSize = 13.sp, lineHeight = 17.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun Photos(chatId: String, images: List<ImageRef>, maxWidth: Int, onPhoto: (List<ImageRef>, Int) -> Unit, onMenu: () -> Unit) {
    if (images.size == 1) {
        val (w, h) = Pictures.fit(images[0].w, images[0].h, minOf(maxWidth, 300), 360)
        Photo(chatId, images[0], Modifier.padding(horizontal = 4.dp).size(w.dp, h.dp), { onPhoto(images, 0) }, onMenu)
    } else Column(Modifier.padding(horizontal = 4.dp).width(minOf(maxWidth, 300).dp), Arrangement.spacedBy(3.dp)) {
        images.indices.chunked(2).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                row.forEach { i -> Photo(chatId, images[i], Modifier.weight(1f).aspectRatio(if (row.size == 1) 2f else 1f), { onPhoto(images, i) }, onMenu) }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun Photo(chatId: String, ref: ImageRef, modifier: Modifier, onOpen: () -> Unit, onMenu: () -> Unit) {
    val pictures = LocalPictures.current
    var attempt by remember { mutableIntStateOf(0) }
    var picture by remember(ref.id) { mutableStateOf<Picture?>(pictures.cachedPhoto(ref, FEED_SIDE)?.let(Picture::Ready)) }
    LaunchedEffect(ref.id, attempt) { if (picture !is Picture.Ready) { picture = null; picture = pictures.photo(chatId, ref, FEED_SIDE) } }
    Box(
        modifier.clip(RoundedCornerShape(16.dp)).background(colors.muted.copy(alpha = 0.25f))
            .combinedClickable(onClickLabel = "Открыть фото", onLongClick = onMenu) { if (picture is Picture.Failed) attempt++ else if (picture is Picture.Ready) onOpen() }
            .semantics { contentDescription = "Фото" },
        Alignment.Center,
    ) {
        when (val p = picture) {
            is Picture.Ready -> Image(p.image, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
            Picture.Gone -> Text("Фото больше не хранится", Modifier.padding(8.dp), fontSize = 13.sp)
            Picture.Failed -> Text("Не загрузилось. Нажмите, чтобы повторить", Modifier.padding(8.dp), fontSize = 13.sp)
            null -> CircularProgressIndicator(Modifier.size(26.dp), Color.White, 2.dp)
        }
    }
}

const val FEED_SIDE = 900

// --- разметка текста ---

@Composable
fun MarkupText(text: String, color: Color, quiet: Color, modifier: Modifier = Modifier) {
    val blocks = remember(text) { Markup.parse(text) }
    Column(modifier, Arrangement.spacedBy(6.dp)) { blocks.forEach { MarkupBlock(it, color, quiet) } }
}

@Composable
private fun MarkupBlock(block: Block, color: Color, quiet: Color) {
    when (block) {
        is Block.Paragraph -> Spans(block.spans, color)
        is Block.Code -> Box(Modifier.clip(RoundedCornerShape(8.dp)).background(color.copy(alpha = 0.1f)).horizontalScroll(rememberScrollState()).padding(8.dp)) {
            Text(block.text, color = color, fontFamily = FontFamily.Monospace, fontSize = 14.sp, lineHeight = 19.sp, softWrap = false)
        }
        is Block.Quote -> Row(Modifier.height(IntrinsicSize.Min), Arrangement.spacedBy(8.dp)) {
            Box(Modifier.width(3.dp).fillMaxHeight().background(quiet, RectangleShape))
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) { block.blocks.forEach { MarkupBlock(it, color, quiet) } }
        }
        is Block.Items -> Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            block.items.forEach { item ->
                Row(Modifier.padding(start = (item.depth * 14).dp), Arrangement.spacedBy(6.dp)) {
                    Text(item.marker, color = quiet, fontSize = 16.sp, lineHeight = 21.sp)
                    Spans(item.spans, color)
                }
            }
        }
    }
}

@Composable
private fun Spans(spans: List<Span>, color: Color) {
    val link = if (color == colors.text || !colors.dark) colors.accentText else color
    val string = remember(spans, color, link) { annotated(spans, color, link) }
    Text(string, color = color, fontSize = 16.sp, lineHeight = 21.sp)
}

fun annotated(spans: List<Span>, color: Color, link: Color): AnnotatedString = buildAnnotatedString {
    for (span in spans) {
        val style = SpanStyle(
            fontWeight = if (Mark.Bold in span.marks) FontWeight.Bold else null,
            fontStyle = if (Mark.Italic in span.marks) FontStyle.Italic else null,
            textDecoration = if (Mark.Strike in span.marks) TextDecoration.LineThrough else null,
            fontFamily = if (Mark.Code in span.marks) FontFamily.Monospace else null,
            background = if (Mark.Code in span.marks) color.copy(alpha = 0.1f) else Color.Unspecified,
        )
        withStyle(style) {
            if (Mark.Link !in span.marks) append(span.text)
            else {
                val url = if (span.text.startsWith("http", ignoreCase = true)) span.text else "https://${span.text}"
                withLink(LinkAnnotation.Url(url, TextLinkStyles(SpanStyle(link, textDecoration = TextDecoration.Underline)))) { append(span.text) }
            }
        }
    }
}
