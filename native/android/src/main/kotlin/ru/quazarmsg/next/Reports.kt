package ru.quazarmsg.next

import android.content.Context
import android.content.Intent
import android.os.Build
import ru.quazarmsg.core.chat.KeyStatus
import ru.quazarmsg.core.chat.SessionState
import java.io.File
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter

/**
 * Отчёт об ошибке. Собирается на устройстве и уходит, только если человек сам его отправит. Переписки,
 * номеров и ключей в нём нет: из ошибок берём тип и место в коде, без текста, — в тексте бывают данные.
 */
class Reports(private val file: File) {
    fun install() {
        val system = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            runCatching { add("Приложение закрылось", error) }
            system?.uncaughtException(thread, error)
        }
    }

    @Synchronized
    fun add(title: String, error: Throwable) {
        val time = LocalDateTime.now().format(DateTimeFormatter.ofPattern("dd.MM HH:mm:ss"))
        file.writeText(("$time $title\n${trace(error)}\n\n" + read()).take(LIMIT))
    }

    fun read(): String = if (file.exists()) file.readText() else ""

    /** Есть ошибка, о которой человек ещё не знает. */
    val fresh: Boolean get() = file.exists() && file.lastModified() > seen
    private var seen: Long
        get() = File(file.path + ".seen").let { if (it.exists()) it.lastModified() else 0 }
        set(value) { File(file.path + ".seen").apply { writeText("") ; setLastModified(value) } }
    fun markSeen() { seen = maxOf(System.currentTimeMillis(), file.lastModified()) }

    fun text(session: SessionState, updates: String? = null): String = buildString {
        appendLine("${BuildConfig.TITLE} ${BuildConfig.VERSION_NAME} (сборка ${BuildConfig.VERSION_CODE})")
        appendLine("${Build.MANUFACTURER} ${Build.MODEL}, Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
        when (session) {
            SessionState.Loading -> appendLine("Вход: загружается")
            is SessionState.SignedOut -> appendLine("Вход: не выполнен")
            is SessionState.SignedIn -> with(session.account) {
                val state = when (keys.value) {
                    KeyStatus.Checking -> "проверяются"
                    KeyStatus.Ready -> "готовы"
                    is KeyStatus.NeedsKeys -> "нужны с другого устройства"
                    is KeyStatus.Failed -> "ошибка"
                }
                appendLine("Связь: ${if (connected.value) "есть" else "нет"}, ключи: $state, чатов: ${chats.value.size}, в очереди: ${outbox.value.size}")
            }
        }
        updates?.let { appendLine("Обновления: $it") }
        appendLine()
        append(read().ifEmpty { "Ошибок не записано." })
    }

    fun share(context: Context, session: SessionState, updates: String? = null) {
        markSeen()
        val send = Intent(Intent.ACTION_SEND).setType("text/plain")
            .putExtra(Intent.EXTRA_SUBJECT, "${BuildConfig.TITLE}: отчёт об ошибке")
            .putExtra(Intent.EXTRA_TEXT, text(session, updates))
        context.startActivity(Intent.createChooser(send, "Отправить отчёт"))
    }

    companion object {
        private const val LIMIT = 30_000

        fun trace(error: Throwable): String = generateSequence(error) { it.cause }.take(4).joinToString("\nпричина: ") { e ->
            e.javaClass.name + e.stackTrace.take(25).joinToString("") { "\n  $it" }
        }
    }
}
