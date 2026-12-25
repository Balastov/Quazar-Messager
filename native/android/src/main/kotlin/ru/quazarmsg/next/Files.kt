package ru.quazarmsg.next

import android.content.ActivityNotFoundException
import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import android.widget.Toast
import androidx.core.content.FileProvider
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.FileRef
import java.io.File
import java.io.IOException

/** Файл, выбранный для отправки. Содержимое читаем только при отправке. */
class PickedFile(private val resolver: ContentResolver, private val uri: Uri, val name: String, val size: Long?, val mime: String) {
    suspend fun read(): ByteArray = withContext(Dispatchers.IO) {
        val source = resolver.openInputStream(uri) ?: throw IOException("Не удалось открыть файл")
        // Заявленному размеру верить нельзя: читаем не больше предела.
        val bytes = source.use { input ->
            val out = java.io.ByteArrayOutputStream(size?.coerceIn(0, MAX)?.toInt() ?: 0)
            val part = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(part)
                if (n < 0) break
                out.write(part, 0, n)
                if (out.size() > MAX) throw IOException(TOO_LARGE)
            }
            out.toByteArray()
        }
        if (bytes.isEmpty()) throw IOException("Файл пустой")
        bytes
    }

    companion object {
        /** Столько сервер принимает без Quazar Premium. */
        const val MAX = 50L * 1024 * 1024
        private const val TOO_LARGE = "Файл больше 50 МБ, такой отсюда не отправить"

        suspend fun of(resolver: ContentResolver, uri: Uri): PickedFile = withContext(Dispatchers.IO) {
            var name: String? = null
            var size: Long? = null
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use {
                if (it.moveToFirst()) { name = it.getString(0); size = if (it.isNull(1)) null else it.getLong(1) }
            }
            if ((size ?: 0) > MAX) throw IOException(TOO_LARGE)
            PickedFile(resolver, uri, name ?: "file", size, resolver.getType(uri).orEmpty())
        }
    }
}

/** Полученные файлы: открыть другим приложением или сохранить, куда скажет человек. */
class Files(private val app: QuazarApp) {
    private val dir = File(app.cacheDir, "open")
    private val _busy = MutableStateFlow<Set<String>>(emptySet())
    /** Что сейчас скачивается. */
    val busy: StateFlow<Set<String>> = _busy

    fun open(account: Account, chatId: String, ref: FileRef) = work(ref) {
        val uri = prepare(account, chatId, ref)
        val view = Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime(ref)).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        try { app.startActivity(view) }
        catch (_: ActivityNotFoundException) { throw IOException("Открыть такой файл нечем. Удерживайте его и нажмите «Сохранить»") }
        null
    }

    fun save(account: Account, chatId: String, ref: FileRef, target: Uri) = work(ref) {
        try {
            val bytes = bytes(account, chatId, ref)
            withContext(Dispatchers.IO) { (app.contentResolver.openOutputStream(target, "wt") ?: throw IOException("Сюда сохранить не получилось")).use { it.write(bytes) } }
        } catch (e: Throwable) {
            // Пустышка с именем файла только путала бы.
            runCatching { DocumentsContract.deleteDocument(app.contentResolver, target) }
            throw e
        }
        "Сохранено: ${ref.name}"
    }

    /** Расшифрованная копия для другого приложения: до следующего запуска или выхода из аккаунта. */
    suspend fun prepare(account: Account, chatId: String, ref: FileRef): Uri {
        // Имя уже очищено от путей (Payloads.fileName), а id — проверенный UUID. У файловой системы предел — 255 байт.
        val name = ref.name.let { n -> if (n.toByteArray().size <= 200) n else n.takeLast(60) }
        val file = File(File(dir, ref.id), name)
        if (!file.exists()) {
            val bytes = bytes(account, chatId, ref)
            withContext(Dispatchers.IO) {
                file.parentFile!!.mkdirs()
                val part = File(file.parentFile, ".part")
                part.writeBytes(bytes)
                part.renameTo(file)
            }
        }
        return FileProvider.getUriForFile(app, "${app.packageName}.files", file)
    }

    fun clear() {
        dir.deleteRecursively()
        // Недописанные голосовые и кружки, если приложение закрыли прямо во время записи.
        app.cacheDir.listFiles { f -> f.isFile && (f.name.startsWith("voice") || f.name.startsWith("round")) }?.forEach { it.delete() }
    }

    suspend fun bytes(account: Account, chatId: String, ref: FileRef): ByteArray {
        if (ref.size > MAX_OPEN) throw IOException("Такой большой файл пока открывается только на сайте quazar-msg.ru")
        return account.attachment(chatId, ref.id, ref.key) ?: throw IOException("Файл больше не хранится на сервере")
    }

    /** Тип — по расширению: словам отправителя не верим. */
    private fun mime(ref: FileRef) = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ref.name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"

    private fun work(ref: FileRef, block: suspend () -> String?) {
        if (ref.id in _busy.value) return
        _busy.update { it + ref.id }
        app.scope.launch {
            val told = try { block() }
                catch (e: CancellationException) { throw e }
                catch (_: OutOfMemoryError) { "Телефону не хватило памяти на такой большой файл" }
                catch (e: Exception) { e.message ?: "Не получилось открыть файл" }
                finally { _busy.update { it - ref.id } }
            if (told != null) withContext(Dispatchers.Main) { Toast.makeText(app, told, Toast.LENGTH_LONG).show() }
        }
    }

    private companion object { const val MAX_OPEN = 100.0 * 1024 * 1024 }
}
