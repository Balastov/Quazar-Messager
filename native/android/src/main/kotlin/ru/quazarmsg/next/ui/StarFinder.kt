package ru.quazarmsg.next.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.chat.Search
import ru.quazarmsg.core.star.StarMessage
import ru.quazarmsg.core.star.Stars

/** Поиск в Спутнике или по всей Звезде. Ищет сервер. Найденное остаётся, пока человек ходит смотреть его в другие Спутники и ветки. */
class StarFinder(private val stars: Stars, private val starId: String, private val channelId: String) : ViewModel() {
    /** null — не ищем. */
    var query by mutableStateOf<String?>(null); private set
    /** Во всей Звезде, а не только здесь. */
    var everywhere by mutableStateOf(false); private set
    /** null — ещё не искали. */
    var found by mutableStateOf<List<StarMessage>?>(null); private set
    var complete by mutableStateOf(false); private set
    var busy by mutableStateOf(false); private set
    var error by mutableStateOf<String?>(null); private set
    private var work: Job? = null

    fun ask(text: String?) {
        val same = text != null && Search.words(text) == Search.words(query.orEmpty())
        query = text
        if (!same) restart(PAUSE_MS)
    }

    fun widen(on: Boolean) { if (on != everywhere) { everywhere = on; restart(0) } }

    fun more() { if (!busy) load(found.orEmpty(), 0) }

    private fun restart(pause: Long) {
        work?.cancel()
        busy = false
        error = null
        complete = false
        if (Search.ready(Search.words(query.orEmpty()))) load(emptyList(), pause) else found = null
    }

    private fun load(known: List<StarMessage>, pause: Long) {
        val text = query ?: return
        busy = true
        error = null
        work = viewModelScope.launch {
            // Ждём, пока человек допечатает слово.
            delay(pause)
            try {
                val page = stars.search(starId, text, channelId.takeUnless { everywhere }, known.lastOrNull())
                found = known + page
                complete = page.size < Stars.SEARCH
            } catch (e: ApiException) { found = known; error = e.message }
            busy = false
        }
    }

    private companion object { const val PAUSE_MS = 300L }
}
