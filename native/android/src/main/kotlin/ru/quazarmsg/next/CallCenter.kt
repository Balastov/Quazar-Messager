package ru.quazarmsg.next

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.media.ToneGenerator
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import ru.quazarmsg.core.call.Call
import ru.quazarmsg.core.call.CallPhase
import ru.quazarmsg.core.call.CallPush
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.SessionState
import ru.quazarmsg.core.room.Stay
import ru.quazarmsg.core.room.StayPhase
import kotlin.time.Instant

/**
 * Звонок глазами телефона: рингтон, экран поверх блокировки, уведомления, динамик и гудки. Сам ход звонка — в ядре
 * (Calls). Quazar на экране — звоним сами и открываем экран звонка; иначе это делает уведомление.
 */
class CallCenter(private val app: QuazarApp) {
    val audio = CallAudio(app)
    private val ringer = Ringer(app)
    private val manager = NotificationManagerCompat.from(app)
    /** Что показано сейчас. Менять только на главном потоке. */
    private var shown: Call? = null
    /** Звонит уведомление, а не мы. */
    private var posted: String? = null
    private var pushed: Map<String, String> = emptyMap()

    private val visible get() = ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)

    init {
        manager.createNotificationChannelsCompat(listOf(
            NotificationChannelCompat.Builder(INCOMING, NotificationManagerCompat.IMPORTANCE_HIGH).setName("Звонки").setDescription("Входящие звонки")
                .setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                    AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                .setVibrationEnabled(true).setVibrationPattern(Ringer.BUZZ).build(),
            NotificationChannelCompat.Builder(ONGOING, NotificationManagerCompat.IMPORTANCE_LOW).setName("Идущий разговор").setDescription("Пока вы говорите, здесь кнопка «Завершить»").build(),
            NotificationChannelCompat.Builder(MISSED, NotificationManagerCompat.IMPORTANCE_DEFAULT).setName("Пропущенные звонки").build(),
        ))
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            // Свернули Quazar, пока он звонил: дальше звонит уведомление.
            override fun onStop(owner: LifecycleOwner) { shown?.takeIf { ringer.ringing }?.let { ringer.stop(); post(it) } }
        })
    }

    suspend fun follow(): Unit = app.messenger.session.collectLatest { session ->
        val account = (session as? SessionState.SignedIn)?.account ?: return@collectLatest
        try {
            coroutineScope {
                launch(Dispatchers.Main) { account.calls.now.collect(::show) }
                launch(Dispatchers.Main) { account.rooms.now.collect(::sit) }
                launch(Dispatchers.Main) { account.rooms.raised.collect { audio.tone(ToneGenerator.TONE_PROP_BEEP2, 250) } }
                // Кто-то новый в Очереди «Путеводной».
                launch(Dispatchers.Main) { account.guides.arrived.collect { audio.tone(ToneGenerator.TONE_PROP_BEEP2, 250) } }
                launch { account.calls.unanswered.collect { missed(account, it) } }
            }
        } finally { withContext(kotlinx.coroutines.NonCancellable + Dispatchers.Main) { show(null); sit(null) } }
    }

    /** Позвонить. Микрофон уже разрешён, а context — экран: из фона Android звонить не даст. */
    fun call(context: Context, account: Account, chatId: String, peerId: String) {
        app.voices.stop()
        account.calls.start(chatId, peerId)
        open(context)
    }

    fun open(context: Context) = context.startActivity(Intent(context, CallActivity::class.java))

    /** Пришло уведомлением от сервера (backend/app/core/fcm.py). Приложение могло только что проснуться. */
    suspend fun receive(data: Map<String, String>) {
        val id = data["callId"] ?: return
        val account = app.signedIn() ?: return
        if (data["kind"] == "call_cancel") {
            account.calls.silenced(id)
            withContext(Dispatchers.Main) { show(account.calls.now.value) }
            missed(account, id)
            return
        }
        val push = push(data) ?: return
        withContext(Dispatchers.Main) { pushed = data }
        account.calls.ring(push)
        withContext(Dispatchers.Main) { show(account.calls.now.value) }
    }

    /** Кнопка нажата на уведомлении; если Quazar успели выгрузить, звонок поднимаем заново. */
    suspend fun restore(intent: Intent): Account? {
        val account = app.signedIn() ?: return null
        val data = KEYS.mapNotNull { key -> intent.getStringExtra(key)?.let { key to it } }.toMap()
        if (account.calls.now.value == null) push(data)?.let { account.calls.ring(it) }
        return account
    }

    private fun push(data: Map<String, String>): CallPush? = CallPush(
        data["callId"] ?: return null, data["chatId"] ?: return null, data["callerId"] ?: return null, data["callerName"], data["video"] == "1",
        Instant.fromEpochMilliseconds(data["endsAt"]?.toLongOrNull() ?: (System.currentTimeMillis() + 45_000)), data["declineToken"],
    )

    private fun show(call: Call?) {
        val before = shown
        shown = call
        val rings = call?.phase == CallPhase.Incoming
        if (!rings || before?.id != call?.id) { ringer.stop(); posted?.let { manager.cancel(it, RING_ID) }; posted = null }
        if (rings && (before?.id != call.id || before.phase != CallPhase.Incoming)) {
            if (visible) { ringer.start(); app.startActivity(Intent(app, CallActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } else post(call)
        }
        if (call?.ours == true) {
            // Звонок сменяет Комнату: звук начинаем заново, уже у уха.
            if (before?.ours != true) { app.voices.stop(); audio.end(); audio.begin(); CallService.start(app) }
            audio.video(call.camera || call.seen)
        } else if (before?.ours == true) audio.end()
        if (call?.phase == before?.phase && call?.id == before?.id && call?.ringing == before?.ringing) return
        when {
            // Гудки только когда у собеседника и правда звонит.
            call?.phase == CallPhase.Outgoing -> audio.tone(if (call.ringing) ToneGenerator.TONE_SUP_RINGTONE else null)
            call?.phase == CallPhase.Active -> audio.tone(ToneGenerator.TONE_PROP_ACK, 200)
            call?.phase == CallPhase.Ended && before?.ours == true -> audio.tone(ToneGenerator.TONE_PROP_PROMPT, 300)
            else -> audio.tone(null)
        }
    }

    private var room: Stay? = null

    /** Вошли в Комнату или вышли из неё. */
    private fun sit(stay: Stay?) {
        val before = room
        room = stay
        // Звонок уже забрал звук себе.
        if (shown?.ours == true) return
        if (stay != null && before == null) { app.voices.stop(); audio.begin(aloud = true); CallService.start(app) }
        // Микрофон разрешили уже внутри: службе нужно другое право.
        else if (stay != null && before?.trouble != null && stay.trouble == null) CallService.start(app)
        if (stay == null && before != null) audio.end()
        if (stay?.phase == StayPhase.Inside && before?.phase == StayPhase.Entering) audio.tone(ToneGenerator.TONE_PROP_ACK, 200)
    }

    // --- уведомления ---

    fun name(call: Call): String = person(call)?.title ?: call.name ?: "Собеседник"
    fun person(call: Call) = app.account?.chats?.value?.firstOrNull { it.id == call.chatId }?.members?.firstOrNull { it.user.id == call.peerId }?.user

    private fun screen(request: Int, action: String?, call: Call): PendingIntent = PendingIntent.getActivity(
        app, request, Intent(app, CallActivity::class.java).setAction(action).also { fill(it, call) }.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    private fun button(action: String, call: Call): PendingIntent = PendingIntent.getBroadcast(
        app, 0, Intent(app, CallActions::class.java).setAction(action).also { fill(it, call) }, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    private fun fill(intent: Intent, call: Call) {
        intent.putExtra("callId", call.id)
        if (pushed["callId"] == call.id) pushed.forEach { (key, value) -> intent.putExtra(key, value) }
    }

    @SuppressLint("MissingPermission") // Без разрешения система просто ничего не покажет.
    private fun post(call: Call) {
        if (app.notices.needsPermission) return
        val caller = Person.Builder().setName(name(call)).setImportant(true).build()
        val card = base(INCOMING, call).setCategory(NotificationCompat.CATEGORY_CALL).setPriority(NotificationCompat.PRIORITY_MAX)
            .setContentTitle(name(call)).setContentText(if (call.video) "Входящий видеозвонок" else "Входящий звонок")
            .setOngoing(true).setFullScreenIntent(screen(1, null, call), true).setTimeoutAfter(RING_MS)
            .setStyle(NotificationCompat.CallStyle.forIncomingCall(caller, button(CallActions.DECLINE, call), screen(2, CallActivity.ANSWER, call)).setIsVideo(call.video)).build()
        // Рингтон по кругу, пока не ответят или звонок не кончится.
        card.flags = card.flags or Notification.FLAG_INSISTENT
        posted = tag(call.id)
        manager.notify(tag(call.id), RING_ID, card)
    }

    /** Без него Android отключил бы микрофон, как только Quazar свернут. */
    fun ongoing(call: Call?): Notification {
        val now = call ?: Call("", "", "", CallPhase.Ended)
        val hangUp = button(CallActions.HANG_UP, now)
        val since = now.since
        val card = base(ONGOING, now).setCategory(NotificationCompat.CATEGORY_CALL).setOngoing(true).setSilent(true).setContentTitle(name(now))
            .setContentText(when { now.lost != null -> "Переподключаемся…"; since != null -> "Идёт разговор"; else -> "Соединяем…" })
            .setStyle(NotificationCompat.CallStyle.forOngoingCall(Person.Builder().setName(name(now)).setImportant(true).build(), hangUp))
        if (since != null) card.setWhen(since.toEpochMilliseconds()).setUsesChronometer(true)
        return card.build()
    }

    /** То же для Комнаты: слушать её и говорить можно, свернув Quazar. */
    fun ongoing(stay: Stay): Notification {
        val leave = PendingIntent.getBroadcast(app, 0, Intent(app, CallActions::class.java).setAction(CallActions.LEAVE), PendingIntent.FLAG_IMMUTABLE)
        val open = PendingIntent.getActivity(app, 0, Intent(app, MainActivity::class.java).setAction(MainActivity.ROOM).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        return NotificationCompat.Builder(app, ONGOING).setSmallIcon(R.drawable.ic_stat_quazar).setColor(Notices.ACCENT)
            .setCategory(NotificationCompat.CATEGORY_CALL).setOngoing(true).setSilent(true)
            .setContentTitle(stay.name.ifBlank { if (stay.work) "Комната" else "Планета" })
            .setContentText(when {
                stay.phase == StayPhase.Entering -> "Соединяем…"
                stay.phase == StayPhase.Lost -> "Переподключаемся…"
                stay.speaks -> "Вы внутри, микрофон включён"
                else -> "Вы внутри, вас не слышно"
            })
            .setContentIntent(open).addAction(0, if (stay.work) "Выйти из Комнаты" else "Покинуть Планету", leave).build()
    }

    private suspend fun missed(account: Account, id: String) {
        val record = try { withTimeoutOrNull(FETCH_MS) { account.calls.missed(id) } } catch (e: CancellationException) { throw e } catch (_: Exception) { null } ?: return
        if (app.notices.needsPermission) return
        val chat = account.chats.value.firstOrNull { it.id == record.chatId }
        val name = chat?.peer(account.myId)?.title ?: pushed["callerName"].takeIf { pushed["callId"] == id } ?: "Собеседник"
        val open = PendingIntent.getActivity(app, id.hashCode(), app.notices.openIntent(Place.Chat(record.chatId)), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        @SuppressLint("MissingPermission")
        manager.notify(tag(id), MISSED_ID, NotificationCompat.Builder(app, MISSED).setSmallIcon(R.drawable.ic_stat_quazar).setColor(Notices.ACCENT)
            .setContentTitle(name).setContentText("Пропущенный звонок").setCategory(NotificationCompat.CATEGORY_MISSED_CALL)
            .setAutoCancel(true).setOnlyAlertOnce(true).setContentIntent(open).build())
    }

    private fun base(channel: String, call: Call) = NotificationCompat.Builder(app, channel).setSmallIcon(R.drawable.ic_stat_quazar).setColor(Notices.ACCENT)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC).setContentIntent(screen(0, null, call))

    companion object {
        const val INCOMING = "calls"
        private const val ONGOING = "ongoing"
        const val MISSED = "missed"
        const val RING_ID = 2
        const val MISSED_ID = 3
        private const val RING_MS = 60_000L
        private const val FETCH_MS = 6_000L
        private val KEYS = listOf("callId", "chatId", "callerId", "callerName", "video", "endsAt", "declineToken")
        fun tag(id: String) = "call:$id"
    }
}

/** «Отклонить», «Завершить» и «Выйти из Комнаты» на уведомлении. */
class CallActions : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.applicationContext as QuazarApp
        if (intent.action == LEAVE) { app.account?.guides?.leave(); return }
        val id = intent.getStringExtra("callId") ?: return
        val pending = goAsync()
        app.scope.launch {
            try {
                val calls = app.signedIn()?.calls ?: return@launch
                if (intent.action == DECLINE) withTimeoutOrNull(9_000) { calls.decline(id, intent.getStringExtra("declineToken")) }
                else if (calls.now.value?.id == id) calls.hangUp()
            } finally { pending.finish() }
        }
    }

    companion object { const val DECLINE = "ru.quazarmsg.next.DECLINE"; const val HANG_UP = "ru.quazarmsg.next.HANG_UP"; const val LEAVE = "ru.quazarmsg.next.LEAVE" }
}

/** Держит разговор, пока Quazar свёрнут или экран погас. Останавливается сама, когда он кончился. */
class CallService : Service() {
    private var work: Job? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val app = application as QuazarApp
        val account = app.account
        val speaks = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        // В Комнату можно войти и слушателем: без права на микрофон такую службу Android не пустит.
        val kind = when { Build.VERSION.SDK_INT < 30 -> 0; speaks -> ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE; else -> ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK }
        // Показать уведомление Android требует, даже если звонок успел кончиться.
        try { ServiceCompat.startForeground(this, ID, card(app, account?.calls?.now?.value, account?.rooms?.now?.value), kind) }
        catch (e: RuntimeException) { app.reports.add("Звонок без уведомления", e); stopSelf(); return START_NOT_STICKY }
        work?.cancel()
        work = app.scope.launch(Dispatchers.Main) {
            if (account != null) combine(account.calls.now, account.rooms.now, ::Pair).first { (call, stay) ->
                val on = call?.ours == true || stay != null
                if (on) getSystemService(NotificationManager::class.java).notify(ID, card(app, call, stay))
                !on
            }
            ServiceCompat.stopForeground(this@CallService, ServiceCompat.STOP_FOREGROUND_REMOVE)
            stopSelf(startId)
        }
        return START_NOT_STICKY
    }

    private fun card(app: QuazarApp, call: Call?, stay: Stay?) = if (call?.ours != true && stay != null) app.center.ongoing(stay) else app.center.ongoing(call)

    override fun onDestroy() { work?.cancel(); super.onDestroy() }

    companion object {
        private const val ID = 4
        fun start(app: QuazarApp) {
            // Из фона Android службу не запустит, но туда звонок и не попадает: его начинают и принимают на экране.
            try { ContextCompat.startForegroundService(app, Intent(app, CallService::class.java)) } catch (e: IllegalStateException) { app.reports.add("Служба звонка", e) }
        }
    }
}
