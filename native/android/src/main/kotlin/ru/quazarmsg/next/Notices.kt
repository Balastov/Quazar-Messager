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
import java.time.OffsetDateTime

/**
 * Уведомления о сообщениях. Сервер присылает только «в таком-то чате сообщение от такого-то»
 * (backend/app/core/fcm.py); текст приложение забирает и расшифровывает само, мимо Google.
 * Чат — одна карточка с последними сообщениями. Прежние берём из самой карточки, а не с диска.
 */
class Notices(private val app: QuazarApp) {
    private val manager = NotificationManagerCompat.from(app)
    private val changes = Mutex()
    /** Карточки, где ещё показываем отправленный ответ. */
    private val answering = HashSet<String>()
    /**
     * Что мы только что показали или убрали (null). Система делает это не сразу, и в первые мгновения
     * спрашивать у неё рано: второе сообщение подряд затёрло бы первое. Менять только под changes.
     */
    private val fresh = HashMap<String, Fresh>()
    private class Fresh(val card: Notification?) { val at = SystemClock.elapsedRealtime() }

    init {
        manager.createNotificationChannelsCompat(listOf(
            NotificationChannelCompat.Builder(MESSAGES, NotificationManagerCompat.IMPORTANCE_HIGH)
                .setName("Сообщения").setDescription("Личные чаты и группы").build(),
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

    /** Пришло от сервера. Звонки показывает CallCenter, а Звёзд в этом приложении пока нет — о них не сообщаем. */
    suspend fun receive(data: Map<String, String>) {
        if (data["kind"] != "message") return
        val chatId = data["chatId"] ?: return
        val account = app.signedIn() ?: return
        if (account.openChat == chatId) return
        val message = data["messageId"]?.let { id -> attempt(FETCH_MS) { account.incoming(chatId, id) } }
        val face = attempt(FACE_MS) { face(account, chatId, data["senderId"]) }
        changes.withLock {
            // Пока ходили на сервер, чат могли открыть, а вход — завершить.
            if (account.openChat == chatId || (app.messenger.session.value as? SessionState.SignedIn)?.account !== account) return
            val sender = Person.Builder().setName(data["sender"] ?: data["title"] ?: "Quazar").setKey(data["senderId"] ?: "?").setIcon(face).build()
            val style = shown(chatId) ?: newStyle(data)
            style.addMessage(message?.let(::words) ?: UNREAD, time(data["sentAt"]), sender)
            answering -= chatId
            post(chatId, data, style, quiet = false, expires = message?.expiresAt)
        }
    }

    /** Готовое уведомление, пришедшее, пока приложение на экране: в фоне такое показывает сама система. */
    suspend fun plain(title: String?, text: String?) = changes.withLock {
        show("general", base(GENERAL).setContentTitle(title ?: "Quazar").setContentText(text).setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(app, 0, Intent(app, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)).build())
    }

    /** Ответ из шторки ушёл: показываем его и убираем карточку. Сразу нельзя — система ещё крутит «отправляется». */
    suspend fun answered(chatId: String, data: Map<String, String>, text: String, markRead: suspend () -> Unit) {
        changes.withLock { answering += chatId; repost(chatId, data) { addMessage(text, System.currentTimeMillis(), null as Person?) } }
        try { markRead(); delay(ANSWER_MS) } finally {
            withContext(NonCancellable) {
                changes.withLock {
                    // Пока показывали ответ, могло прийти новое сообщение (receive): такую карточку не трогаем.
                    if (answering.remove(chatId)) hide(chatId)
                }
            }
        }
    }

    /** Чаты прочитаны здесь или на другом устройстве. */
    suspend fun read(chats: Set<String>) = changes.withLock { (chats - answering).forEach(::hide) }

    /** С ответом что-то не так: та же карточка, тихо, с объяснением. */
    suspend fun explain(chatId: String, data: Map<String, String>, text: String?, why: String) = changes.withLock {
        repost(chatId, data) {
            text?.let { addMessage(it, System.currentTimeMillis(), null as Person?) }
            addMessage(why, System.currentTimeMillis(), Person.Builder().setName(OURSELVES).build())
        }
    }

    suspend fun cancel(chatId: String) = changes.withLock { hide(chatId) }
    suspend fun cancelAll() = changes.withLock { fresh.keys.toList().forEach(::hide); manager.cancelAll() }

    private fun hide(chatId: String) { fresh[chatId] = Fresh(null); manager.cancel(tag(chatId), ID) }

    /** Открывает чат по нажатию. */
    fun openIntent(chatId: String): Intent = Intent(app, MainActivity::class.java).setAction(OPEN).putExtra(CHAT, chatId)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    private fun words(message: Message): String = when (val content = Payloads.open(message.payload).content) {
        Content.Locked -> UNREAD
        else -> content.preview().ifBlank { UNREAD }
    }

    private fun newStyle(data: Map<String, String>) = NotificationCompat.MessagingStyle(Person.Builder().setName("Вы").setKey("me").build()).also {
        val group = data["chatType"] == "group"
        if (group) it.conversationTitle = data["chatName"] ?: "Группа"
        it.isGroupConversation = group
    }

    /** Что сейчас в карточке чата, без прежних объяснений. */
    private fun shown(chatId: String): NotificationCompat.MessagingStyle? {
        fresh.values.removeAll { SystemClock.elapsedRealtime() - it.at > FRESH_MS }
        val recent = fresh[chatId]
        val old = (if (recent != null) recent.card else manager.activeNotifications.firstOrNull { it.tag == tag(chatId) && it.id == ID }?.notification) ?: return null
        return NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(old)?.also { style ->
            // По имени: ключ человека Android 8 не сохраняет.
            style.messages.removeAll { it.person?.name == OURSELVES }
        }
    }

    private fun repost(chatId: String, data: Map<String, String>, change: NotificationCompat.MessagingStyle.() -> Unit) =
        post(chatId, data, (shown(chatId) ?: newStyle(data)).also(change), quiet = true)

    private fun post(chatId: String, data: Map<String, String>, style: NotificationCompat.MessagingStyle, quiet: Boolean, expires: String? = null) {
        val builder = base(MESSAGES).setStyle(style).setCategory(NotificationCompat.CATEGORY_MESSAGE).setAutoCancel(true).setOnlyAlertOnce(quiet)
            .setWhen(style.messages.lastOrNull()?.timestamp ?: System.currentTimeMillis()).setShowWhen(true)
            .setContentIntent(PendingIntent.getActivity(app, chatId.hashCode(), openIntent(chatId), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
        if (data["chatType"] != "news") builder.addAction(
            NotificationCompat.Action.Builder(R.drawable.ic_stat_quazar, "Ответить", action(NoticeActions.REPLY, chatId, data))
                .addRemoteInput(RemoteInput.Builder(NoticeActions.TEXT).setLabel("Сообщение").build())
                .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY).setShowsUserInterface(false).build(),
        )
        builder.addAction(
            NotificationCompat.Action.Builder(R.drawable.ic_stat_quazar, "Прочитано", action(NoticeActions.READ, chatId, data))
                .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_MARK_AS_READ).setShowsUserInterface(false).build(),
        )
        // Исчезающее сообщение не должно пережить свой срок в шторке.
        expires?.let { builder.setTimeoutAfter((time(it) - System.currentTimeMillis()).coerceAtLeast(1)) }
        val card = builder.build()
        fresh[chatId] = Fresh(card)
        show(tag(chatId), card)
    }

    private fun base(channel: String) = NotificationCompat.Builder(app, channel)
        .setSmallIcon(R.drawable.ic_stat_quazar).setColor(ACCENT).setPriority(NotificationCompat.PRIORITY_HIGH)

    private fun action(name: String, chatId: String, data: Map<String, String>): PendingIntent {
        val intent = Intent(app, NoticeActions::class.java).setAction(name).putExtra(CHAT, chatId)
            .putExtra(NoticeActions.DATA, Bundle().apply { data.forEach { (key, value) -> putString(key, value) } })
        // В ответ система дописывает набранный текст — такому намерению нужно быть изменяемым.
        val kind = if (name == NoticeActions.REPLY && Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE
            else if (name == NoticeActions.REPLY) 0 else PendingIntent.FLAG_IMMUTABLE
        return PendingIntent.getBroadcast(app, chatId.hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT or kind)
    }

    @SuppressLint("MissingPermission") // Без разрешения система просто ничего не покажет.
    private fun show(tag: String, notification: Notification) { if (!needsPermission) manager.notify(tag, ID, notification) }

    private suspend fun face(account: Account, chatId: String, senderId: String?): IconCompat? {
        val path = account.chats.value.firstOrNull { it.id == chatId }?.members?.firstOrNull { it.user.id == senderId }?.user?.avatarUrl ?: return null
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
        const val CHAT = "chat"
        const val MESSAGES = "messages"
        private const val GENERAL = "general"
        private const val UNREAD = "Новое сообщение"
        private const val OURSELVES = "Quazar Next"
        private const val ID = 1
        const val ACCENT = 0xFFA855F7.toInt()
        /** На всё про всё Android даёт разбуженному приложению секунд двадцать, старый — десять. */
        private const val FETCH_MS = 6_000L
        private const val FACE_MS = 2_000L
        private const val ANSWER_MS = 1_500L
        private const val FRESH_MS = 2_000L
        fun tag(chatId: String) = "chat:$chatId"
    }
}
