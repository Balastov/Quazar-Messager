package ru.quazarmsg.next.ui

import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.chat.Content
import ru.quazarmsg.core.chat.FileRef
import ru.quazarmsg.core.room.SiteNews
import ru.quazarmsg.core.room.Stay
import ru.quazarmsg.core.room.WatchItem
import ru.quazarmsg.core.room.WatchTogether
import ru.quazarmsg.core.room.Watching
import ru.quazarmsg.core.room.controlsWatching
import ru.quazarmsg.core.room.leadsWatching
import ru.quazarmsg.core.star.Channel
import ru.quazarmsg.core.star.Star
import ru.quazarmsg.next.Movie
import kotlin.math.abs

/** can — можно ли нам управлять; leads — мы ведущий или модератор; leader — имя ведущего. */
data class WatchView(
    val watching: Watching?, val myId: String, val can: Boolean, val leads: Boolean, val leader: String?, val speaks: Boolean,
    val volume: Float = 0.65f, val deaf: Boolean = false, val busy: Boolean = false, val adding: Boolean = false, val draft: String = "",
    /** Что говорит плеер сайта о ролике. */
    val news: SiteNews? = null,
)

interface WatchActs {
    fun play(on: Boolean)
    fun seek(position: Double)
    fun next()
    fun select(item: WatchItem)
    fun share(on: Boolean)
    fun draft(text: String)
    fun add()
    fun remove(item: WatchItem)
    fun volume(level: Float)
    fun mute(on: Boolean)
    fun back()
}

@Composable
fun WatchRoute(together: WatchTogether, star: Star, room: Channel, myId: String, stay: Stay, onMute: (Boolean) -> Unit, onBack: () -> Unit) {
    val watching by together.now.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var volume by rememberSaveable { mutableFloatStateOf(0.65f) }
    var draft by rememberSaveable { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var adding by remember { mutableStateOf(false) }
    val item = watching?.current
    var news by remember(item?.id) { mutableStateOf<SiteNews?>(null) }
    val length = news?.duration ?: watching?.video?.duration
    val can = watching?.let { star.controlsWatching(room, it, myId) } == true
    fun run(quiet: Boolean = false, work: suspend () -> Unit) = scope.launch {
        try { work() } catch (e: ApiException) { if (!quiet) Toast.makeText(context, e.message, Toast.LENGTH_LONG).show() }
    }
    fun command(work: suspend () -> Unit) { if (!busy) { busy = true; run(work = work).invokeOnCompletion { busy = false } } }
    LaunchedEffect(item?.id, news?.title, news?.duration) {
        val now = news ?: return@LaunchedEffect
        if (item?.link != null) try { together.describe(item, now.title, now.duration) } catch (_: ApiException) {}
    }
    KeepScreenOn(watching?.video?.playing == true)
    val leader = star.members.firstOrNull { it.user.id == watching?.video?.ownerId }?.user?.title
    val view = WatchView(watching, myId, can, watching?.let { star.leadsWatching(room, it, myId) } == true, leader, stay.speaks, volume, stay.deaf, busy, adding, draft, news)
    WatchScreen(view, object : WatchActs {
        override fun play(on: Boolean) = command { together.play(on, watching?.position(), length) }
        override fun seek(position: Double) = command { together.seek(position, length) }
        override fun next() = command { together.next() }
        override fun select(item: WatchItem) = command { together.select(item.id) }
        override fun share(on: Boolean) = command { together.share(on) }
        override fun draft(text: String) { draft = text }
        override fun add() {
            if (adding || draft.isBlank()) return
            adding = true
            run { together.add(draft.trim()); draft = "" }.invokeOnCompletion { adding = false }
        }
        override fun remove(item: WatchItem) = command { together.remove(item) }
        override fun volume(level: Float) { volume = level }
        override fun mute(on: Boolean) = onMute(on)
        override fun back() = onBack()
    }) { now, modifier ->
        val loud = if (stay.deaf) 0f else volume
        val link = now.link
        key(now.id) {
            if (link != null) SitePlayer(link, watching!!, can, loud, { said ->
                when (said.type) {
                    "status" -> news = said
                    "ended" -> if (can) run(quiet = true) { together.ended(now.id) }
                    // Паузу и перемотку прямо в плеере сайта получают все, как и с наших кнопок.
                    "user" -> if (can) run { if (said.action == "seek") together.seek(said.position, length) else together.play(said.action == "play", said.position, length) }
                }
            }, modifier)
            else FilePlayer(now, watching!!, loud, { together.file(now) }, { if (can) run(quiet = true) { together.ended(now.id) } }, modifier)
        }
    }
}

/** Ролик, загруженный в Звезду: скачиваем целиком и держим на общей позиции. */
@Composable
private fun FilePlayer(item: WatchItem, watching: Watching, volume: Float, load: suspend () -> ByteArray, onEnded: () -> Unit, modifier: Modifier) = Box(modifier.background(Color.Black), Alignment.Center) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val movie = remember { Movie(context, scope, FileRef(item.id, "", item.name, item.mime, item.size), autoplay = false, load) }
    DisposableEffect(movie) { onDispose { movie.close() } }
    LaunchedEffect(movie, volume) { movie.volume = volume }
    val state by movie.state.collectAsStateWithLifecycle()
    var visible by remember { mutableStateOf(true) }
    LifecycleStartEffect(movie) { visible = true; onStopOrDispose { visible = false; movie.pause() } }
    val now by rememberUpdatedState(watching)
    val ended by rememberUpdatedState(onEnded)
    LaunchedEffect(movie, watching.video, visible, state.ready) {
        while (visible) {
            val own = movie.state.value
            if (own.ready && movie.shown) {
                val target = now.position()
                val playing = now.video?.playing == true
                if (own.total > 0 && target >= own.total) { movie.pause(); if (playing) ended(); return@LaunchedEffect }
                if (abs(target - own.seconds) > if (playing) DRIFT_S else 0.3) movie.seek(target)
                if (playing != own.playing) { if (playing) movie.play() else movie.pause() }
            }
            delay(1_000)
        }
    }
    when {
        state.error != null -> WatchTrouble(state.error!!)
        !state.ready -> CircularProgressIndicator(Modifier.size(36.dp), Color.White, 3.dp)
        else -> MoviePicture(movie, state.playing, Modifier.aspectRatio(state.width.toFloat() / state.height).semantics { contentDescription = "Видео" })
    }
}

private const val DRIFT_S = 1.5

@Composable
internal fun WatchTrouble(text: String, action: String? = null, onAction: () -> Unit = {}) = Column(Modifier.padding(horizontal = 24.dp), Arrangement.spacedBy(4.dp), Alignment.CenterHorizontally) {
    Text(text, color = Color.White, fontSize = 15.sp, lineHeight = 20.sp, textAlign = TextAlign.Center)
    if (action != null) LinkButton(action, onAction)
}

@Composable
fun WatchScreen(view: WatchView, act: WatchActs, player: @Composable (WatchItem, Modifier) -> Unit) {
    val watching = view.watching
    val item = watching?.current
    val playing = watching?.video?.playing == true
    val picture = @Composable { modifier: Modifier ->
        if (item != null) player(item, modifier)
        else Box(modifier.background(Color.Black), Alignment.Center) {
            if (watching == null) CircularProgressIndicator(Modifier.size(36.dp), Color.White, 3.dp)
            else WatchTrouble(if (watching.videos.isEmpty()) "Вставьте ссылку — ролик появится у всех, кто здесь" else "Выберите ролик из очереди")
        }
    }
    val toggle = @Composable { size: Int ->
        Box(
            Modifier.size(size.dp).alpha(if (view.can && item != null) 1f else 0.45f).clip(CircleShape).background(colors.button)
                .clickable(view.can && !view.busy && item != null, role = Role.Button) { act.play(!playing) },
            Alignment.Center,
        ) { Icon(if (playing) Icons.Pause else Icons.Play, if (playing) "Пауза для всех" else "Смотреть вместе", Modifier.size(24.dp), colors.buttonText) }
    }
    val microphone = @Composable { IconAction(if (view.speaks) Icons.Mic else Icons.MicOff, if (view.speaks) "Выключить микрофон" else "Включить микрофон", { act.mute(view.speaks) }, tint = if (view.speaks) colors.online else colors.danger) }
    // На боку всё место — видео.
    if (LocalWindowInfo.current.containerDpSize.height <= 480.dp) return Row(Modifier.fillMaxSize().background(Color.Black).safeDrawingPadding()) {
        Column(Modifier.fillMaxHeight().padding(horizontal = 4.dp), Arrangement.SpaceEvenly, Alignment.CenterHorizontally) {
            IconAction(Icons.Back, "Назад", act::back)
            toggle(48)
            IconAction(Icons.Next, "Следующий ролик", act::next, enabled = view.can && !view.busy && item != null)
            microphone()
        }
        Box(Modifier.weight(1f).fillMaxHeight()) {
            picture(Modifier.fillMaxSize())
            siteTrouble(view.news, item)?.let { Text(it, Modifier.align(Alignment.TopCenter).background(Color.Black.copy(alpha = 0.7f)).padding(12.dp), EjectYellow, fontSize = 14.sp, lineHeight = 20.sp) }
        }
    }
    Column(Modifier.fillMaxSize().imePadding()) {
        TopBar(act::back, { Title("Совместный просмотр") }) { microphone() }
        picture(Modifier.fillMaxWidth().aspectRatio(16f / 9))
        LazyColumn(Modifier.fillMaxWidth().weight(1f).testTag("queue"), contentPadding = PaddingValues(bottom = 24.dp)) {
            val trouble = siteTrouble(view.news, item)
            if (trouble != null) item("news") { SiteNote(trouble, view.news!!, item!!.link!!.url) }
            if (watching != null) item("controls") { Controls(view, watching, item, act) { toggle(52) } }
            item("link") {
                Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 8.dp), Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
                    Field(
                        view.draft, act::draft, "Ссылка на видео", Modifier.weight(1f), placeholder = "YouTube, Rutube, VK Видео…",
                        keyboard = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Uri, imeAction = ImeAction.Done), actions = KeyboardActions { act.add() },
                    )
                    if (view.adding) Box(Modifier.size(48.dp), Alignment.Center) { CircularProgressIndicator(Modifier.size(22.dp), colors.accent, 2.dp) }
                    else IconAction(Icons.Attach, "Добавить в очередь", act::add, tint = colors.online, enabled = view.draft.isNotBlank())
                }
            }
            if (!watching?.videos.isNullOrEmpty()) item("queue") { Subtitle("Очередь · ${watching.videos.size}") }
            items(watching?.videos.orEmpty(), { it.id }) { Queued(it, it.id == item?.id, view, act) }
            item("about") {
                Hint(
                    "Подойдут YouTube, Rutube, VK Видео, Vimeo и прямые ссылки на MP4 и WebM. Ролик идёт с самого сайта, места в Звезде не занимает. Загрузить свой файл можно на сайте Quazar.",
                    Modifier.padding(horizontal = 16.dp, vertical = 12.dp).navigationBarsPadding(),
                )
            }
        }
    }
}

/** Почему ролик не идёт и что с этим делать; null — всё в порядке. */
private fun siteTrouble(news: SiteNews?, item: WatchItem?): String? = when {
    news == null || item?.link == null -> null
    news.error != null -> "${news.error}."
    news.silent -> "Плеер ${item.link?.provider?.let(::siteName) ?: "сайта"} не отвечает. Возможно, этот сайт не открывается в вашей сети."
    news.tap -> "Плеер ждёт вашего нажатия: нажмите на само видео, и оно догонит остальных."
    else -> null
}

@Composable
private fun SiteNote(text: String, news: SiteNews, address: String) = Column(Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp).semantics { liveRegion = LiveRegionMode.Polite }) {
    val browser = LocalUriHandler.current
    Text(text, color = EjectYellow, fontSize = 14.sp, lineHeight = 20.sp)
    if (!news.tap) LinkButton("Открыть на сайте", { browser.openUri(address) })
}

@Composable
private fun Controls(view: WatchView, watching: Watching, item: WatchItem?, act: WatchActs, toggle: @Composable () -> Unit) = Column(Modifier.padding(top = 12.dp)) {
    val video = watching.video
    val total = view.news?.duration ?: video?.duration ?: 0.0
    var at by remember(watching) { mutableDoubleStateOf(watching.position()) }
    LaunchedEffect(watching) { while (video?.playing == true) { delay(500); at = watching.position() } }
    var dragged by remember(item?.id) { mutableStateOf<Float?>(null) }
    if (item != null) Text(item.name, Modifier.padding(horizontal = 16.dp), fontSize = 17.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
    if (item != null) Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp, top = 8.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        toggle()
        val shown = dragged?.toDouble() ?: at
        Column(Modifier.weight(1f)) {
            Slider(
                shown.toFloat().coerceIn(0f, total.toFloat().coerceAtLeast(1f)), { dragged = it }, Modifier.fillMaxWidth().semantics { contentDescription = "Перемотка для всех" },
                enabled = view.can && total > 0, valueRange = 0f..total.toFloat().coerceAtLeast(1f), onValueChangeFinished = { dragged?.let { act.seek(it.toDouble()) }; dragged = null },
                colors = SliderDefaults.colors(thumbColor = colors.accent, activeTrackColor = colors.accent, inactiveTrackColor = colors.surfaceHigh),
            )
            Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), Arrangement.SpaceBetween) {
                Text(Content.duration(shown), color = colors.muted, fontSize = 13.sp)
                if (total > 0) Text(Content.duration(total), color = colors.muted, fontSize = 13.sp)
            }
        }
        IconAction(Icons.Next, "Следующий ролик", act::next, enabled = view.can && !view.busy)
    }
    if (item != null) Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        Column {
            Text("Громкость", fontSize = 15.sp, lineHeight = 20.sp)
            Text(if (view.deaf) "звук выключен" else "только у вас", color = colors.muted, fontSize = 13.sp, lineHeight = 17.sp)
        }
        Slider(
            view.volume, act::volume, Modifier.weight(1f).semantics { contentDescription = "Громкость видео у вас" }, enabled = !view.deaf,
            colors = SliderDefaults.colors(thumbColor = colors.accent, activeTrackColor = colors.accent, inactiveTrackColor = colors.surfaceHigh),
        )
    }
    if (video != null) {
        if (view.leads) Row(
            Modifier.fillMaxWidth().toggleable(video.shared, !view.busy, Role.Switch) { act.share(it) }.heightIn(min = 56.dp).padding(horizontal = 16.dp),
            Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
        ) { Text("Управлять могут все", Modifier.weight(1f), fontSize = 15.sp); Switch(video.shared, null) }
        else Hint((view.leader?.let { "Ведущий: $it. " } ?: "") + if (video.shared) "Управлять могут все." else "Пауза, перемотка и выбор ролика — у ведущего.", Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
    }
}

@Composable
private fun Queued(item: WatchItem, now: Boolean, view: WatchView, act: WatchActs) = Row(
    Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 2.dp).clip(RoundedCornerShape(16.dp)).background(if (now) colors.surfaceHigh else Color.Transparent)
        .clickable(view.can && !view.busy && !now, onClickLabel = "Смотреть", role = Role.Button) { act.select(item) }.heightIn(min = 60.dp).padding(start = 12.dp),
    Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
) {
    Icon(if (now) Icons.Play else Icons.Watch, null, Modifier.size(20.dp), if (now) colors.online else colors.muted)
    Column(Modifier.weight(1f).padding(vertical = 8.dp)) {
        Text(item.name, fontSize = 15.sp, lineHeight = 20.sp, fontWeight = if (now) FontWeight.SemiBold else FontWeight.Normal, maxLines = 2, overflow = TextOverflow.Ellipsis)
        val from = item.link.let { if (it == null) "Файл Звезды" else siteName(it.provider) ?: "Файл по ссылке" }
        Text(listOfNotNull("Сейчас".takeIf { now }, from, item.duration?.let(Content::duration)).joinToString(" · "), color = colors.muted, fontSize = 13.sp, lineHeight = 18.sp)
    }
    // Файл из Звезды удаляется насовсем — это оставляем сайту.
    if (item.link != null && (view.can || item.addedBy == view.myId)) IconAction(Icons.Close, "Убрать из очереди: ${item.name}", { act.remove(item) }, tint = colors.muted, enabled = !view.busy)
}

private fun siteName(provider: String) = mapOf("youtube" to "YouTube", "rutube" to "Rutube", "vk" to "VK Видео", "vimeo" to "Vimeo")[provider]
