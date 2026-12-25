package ru.quazarmsg.next

import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import androidx.core.content.IntentCompat

/** Чем поделились из другого приложения. chatId — кому, когда человек уже выбрал. */
data class Shared(val text: String, val uris: List<Uri>, val chatId: String? = null) {
    companion object {
        /** null — это не «Поделиться» или делиться нечем. */
        fun of(intent: Intent): Shared? {
            // Чужое намерение может оказаться и испорченным: тогда просто открываем приложение.
            val shared = runCatching {
                val uris = when (intent.action) {
                    Intent.ACTION_SEND -> listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
                    Intent.ACTION_SEND_MULTIPLE -> IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
                    else -> return null
                }
                // Только то, что другое приложение отдаёт само: адресом file:// можно указать и на наши собственные файлы.
                Shared(intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.trim().orEmpty(), uris.filter { it.scheme == ContentResolver.SCHEME_CONTENT })
            }.getOrNull()
            return shared?.takeIf { it.text.isNotEmpty() || it.uris.isNotEmpty() }
        }
    }
}
