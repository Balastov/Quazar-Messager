package ru.quazarmsg.next

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Shader
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.app.RemoteInput
import androidx.core.graphics.createBitmap
import androidx.core.graphics.drawable.IconCompat
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.Content
import ru.quazarmsg.core.chat.Payloads
import ru.quazarmsg.core.chat.SessionState
import ru.quazarmsg.core.star.StarRead
import java.time.OffsetDateTime

/**
 * Уведомления о сообщениях. Сервер присылает только «в таком-то чате сообщение от такого-то»
 * (backend/app/core/fcm.py); текст приложение забирает и расшифровывает само, мимо Google. Сообщения Спутников
 * приходят сразу с текстом. Чат, Спутник или ветка — одна карточка с последними сообщениями. Прежние берём из самой карточки, а не с диска.
 */
class Notices(private val app: QuazarApp) {
    private val manager = NotificationManagerCompat.from(app)
    private val changes = Mutex()
    /** Карточки, где ещё показываем отправленный ответ. */
    private val answering = HashSet<Place>()
    /**
     * Что мы только что показали или убрали (null). Система делает это не сразу, и в первые мгновения
     * спрашивать у неё рано: второе сообщение подряд затёрло бы первое. Менять только под changes.
     */
    private val fresh = HashMap<Place, Fresh>()
    private class Fresh(val card: Notification?) { val at = SystemClock.elapsedRealtime() }

    init {
        manager.createNotificationChannelsCompat(listOf(
            NotificationChannelCompat.Builder(MESSAGES, NotificationManagerCompat.IMPORTANCE_HIGH)
                .setName("Сообщения").setDescription("Личные чаты, группы и Звёзды").build(),
            // Такие уведомления в фоне показывает сама система; имя канала назначает сервер.
            NotificationChannelCompat.Builder("rooms", NotificationManagerCompat.IMPORTANCE_HIGH)
                .setName("Комнаты").setDescription("Приглашения в Комнаты и стук в дверь").build(),
            NotificationChannelCompat.Builder(GENERAL, NotificationManagerCompat.IMPORTANCE_DEFAULT)
                .setName("Прочее").setDescription("Встречи и вход на новом устройстве").build(),
        ))
    }

    /** Разрешены ли сообщения в настройках Android. */
    val allowed: Boolean get() = manager.areNotificationsEnabled() &&
        manager.getNotificationChannelCompat(MESSAGES)?.importance != NotificationManagerCompat.IMPORTANCE_NONE

    /** Android 13+: разрешение ещё не дали. */
    val needsPermission: Boolean get() = Build.VERSION.SDK_INT >= 33 &&
        app.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED

    /** Пришло от сервера. Звонки показывает CallCenter. */
    suspend fun receive(data: Map<String, String>) {
        val place = (if (data["kind"] == "inbox") null else Place.of(data::get)) ?: return
        val account = app.signedIn() ?: return
        if (isOpen(account, place)) return
        // Текст Спутников сервер видит и присылает сразу: сквозного шифрования в Звёздах нет.
        val message = if (place is Place.Chat) data["messageId"]?.let { id -> attempt(FETCH_MS) { account.incoming(place.id, id) } } else null
        val text = if (place is Place.Chat) message?.let(::words) else data["body"]?.let { Payloads.encodeText(it) }?.let(::words)
        val face = attempt(FACE_MS) { face(account, place, data) }
        changes.withLock {
            // Пока ходили на сервер, чат могли открыть, а вход — завершить.
            if (isOpen(account, place) || (app.messenger.session.value as? SessionState.SignedIn)?.account !== account) return
            val name = data["sender"] ?: data["title"] ?: "Quazar"
            val sender = Person.Builder().setName(name).setKey(data["senderId"] ?: name).setIcon(face).build()
            val style = shown(place) ?: newStyle(place, data)
            style.addMessage(text ?: UNREAD, time(data["sentAt"]), sender)
            answering -= place
            post(place, data, style, quiet = false, expires = message?.expiresAt)
        }
    }

    private fun isOpen(account: Account, place: Place) = when (place) {
        is Place.Chat -> account.openChat == place.id
        is Place.Star -> account.stars.isOpen(place.channelId, place.root)
        is Place.Cabinet -> false
    }

    /**
     * Готовое уведомление. Через Firebase сюда попадает, только пока приложение на экране: в фоне такое показывает сама система.
     * Нажатие ведёт туда же, куда и у неё: данные разбирает MainActivity.
     */
    suspend fun plain(title: String, text: String?, channel: String? = null, tag: String? = null, data: Map<String, String> = emptyMap()) = changes.withLock {
        val open = Intent(app, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        data.forEach { (key, value) -> open.putExtra(key, value) }
        show(tag ?: "general", base(channel?.takeIf { manager.getNotificationChannelCompat(it) != null } ?: GENERAL).setContentTitle(title).setContentText(text).setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(app, tag.hashCode(), open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)).build())
    }

    /** Ответ из шторки ушёл: показываем его и убираем карточку. Сразу нельзя — система ещё крутит «отправляется». */
    suspend fun answered(place: Place, data: Map<String, String>, text: String, markRead: suspend () -> Unit) {
        changes.withLock { answering += place; repost(place, data) { addMessage(text, System.currentTimeMillis(), null as Person?) } }
        try { markRead(); delay(ANSWER_MS) } finally {
            withContext(NonCancellable) {
                changes.withLock {
                    // Пока показывали ответ, могло прийти новое сообщение (receive): такую карточку не трогаем.
                    if (answering.remove(place)) hide(place)
                }
            }
        }
    }

    /** Чаты прочитаны здесь или на другом устройстве. */
    suspend fun read(chats: Set<String>) = changes.withLock { (chats.map(Place::Chat) - answering).forEach(::hide) }

    /** То же в Звёздах. О прочитанных ветках другое устройство не сообщает: их карточки убирает только сам человек. */
    suspend fun read(stars: StarRead) = changes.withLock {
        val cards = manager.activeNotifications.mapNotNullTo(HashSet()) { Place.of(it.tag) } + fresh.filterValues { it.card != null }.keys
        cards.filterIsInstance<Place.Star>().filter { it !in answering && if (stars.others) it.root == null && it.channelId !in stars.ids else (it.root ?: it.channelId) in stars.ids }.forEach(::hide)
    }

    /** С ответом что-то не так: та же карточка, тихо, с объяснением. */
    suspend fun explain(place: Place, data: Map<String, String>, text: String?, why: String) = changes.withLock {
        repost(place, data) {
            text?.let { addMessage(it, System.currentTimeMillis(), null as Person?) }
            addMessage(why, System.currentTimeMillis(), Person.Builder().setName(OURSELVES).build())
        }
    }

    suspend fun cancel(place: Place) = changes.withLock { hide(place) }
    suspend fun cancelAll() = changes.withLock { fresh.keys.toList().forEach(::hide); manager.cancelAll() }

    private fun hide(place: Place) { fresh[place] = Fresh(null); manager.cancel(place.key, ID) }

    /** Открывает чат или Спутник по нажатию. */
    fun openIntent(place: Place): Intent = Intent(app, MainActivity::class.java).setAction(OPEN).putExtra(PLACE, place.key)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    private fun words(message: Message): String = words(message.payload)
    private fun words(payload: String): String = when (val content = Payloads.open(payload).content) {
        Content.Locked -> UNREAD
        else -> content.preview().ifBlank { UNREAD }
    }

    private fun newStyle(place: Place, data: Map<String, String>) = NotificationCompat.MessagingStyle(Person.Builder().setName("Вы").setKey("me").build()).also {
        val group = data["chatType"] == "group"
        if (group) it.conversationTitle = data["chatName"] ?: "Группа"
        if (place is Place.Star) it.conversationTitle = listOfNotNull(data["starName"], data["channelName"], "ветка".takeIf { place.root != null }).joinToString(" · ").ifEmpty { "Созвездие" }
        it.isGroupConversation = group || place is Place.Star
    }

    /** Что сейчас в карточке чата, без прежних объяснений. */
    private fun shown(place: Place): NotificationCompat.MessagingStyle? {
        fresh.values.removeAll { SystemClock.elapsedRealtime() - it.at > FRESH_MS }
        val recent = fresh[place]
        val old = (if (recent != null) recent.card else manager.activeNotifications.firstOrNull { it.tag == place.key && it.id == ID }?.notification) ?: return null
        return NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(old)?.also { style ->
            // По имени: ключ человека Android 8 не сохраняет.
            style.messages.removeAll { it.person?.name == OURSELVES }
        }
    }

    private fun repost(place: Place, data: Map<String, String>, change: NotificationCompat.MessagingStyle.() -> Unit) =
        post(place, data, (shown(place) ?: newStyle(place, data)).also(change), quiet = true)

    private fun post(place: Place, data: Map<String, String>, style: NotificationCompat.MessagingStyle, quiet: Boolean, expires: String? = null) {
        val builder = base(MESSAGES).setStyle(style).setCategory(NotificationCompat.CATEGORY_MESSAGE).setAutoCancel(true).setOnlyAlertOnce(quiet)
            .setWhen(style.messages.lastOrNull()?.timestamp ?: System.currentTimeMillis()).setShowWhen(true)
            .setContentIntent(PendingIntent.getActivity(app, place.hashCode(), openIntent(place), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
        if (writable(place, data)) builder.addAction(
            NotificationCompat.Action.Builder(R.drawable.ic_stat_quazar, "Ответить", action(NoticeActions.REPLY, place, data))
                .addRemoteInput(RemoteInput.Builder(NoticeActions.TEXT).setLabel("Сообщение").build())
                .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY).setShowsUserInterface(false).build(),
        )
        builder.addAction(
            NotificationCompat.Action.Builder(R.drawable.ic_stat_quazar, "Прочитано", action(NoticeActions.READ, place, data))
                .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_MARK_AS_READ).setShowsUserInterface(false).build(),
        )
        // Исчезающее сообщение не должно пережить свой срок в шторке.
        expires?.let { builder.setTimeoutAfter((time(it) - System.currentTimeMillis()).coerceAtLeast(1)) }
        val card = builder.build()
        fresh[place] = Fresh(card)
        show(place.key, card)
    }

    /** Можно ли ответить: в новостях и в Спутниках-объявлениях пишут не все. */
    private fun writable(place: Place, data: Map<String, String>): Boolean {
        if (place !is Place.Star) return data["chatType"] != "news"
        val star = app.account?.stars?.stars?.value?.get(place.starId) ?: return true
        val channel = star.channels.firstOrNull { it.id == place.channelId } ?: return true
        return place.root != null || !channel.announcement || star.isAdmin && channel.sharedFrom == null
    }

    private fun base(channel: String) = NotificationCompat.Builder(app, channel)
        .setSmallIcon(R.drawable.ic_stat_quazar).setColor(ACCENT).setPriority(NotificationCompat.PRIORITY_HIGH)

    private fun action(name: String, place: Place, data: Map<String, String>): PendingIntent {
        val intent = Intent(app, NoticeActions::class.java).setAction(name).putExtra(PLACE, place.key)
            .putExtra(NoticeActions.DATA, Bundle().apply { data.forEach { (key, value) -> putString(key, value) } })
        // В ответ система дописывает набранный текст — такому намерению нужно быть изменяемым.
        val kind = if (name == NoticeActions.REPLY && Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE
            else if (name == NoticeActions.REPLY) 0 else PendingIntent.FLAG_IMMUTABLE
        return PendingIntent.getBroadcast(app, place.hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT or kind)
    }

    @SuppressLint("MissingPermission") // Без разрешения система просто ничего не покажет.
    private fun show(tag: String, notification: Notification) { if (!needsPermission) manager.notify(tag, ID, notification) }

    private suspend fun face(account: Account, place: Place, data: Map<String, String>): IconCompat? {
        val path = when (place) {
            is Place.Chat -> account.chats.value.firstOrNull { it.id == place.id }?.members?.firstOrNull { it.user.id == data["senderId"] }?.user
            // Кто именно написал, сервер в Звёздах не сообщает, только имя. Однофамильцев не путаем: лучше без лица.
            is Place.Star -> account.stars.stars.value[place.starId]?.members?.singleOrNull { it.user.title == data["sender"] }?.user
            is Place.Cabinet -> null
        }?.avatarUrl ?: return null
        val picture = app.pictures.avatar(account, path) as? Picture.Ready ?: return null
        return IconCompat.createWithBitmap(round(picture.image.asAndroidBitmap()))
    }

    private fun round(source: Bitmap): Bitmap {
        val side = minOf(source.width, source.height)
        val out = createBitmap(side, side)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = BitmapShader(source, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply {
                setLocalMatrix(android.graphics.Matrix().apply { setTranslate((side - source.width) / 2f, (side - source.height) / 2f) })
            }
        }
        Canvas(out).drawCircle(side / 2f, side / 2f, side / 2f, paint)
        return out
    }

    private suspend fun <T> attempt(ms: Long, block: suspend () -> T): T? =
        try { withTimeoutOrNull(ms) { block() } } catch (e: CancellationException) { throw e } catch (_: Exception) { null }

    private fun time(value: String?): Long =
        runCatching { OffsetDateTime.parse(value).toInstant().toEpochMilli() }.getOrDefault(System.currentTimeMillis())

    companion object {
        const val OPEN = "ru.quazarmsg.next.OPEN_CHAT"
        const val PLACE = "place"
        const val MESSAGES = "messages"
        private const val GENERAL = "general"
        private const val UNREAD = "Новое сообщение"
        private const val OURSELVES = BuildConfig.TITLE
        private const val ID = 1
        const val ACCENT = 0xFFA855F7.toInt()
        /** На всё про всё Android даёт разбуженному приложению секунд двадцать, старый — десять. */
        private const val FETCH_MS = 6_000L
        private const val FACE_MS = 2_000L
        private const val ANSWER_MS = 1_500L
        private const val FRESH_MS = 2_000L
    }
}
