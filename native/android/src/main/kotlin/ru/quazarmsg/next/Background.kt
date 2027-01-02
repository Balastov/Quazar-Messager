package ru.quazarmsg.next

import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import ru.quazarmsg.core.api.LiveLine
import ru.quazarmsg.core.chat.Account

/**
 * Связь в фоне для телефонов без сервисов Google (новые Huawei): Firebase туда не доставляет, и приложение само держит
 * линию уведомлений (LiveLine). Службе нужен постоянный значок, иначе Android закрыл бы приложение через минуту.
 */
class Background(private val app: QuazarApp) {
    private val prefs = app.getSharedPreferences("background", Context.MODE_PRIVATE)
    private val _on = MutableStateFlow(prefs.getBoolean("on", true))
    /** Выключатель в настройках. */
    val on: StateFlow<Boolean> = _on
    fun turn(on: Boolean) { prefs.edit { putBoolean("on", on) }; _on.value = on }

    private val _line = MutableStateFlow<LiveLine?>(null)
    val line: StateFlow<LiveLine?> = _line

    init {
        NotificationManagerCompat.from(app).createNotificationChannel(
            NotificationChannelCompat.Builder(CHANNEL, NotificationManagerCompat.IMPORTANCE_MIN).setName("Связь в фоне")
                .setDescription("Значок, с которым Android разрешает Quazar ждать звонки и сообщения").setShowBadge(false).build(),
        )
    }

    /** Держать линию, пока не отменят. */
    suspend fun hold(account: Account, address: String): Nothing = try {
        coroutineScope {
            val line = account.liveLine(address, BuildConfig.VERSION_NAME, SystemClock::elapsedRealtime) { push ->
                awake(HANDLE_MS) { app.pushed(push.data, push.title, push.text, push.channel, push.tag) }
            }
            _line.value = line
            waker(true)
            LineAlarm.schedule(app)
            LineService.start(app)
            // Связь пропала: не засыпаем, пока она не вернётся, но и не ждём её без сна дольше полминуты.
            launch {
                var held: PowerManager.WakeLock? = null
                try { line.connected.collect { on -> held?.let(::free); held = if (on) null else lock(LINK_MS) } } finally { held?.let(::free) }
            }
            line.run()
        }
    } finally { _line.value = null; rest() }

    /** Линия не нужна: вышли, выключили или есть сервисы Google. */
    fun rest() { waker(false); LineAlarm.cancel(app) }

    fun start() { if (_line.value != null) LineService.start(app) }

    /** Будить ли приложение по часам и после перезагрузки телефона. У остальных телефонов этого нет вовсе. */
    private fun waker(on: Boolean) = app.packageManager.setComponentEnabledSetting(ComponentName(app, LineAlarm::class.java),
        if (on) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DEFAULT, PackageManager.DONT_KILL_APP)

    private val power get() = app.getSystemService(PowerManager::class.java)
    private fun lock(ms: Long) = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "quazar:line").apply { setReferenceCounted(false); acquire(ms) }
    private fun free(lock: PowerManager.WakeLock) { if (lock.isHeld) lock.release() }
    private suspend fun awake(ms: Long, block: suspend () -> Unit) { val lock = lock(ms); try { block() } finally { free(lock) } }

    /** Android разрешил не засыпать: без этого спящему телефону сеть отключают. */
    val unrestricted: Boolean get() = power.isIgnoringBatteryOptimizations(app.packageName)

    @SuppressLint("BatteryLife") // Без сервисов Google иначе никак, и спрашиваем только на таких телефонах.
    fun askUnrestricted(context: Context) = open(context, Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.fromParts("package", app.packageName, null)))

    /** У Huawei и Honor свой список «Запуск приложений», и о нём Android ничего не знает. */
    val hasStartList: Boolean get() = Build.MANUFACTURER.lowercase() in setOf("huawei", "honor")

    fun openStartList(context: Context) {
        for ((pack, screen) in START_LISTS) if (open(context, Intent().setComponent(ComponentName(pack, screen)), orDetails = false)) return
        open(context, details())
    }

    private fun details() = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", app.packageName, null))

    private fun open(context: Context, intent: Intent, orDetails: Boolean = true): Boolean =
        // Такого экрана может не быть, а бывает, что он закрыт для чужих приложений.
        try { context.startActivity(intent); true } catch (_: RuntimeException) { orDetails && open(context, details(), orDetails = false) }

    internal fun card(): Notification = NotificationCompat.Builder(app, CHANNEL).setSmallIcon(R.drawable.ic_stat_quazar).setColor(Notices.ACCENT)
        .setContentTitle("${BuildConfig.TITLE} на связи").setContentText("Ждёт звонки и сообщения").setOngoing(true).setSilent(true).setShowWhen(false)
        .setPriority(NotificationCompat.PRIORITY_MIN).setCategory(NotificationCompat.CATEGORY_SERVICE)
        .setContentIntent(PendingIntent.getActivity(app, 0, Intent(app, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)).build()

    private companion object {
        const val CHANNEL = "line"
        const val HANDLE_MS = 60_000L
        const val LINK_MS = 30_000L
        /** EMUI и HarmonyOS, потом Honor; новые имена раньше старых. */
        val START_LISTS = listOf("com.huawei.systemmanager", "com.hihonor.systemmanager").flatMap { pack -> listOf(
            pack to "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
            pack to "com.huawei.systemmanager.appcontrol.activity.StartupAppControlActivity",
        ) }
    }
}

/** Только держит приложение запущенным; саму линию ведёт Background. Линии не стало — останавливается сама. */
class LineService : Service() {
    private var work: Job? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val app = application as QuazarApp
        val kind = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
        try { ServiceCompat.startForeground(this, ID, app.background.card(), kind) }
        catch (e: RuntimeException) { app.reports.add("Связь в фоне", e); stopSelf(); return START_NOT_STICKY }
        work?.cancel()
        work = app.scope.launch {
            // Android мог сам поднять закрытое приложение: вход ещё читается с диска.
            withTimeoutOrNull(WAIT_MS) { app.background.line.first { it != null } }
            app.background.line.first { it == null }
            stopSelf(startId)
        }
        return START_STICKY
    }

    override fun onDestroy() { work?.cancel(); super.onDestroy() }

    companion object {
        private const val ID = 5
        private const val WAIT_MS = 15_000L
        fun start(app: QuazarApp) {
            // Из фона Android пускает не всегда; тогда попробуем снова, когда приложение откроют или сработает будильник.
            try { ContextCompat.startForegroundService(app, Intent(app, LineService::class.java)) } catch (_: IllegalStateException) {}
        }
    }
}

/** Раз в десять минут, после перезагрузки телефона и обновления приложения: жива ли линия. */
class LineAlarm : BroadcastReceiver() {
    @SuppressLint("UnsafeProtectedBroadcastReceiver") // Снаружи его не позвать (exported=false), и делает он всегда одно и то же.
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.applicationContext as QuazarApp
        schedule(app)
        val pending = goAsync()
        app.scope.launch {
            try { withTimeoutOrNull(CHECK_MS) {
                val line = app.background.line.first { it != null }!!
                app.background.start()
                line.check()
                line.connected.first { it }
            } } finally { pending.finish() }
        }
    }

    companion object {
        private const val EVERY_MS = 10 * 60_000L
        private const val CHECK_MS = 8_000L
        private fun intent(app: QuazarApp) = PendingIntent.getBroadcast(app, 0, Intent(app, LineAlarm::class.java), PendingIntent.FLAG_IMMUTABLE)
        fun schedule(app: QuazarApp) = app.getSystemService(AlarmManager::class.java)
            .setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + EVERY_MS, intent(app))
        fun cancel(app: QuazarApp) = app.getSystemService(AlarmManager::class.java).cancel(intent(app))
    }
}
