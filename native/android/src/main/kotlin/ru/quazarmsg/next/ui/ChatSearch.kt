package ru.quazarmsg.next.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.chat.Payloads
import ru.quazarmsg.core.chat.Search
import ru.quazarmsg.core.star.Star

/** Поиск в чате. hits — null, пока искать нечего; deeper — сейчас ищем или загружаем историю дальше. */
data class ChatSearch(val query: String, val hits: List<Search.Hit>? = null, val deeper: Boolean = false, val star: StarSearch? = null)

/** Чем отличается поиск в Звезде: ищет сервер, и не только в этом Спутнике. */
data class StarSearch(
    val everywhere: Boolean = false, val complete: Boolean = true, val error: String? = null,
    /** Сообщение → кто написал и где: «общий, в ветке». */
    val authors: Map<String, String> = emptyMap(), val places: Map<String, String> = emptyMap(),
)

/** Найденное сервером — в том же виде, что и найденное на телефоне. */
fun starSearch(finder: StarFinder, star: Star, reaching: Boolean): ChatSearch? {
    val query = finder.query ?: return null
    val words = Search.words(query)
    val hits = finder.found?.map { m ->
        val message = m.asMessage()
        val said = Payloads.open(message.payload).content.preview()
        // Нашли по названию файла, а в тексте его не видно.
        val name = m.file?.name?.takeIf { it !in said && !Search.matches(said, words) }
        Search.Hit(message, Search.snippet(listOfNotNull(said, name).joinToString(" "), words))
    }
    val found = finder.found.orEmpty()
    return ChatSearch(query, hits, finder.busy || reaching, StarSearch(
        finder.everywhere, finder.complete, finder.error, found.associate { it.id to (it.sender?.title ?: it.botName ?: "Бывший участник") },
        found.mapNotNull { m ->
            val channel = if (finder.everywhere) star.channels.firstOrNull { it.id == m.channelId }?.name else null
            listOfNotNull(channel, "в ветке".takeIf { m.threadId != null }).joinToString(", ").takeIf { it.isNotEmpty() }?.let { m.id to it }
        }.toMap(),
    ))
}

/**
 * Найденное. Переписку сервер прочитать не может, поэтому ищем на телефоне: в загруженной ленте,
 * а по кнопке — глубже в истории. В Звёздах ищет сервер.
 */
@Composable
fun SearchResults(search: ChatSearch, whole: Boolean, name: (String?) -> String, onOpen: (Message) -> Unit, onDeeper: () -> Unit, onEverywhere: (Boolean) -> Unit = {}) =
    LazyColumn(Modifier.fillMaxSize().background(colors.background), contentPadding = PaddingValues(bottom = 12.dp + WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding())) {
        val star = search.star
        if (star != null) item("where") {
            Row(Modifier.selectableGroup().padding(horizontal = 16.dp, vertical = 2.dp), Arrangement.spacedBy(8.dp)) {
                Chip("Только здесь", !star.everywhere) { onEverywhere(false) }
                Chip("Во всей Звезде", star.everywhere) { onEverywhere(true) }
            }
        }
        val hits = search.hits
        if (hits == null) {
            if (star?.error != null) item("error") { Hint(star.error, Modifier.padding(16.dp)) }
            else if (search.deeper) item("busy") { Box(Modifier.fillMaxWidth().padding(16.dp), Alignment.Center) { CircularProgressIndicator(Modifier.size(24.dp), colors.accent, 2.dp) } }
            else item("hint") { Hint("Введите хотя бы две буквы.", Modifier.padding(16.dp)) }
            return@LazyColumn
        }
        items(hits, { it.message.id }, { "hit" }) { hit ->
            Column(Modifier.fillMaxWidth().clickable { onOpen(hit.message) }.heightIn(min = 60.dp).padding(horizontal = 16.dp, vertical = 8.dp), Arrangement.spacedBy(3.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(star?.authors?.get(hit.message.id) ?: name(hit.message.senderId), Modifier.weight(1f), colors.accentText, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(Dates.brief(hit.message.createdAt), color = colors.muted, fontSize = 12.sp)
                }
                star?.places?.get(hit.message.id)?.let { Text(it, color = colors.muted, fontSize = 13.sp, lineHeight = 17.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                val mark = SpanStyle(colors.onSelected, fontWeight = FontWeight.SemiBold, background = colors.selected)
                Text(buildAnnotatedString { hit.parts.forEach { if (it.hit) withStyle(mark) { append(it.text) } else append(it.text) } }, fontSize = 15.sp, lineHeight = 20.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
            }
        }
        item("status") {
            Column(Modifier.fillMaxWidth().padding(16.dp), Arrangement.spacedBy(8.dp), Alignment.CenterHorizontally) {
                val found = if (hits.isEmpty()) "Ничего не нашлось" else "Найдено: ${hits.size}"
                val end = star?.complete ?: whole
                if (star != null) { if (!search.deeper || hits.isNotEmpty()) Hint(star.error ?: if (end) found else "$found, есть ещё", center = true) }
                else Hint(if (whole) "$found. Просмотрена вся история" else "$found в загруженных сообщениях", center = true)
                if (search.deeper) CircularProgressIndicator(Modifier.size(24.dp), colors.accent, 2.dp)
                else if (star?.error != null) LinkButton("Попробовать ещё раз", onDeeper)
                else if (!end) LinkButton(if (star != null) "Показать ещё" else "Искать глубже в истории", onDeeper)
            }
        }
    }
