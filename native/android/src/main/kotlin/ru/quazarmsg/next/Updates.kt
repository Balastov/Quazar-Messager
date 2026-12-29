package ru.quazarmsg.next

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import androidx.core.content.edit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.security.DigestOutputStream
import java.security.MessageDigest
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter

/** percent — скачивается; error — не вышло, можно повторить. */
data class Update(val version: String, val percent: Int? = null, val error: String? = null)

/** Последнее «Позже»: о какой версии и когда. */
data class Later(val version: String, val at: Long)

/** Как звать обновиться: окном — один раз на версию, после «Позже» — плашкой раз в сутки. */
enum class Invite { Window, Strip;
    companion object {
        private const val DAY_MS = 24 * 60 * 60 * 1000L
        fun of(version: String, later: Later?, now: Long): Invite? = when {
            later?.version != version -> Window
            now - later.at !in 0 until DAY_MS -> Strip
            else -> null
        }
    }
}

/** Чем кончилась последняя проверка. */
enum class Lookup { None, Asking, Done, Failed }

/**
 * Обновление без магазина, как в прежнем приложении: сервер объявляет версию, мы скачиваем и проверяем файл, а ставит
 * его сама система, и только с той же подписью. У Quazar Next обновлений нет: его сборки скачивают по ссылке.
 */
class Updates(private val app: Context, private val scope: CoroutineScope, private val server: String = BuildConfig.SERVER, private val installed: Long = BuildConfig.VERSION_CODE.toLong(), private val packageOf: (File) -> Pair<String, Long>? = { read(app, it) }) {
    private data class Release(val version: String, val versionCode: Long, val url: String, val sha256: String)

    private val _available = MutableStateFlow<Update?>(null)
    /** Есть версия новее. */
    val available: StateFlow<Update?> = _available
    private val prefs = app.getSharedPreferences("updates", Context.MODE_PRIVATE)
    private val _later = MutableStateFlow(prefs.getString("later", null)?.let { Later(it, prefs.getLong("laterAt", 0)) })
    val later: StateFlow<Later?> = _later
    private val _lookup = MutableStateFlow(Lookup.None)
    val lookup: StateFlow<Lookup> = _lookup
    @Volatile private var release: Release? = null
    private var checkedAt = 0L
    private val asking = Mutex()
    /** Для отчёта об ошибке: молчаливый сбой проверки иначе не найти. */
    @Volatile var note: String = "не проверялись"
        private set
    private val dir = File(app.cacheDir, "updates")

    val allowed: Boolean get() = app.packageManager.canRequestPackageInstalls()

    /** Проверка не зависит от экрана: ушли с него — она закончится. */
    fun look(asked: Boolean = false) { scope.launch { check(asked = asked) } }

    /** Сами — не чаще раза в час, по кнопке (asked) — сразу; без связи спросим в следующий раз. */
    suspend fun check(now: Long = System.currentTimeMillis(), asked: Boolean = false) {
        if (!asking.tryLock()) return
        try {
            if (_available.value?.percent != null || !asked && checkedAt != 0L && now - checkedAt in 0 until EVERY_MS) return
            _lookup.value = Lookup.Asking
            val found = withContext(Dispatchers.IO) { open("$server$FEED/latest.json").use { release(it.inputStream.reader().readText()) } }
            checkedAt = now
            val newer = found.takeIf { it.versionCode > installed }
            // Пока спрашивали, могли нажать «Обновить»: то, что уже скачивается, не трогаем.
            _available.update { old -> if (old?.percent != null) old else { release = newer; newer?.let { Update(it.version) } } }
            if (newer == null) withContext(Dispatchers.IO) { dir.deleteRecursively() }
            note = "${time()} на сервере ${found.version}"
            _lookup.value = Lookup.Done
        } catch (e: CancellationException) { _lookup.value = Lookup.None; throw e } catch (e: Exception) {
            note = "${time()} не проверились, ${e.javaClass.name}"
            _lookup.value = Lookup.Failed
        } finally { asking.unlock() }
    }

    /** «Позже»: переживает перезапуск, иначе окно всплывало бы при каждом открытии. */
    fun later(now: Long = System.currentTimeMillis()) {
        val version = _available.value?.version ?: return
        _later.value = Later(version, now)
        prefs.edit { putString("later", version).putLong("laterAt", now) }
    }

    /** Скачать, проверить и показать системное «Обновить?». */
    fun install() {
        val next = release ?: return
        if (_available.value.let { it == null || it.percent != null }) return
        _available.update { Update(next.version, 0) }
        scope.launch {
            val error = try { val apk = fetch(next); withContext(Dispatchers.Main) { app.startActivity(installer(apk)) }; null }
                catch (e: CancellationException) { throw e }
                catch (e: Refused) { e.message }
                catch (_: Exception) { "Не удалось скачать обновление. Проверьте интернет" }
            _available.update { Update(next.version, error = error) }
        }
    }

    /** Открыть «Установку неизвестных приложений» для Quazar. */
    fun allow(context: Context) = context.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${app.packageName}")))

    internal suspend fun fetch(name: String): File = fetch(requireNotNull(release).also { require(it.version == name) })

    private suspend fun fetch(next: Release): File = withContext(Dispatchers.IO) {
        if (!next.url.startsWith("$server$FEED/") || ".." in next.url) throw Refused("Обновление лежит не на сервере Quazar")
        dir.deleteRecursively()
        if (!dir.mkdirs()) throw Refused("На телефоне нет места для обновления")
        val apk = File(dir, "quazar.apk")
        val digest = MessageDigest.getInstance("SHA-256")
        open(next.url).use { call ->
            val total = call.contentLengthLong
            var done = 0L
            DigestOutputStream(apk.outputStream(), digest).use { out ->
                val part = ByteArray(64 * 1024)
                while (true) {
                    ensureActive()
                    val n = call.inputStream.read(part)
                    if (n < 0) break
                    out.write(part, 0, n)
                    done += n
                    if (total > 0) _available.update { it?.copy(percent = (done * 100 / total).toInt()) }
                }
            }
        }
        if (digest.digest().joinToString("") { "%02x".format(it) } != next.sha256.lowercase()) throw Refused("Файл обновления повреждён. Попробуйте ещё раз")
        if (packageOf(apk) != app.packageName to next.versionCode) throw Refused("Скачался не тот файл, обновление отменено")
        apk
    }

    private fun installer(apk: File): Intent = Intent(Intent.ACTION_VIEW)
        .setDataAndType(FileProvider.getUriForFile(app, "${app.packageName}.files", apk), "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)

    private fun open(address: String): HttpURLConnection = (URI(address).toURL().openConnection() as HttpURLConnection).apply {
        instanceFollowRedirects = false
        useCaches = false
        connectTimeout = 15_000
        readTimeout = 30_000
        if (responseCode != 200) { disconnect(); throw IOException("HTTP $responseCode") }
    }

    private inline fun <T> HttpURLConnection.use(block: (HttpURLConnection) -> T): T = try { block(this) } finally { disconnect() }

    private class Refused(message: String) : Exception(message)

    companion object {
        /** Та же лента, что у прежнего приложения (web/src/platform/android.ts). */
        private const val FEED = "/desktop-updates/android"
        private const val EVERY_MS = 60 * 60 * 1000L

        private fun time() = LocalDateTime.now().format(DateTimeFormatter.ofPattern("dd.MM HH:mm"))

        private fun release(text: String): Release {
            val feed = Json.parseToJsonElement(text).jsonObject
            fun field(name: String) = feed.getValue(name).jsonPrimitive
            return Release(field("version").content, field("versionCode").long, field("url").content, field("sha256").content)
        }

        private fun read(app: Context, apk: File): Pair<String, Long>? = app.packageManager.getPackageArchiveInfo(apk.path, 0)?.let {
            it.packageName to if (Build.VERSION.SDK_INT >= 28) it.longVersionCode else @Suppress("DEPRECATION") it.versionCode.toLong()
        }
    }
}
