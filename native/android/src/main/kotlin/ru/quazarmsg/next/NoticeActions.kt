package ru.quazarmsg.next

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import androidx.core.app.RemoteInput
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.SessionState

/** «Ответить» и «Прочитано» из шторки, без открытия приложения. */
class NoticeActions : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.applicationContext as QuazarApp
        val chatId = intent.getStringExtra(Notices.CHAT) ?: return
        val data = intent.getBundleExtra(DATA)?.let { b -> b.keySet().mapNotNull { key -> b.getString(key)?.let { key to it } }.toMap() }.orEmpty()
        val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(TEXT)?.toString()?.trim()
        val pending = goAsync()
        app.scope.launch {
            try {
                when (intent.action) {
                    REPLY -> reply(app, chatId, data, text.orEmpty())
                    READ -> { app.notices.cancel(chatId); app.signedIn()?.let { read(it, chatId, data) } }
                }
            } finally { pending.finish() }
        }
    }

    private suspend fun reply(app: QuazarApp, chatId: String, data: Map<String, String>, text: String) {
        val account = app.signedIn() ?: return app.notices.explain(chatId, data, null, "Не отправлено: войдите в Quazar")
        if (text.isEmpty()) return app.notices.explain(chatId, data, null, "Не отправлено: пустое сообщение")
        var sent = false
        var refusal: String? = null
        try { withTimeoutOrNull(REPLY_MS) { val left = account.answer(chatId, text); sent = left == null; refusal = left?.error } }
        catch (e: CancellationException) { throw e } catch (e: Exception) { refusal = e.message ?: "откройте чат" }
        when {
            sent -> { read(account, chatId, data); app.notices.answered(chatId, data, text) }
            refusal != null -> app.notices.explain(chatId, data, null, "Не отправлено: $refusal")
            // Нет связи или не успели: ответ уже в очереди на диске.
            else -> { OutboxJob.schedule(app); app.notices.explain(chatId, data, text, "Нет связи. Отправится само, когда появится") }
        }
    }

    /** Не получилось — прочитается, когда человек откроет чат. */
    private suspend fun read(account: Account, chatId: String, data: Map<String, String>) {
        try { data["messageId"]?.let { account.markRead(chatId, it) } } catch (e: CancellationException) { throw e } catch (_: Exception) {}
    }

    companion object {
        const val REPLY = "ru.quazarmsg.next.REPLY"
        const val READ = "ru.quazarmsg.next.READ"
        const val TEXT = "text"
        const val DATA = "data"
        private const val REPLY_MS = 20_000L
    }
}

/** Неотправленное уходит, как только появится сеть, даже если приложение закрыли. */
class OutboxJob : JobService() {
    private var work: Job? = null

    override fun onStartJob(params: JobParameters): Boolean {
        val app = application as QuazarApp
        work = app.scope.launch {
            val account = app.signedIn()
            val before = account?.outbox?.value.orEmpty()
            try { account?.flush() } catch (e: CancellationException) { throw e } catch (_: Exception) {}
            val after = account?.outbox?.value.orEmpty()
            before.map { it.chatId }.filter { chat -> after.none { it.chatId == chat } }.toSet().forEach { app.notices.cancel(it) }
            jobFinished(params, after.any { it.error == null })
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean { work?.cancel(); return true }

    companion object {
        fun schedule(context: Context) {
            context.getSystemService(JobScheduler::class.java).schedule(
                JobInfo.Builder(1, ComponentName(context, OutboxJob::class.java)).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).build(),
            )
        }
    }
}

/** Вошедший аккаунт; дожидается, пока поднимется сохранённый вход. */
suspend fun QuazarApp.signedIn(): Account? = (messenger.session.first { it != SessionState.Loading } as? SessionState.SignedIn)?.account
