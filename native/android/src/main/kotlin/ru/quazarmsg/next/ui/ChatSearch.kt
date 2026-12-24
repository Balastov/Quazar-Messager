package ru.quazarmsg.next.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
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
import ru.quazarmsg.core.chat.Search

/** Поиск в чате. hits — null, пока искать нечего; deeper — сейчас загружаем историю дальше. */
data class ChatSearch(val query: String, val hits: List<Search.Hit>? = null, val deeper: Boolean = false)

/**
 * Найденное. Переписку сервер прочитать не может, поэтому ищем на телефоне: в загруженной ленте, а по кнопке — глубже в истории.
 */
@Composable
fun SearchResults(search: ChatSearch, whole: Boolean, name: (String?) -> String, onOpen: (Message) -> Unit, onDeeper: () -> Unit) =
    LazyColumn(Modifier.fillMaxSize().background(colors.background), contentPadding = PaddingValues(bottom = 12.dp + WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding())) {
        val hits = search.hits
        if (hits == null) { item("hint") { Hint("Введите хотя бы две буквы.", Modifier.padding(16.dp)) }; return@LazyColumn }
        items(hits, { it.message.id }, { "hit" }) { hit ->
            Column(Modifier.fillMaxWidth().clickable { onOpen(hit.message) }.heightIn(min = 60.dp).padding(horizontal = 16.dp, vertical = 8.dp), Arrangement.spacedBy(3.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(name(hit.message.senderId), Modifier.weight(1f), colors.accentText, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(Dates.brief(hit.message.createdAt), color = colors.muted, fontSize = 12.sp)
                }
                val mark = SpanStyle(colors.onSelected, fontWeight = FontWeight.SemiBold, background = colors.selected)
                Text(buildAnnotatedString { hit.parts.forEach { if (it.hit) withStyle(mark) { append(it.text) } else append(it.text) } }, fontSize = 15.sp, lineHeight = 20.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
            }
        }
        item("status") {
            Column(Modifier.fillMaxWidth().padding(16.dp), Arrangement.spacedBy(8.dp), Alignment.CenterHorizontally) {
                val found = if (hits.isEmpty()) "Ничего не нашлось" else "Найдено: ${hits.size}"
                Hint(if (whole) "$found. Просмотрена вся история" else "$found в загруженных сообщениях", center = true)
                if (search.deeper) CircularProgressIndicator(Modifier.size(24.dp), colors.accent, 2.dp)
                else if (!whole) LinkButton("Искать глубже в истории", onDeeper)
            }
        }
    }
