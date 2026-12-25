package ru.quazarmsg.core.chat

import kotlin.time.Instant

/**
 * Свежая страница поверх загруженной ленты: в её промежутке верим серверу (удалённое пропадает), старше —
 * оставляем. Нет пересечения — между ними разрыв: берём свежее, остальное догрузит прокрутка.
 * Второе в ответе — загружена ли лента до самого начала.
 */
internal fun <T> splice(old: List<T>, complete: Boolean, fresh: List<T>, page: Int, id: (T) -> String, at: (T) -> String): Pair<List<T>, Boolean> {
    val ids = fresh.mapTo(HashSet(), id)
    // Пришло по живому соединению, пока шёл запрос.
    val last = fresh.lastOrNull()?.let { time(at(it)) }
    val newer = if (last == null) emptyList() else old.filter { time(at(it)) > last && id(it) !in ids }
    if (fresh.size < page) return fresh + newer to true
    if (old.none { id(it) in ids }) return fresh + newer to false
    val from = time(at(fresh.first()))
    return old.filter { id(it) !in ids && time(at(it)) < from } + fresh + newer to complete
}

internal fun time(value: String): Instant = Instant.parseOrNull(value) ?: Instant.parseOrNull(value + "Z") ?: Instant.DISTANT_PAST
