package ru.quazarmsg.next

import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.os.Build
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.net.toUri
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import ru.quazarmsg.core.SiteLink
import ru.quazarmsg.core.api.ClientInfo
import ru.quazarmsg.core.call.CallLines
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.Messenger
import ru.quazarmsg.core.chat.PasskeyDevice
import ru.quazarmsg.core.chat.SecretStore
import ru.quazarmsg.core.chat.SessionState
import ru.quazarmsg.core.crypto.JvmCrypto
import ru.quazarmsg.core.okHttpEngine
import ru.quazarmsg.core.room.RoomLines
import java.io.File

/** То, что живёт дольше экранов: ядро, картинки, отчёты. */
open class QuazarApp : Application() {
    lateinit var reports: Reports private set
    lateinit var messenger: Messenger private set
    lateinit var pictures: Pictures private set
    val stickers = Stickers()
    lateinit var appearance: Appearance private set
    lateinit var files: Files private set
    lateinit var voices: Voices private set
    lateinit var notices: Notices private set
    lateinit var pushes: Pushes private set
    lateinit var center: CallCenter private set
    /** null — это Quazar Next: он сам не обновляется. */
    val updates by lazy { if (BuildConfig.REPLACES) Updates(this, scope) else null }

    /** Звук звонков. Проверки на компьютере подменяют: там нет WebRTC. */
    open val lines: CallLines by lazy { WebRtc(this) }

    /** Голос в Комнатах. */
    open val roomLines: RoomLines by lazy { LiveKitRooms(this) }

    /** Сбой одной задачи не закрывает приложение, но попадает в отчёт. */
    val scope by lazy { CoroutineScope(SupervisorJob() + Dispatchers.Default + CoroutineExceptionHandler { _, e -> reports.add("Сбой в фоне", e) }) }

    private val _returns = Channel<Uri>(Channel.CONFLATED)
    /** Возвраты из браузера после входа через Яндекс или Битрикс24. */
    val returns = _returns.receiveAsFlow()
    fun returned(link: Uri) {
        // Вошедшему ссылка не нужна: иначе она дождалась бы выхода и показала бы ошибку.
        if (messenger.session.value !is SessionState.SignedIn) _returns.trySend(link)
    }

    private val _opens = Channel<Place>(Channel.CONFLATED)
    /** Чаты и Спутники, которые просят открыть нажатием на уведомление. */
    val opens = _opens.receiveAsFlow()
    fun open(place: Place) { _opens.trySend(place) }

    private val _roomAsked = Channel<Unit>(Channel.CONFLATED)
    /** Нажали на уведомление о Комнате, в которой мы сейчас. */
    val roomAsked = _roomAsked.receiveAsFlow()
    fun openRoom() { _roomAsked.trySend(Unit) }

    /** Чем поделились из другого приложения и ещё не отдали в чат. */
    val shared = MutableStateFlow<Shared?>(null)

    /** Ссылка с сайта, которую просят открыть; приглашение ждёт, пока человек войдёт. */
    val link = MutableStateFlow<SiteLink?>(null)

    /**
     * Страница нашего сайта вкладкой браузера. Браузер называем прямо: иначе Android вернул бы ссылку нам же.
     * false — браузера с вкладками нет. Проверки подменяют.
     */
    var openInBrowser: (Context, String) -> Boolean = { context, url ->
        val browser = CustomTabsClient.getPackageName(context, null)
        if (browser != null) CustomTabsIntent.Builder().setShowTitle(true).build().apply { intent.setPackage(browser) }.launchUrl(context, url.toUri())
        browser != null
    }

    /** Страница входа — вкладкой браузера поверх приложения. Проверки подменяют. */
    var openPage: (Context, String, Int) -> Unit = { context, url, scheme ->
        CustomTabsIntent.Builder().setColorScheme(scheme).setShowTitle(true).build().launchUrl(context, url.toUri())
    }

    /** Отдать текст другому приложению. Проверки подменяют. */
    var sendAway: (Context, String) -> Unit = { context, text ->
        context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), null))
    }

    /** Окно «подтвердите отпечатком»; null — телефон ключей доступа не умеет (они с Android 9). Проверки подменяют. */
    var passkeys: ((Activity) -> PasskeyDevice)? = if (Build.VERSION.SDK_INT >= 28) ::SystemPasskeys else null

    override fun onCreate() {
        super.onCreate()
        reports = Reports(File(filesDir, "errors.txt")).also(Reports::install)
        appearance = Appearance(this)
        pictures = Pictures()
        messenger = Messenger(
            okHttpEngine(), BuildConfig.SERVER,
            ClientInfo("android-native/${BuildConfig.VERSION_NAME}", "QuazarAndroid/${BuildConfig.VERSION_NAME} (Android ${Build.VERSION.RELEASE}; ${asciiModel()})"),
            openStore(), FileBlobs(File(cacheDir, "blobs")), JvmCrypto, scope,
            // Нас могло разбудить уведомление: соединяемся, только когда приложение на экране.
            awake = false, lines = { servers, events -> lines.open(servers, events) }, roomLines = { events -> roomLines.open(events) },
        )
        files = Files(this)
        voices = Voices(this)
        notices = Notices(this)
        pushes = Pushes(this)
        center = CallCenter(this)
        scope.launch { files.clear() }
        scope.launch {
            // До входа: он мог достаться от прежнего приложения. Не вышло — повторим при следующем запуске.
            try { OldQuazar(this@QuazarApp).handOver { old -> messenger.takeOver(old); appearance.inherit(old.theme); pushes.inherit(old.pushAddress) } }
            catch (e: CancellationException) { throw e } catch (e: Exception) { reports.add("Переезд с прежнего приложения", e) }
            messenger.restore()
        }
        scope.launch { messenger.session.collect { if (it is SessionState.SignedOut) { pictures.clear(); files.clear(); withContext(Dispatchers.Main) { voices.stop() } } } }
        scope.launch { pushes.follow() }
        scope.launch { center.follow() }
        scope.launch {
            messenger.session.collectLatest { s -> (s as? SessionState.SignedIn)?.account?.read?.collect { notices.read(it) } }
        }
        scope.launch {
            messenger.session.collectLatest { s -> (s as? SessionState.SignedIn)?.account?.stars?.read?.collect { notices.read(it) } }
        }
        followConnection()
    }

    /** Проверки на компьютере подменяют: там нет Android Keystore. */
    protected open fun openStore(): SecretStore = DeviceStore(File(filesDir, "store"))

    val account: Account? get() = (messenger.session.value as? SessionState.SignedIn)?.account

    /** На экране соединение держим всегда; в фоне отпускаем через полминуты. */
    private fun followConnection() {
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            private var leaving: Job? = null
            override fun onStart(owner: LifecycleOwner) {
                val previous = leaving
                scope.launch { previous?.cancel(); previous?.join(); messenger.wake() }
                updates?.look()
            }
            override fun onStop(owner: LifecycleOwner) {
                leaving = scope.launch {
                    if (account?.outbox?.value.orEmpty().any { it.error == null }) OutboxJob.schedule(this@QuazarApp)
                    delay(BACKGROUND_MS)
                    // Разговор идёт и в фоне.
                    account?.run { combine(calls.now, rooms.now) { call, room -> call == null && room == null }.first { it } }
                    messenger.sleep()
                }
            }
        })
        (getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager)
            .registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    // Сеть появилась, пока приложение на экране: переподключаемся сразу, не дожидаясь паузы.
                    if (ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.STARTED)) { scope.launch { messenger.wake() }; updates?.look() }
                }
            })
    }

    /** Заголовок запроса — только латиница. */
    private fun asciiModel() = Build.MODEL.filter { it in ' '..'~' && it != ')' && it != '(' }.ifBlank { "phone" }

    private companion object { const val BACKGROUND_MS = 30_000L }
}

/** Как показать это устройство на другом при передаче ключей. */
fun deviceName(): String = "Quazar на ${Build.MODEL}".take(64)
