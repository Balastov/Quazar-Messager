package ru.quazarmsg.core.chat

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.api.QuazarApi
import ru.quazarmsg.core.api.QuazarJson
import kotlin.time.Clock
import kotlin.time.Instant

@Serializable
enum class NoticeLevel {
    @SerialName("all") All,
    @SerialName("mentions_only") MentionsOnly,
    @SerialName("replies") Replies,
    @SerialName("mentions") Mentions,
    @SerialName("none") None,
}

/** О чём настройка: channel — Спутник или чат Комнаты. */
@Serializable
enum class NoticeScope(internal val path: String) {
    @SerialName("chat") Chat("chat"),
    @SerialName("star") Star("star"),
    @SerialName("channel") Channel("channel"),
}

@Serializable
data class NoticeRule(
    val scope: NoticeScope, @SerialName("target_id") val id: String,
    /** null — как уровнем выше. */
    val level: NoticeLevel? = null,
    /** Тишина до этого времени. */
    @SerialName("muted_until") val mutedUntil: String? = null,
) {
    fun muted(now: Instant = Clock.System.now()) = mutedUntil?.let { runCatching { Instant.parse(it) }.getOrNull() }?.let { it > now } == true
}

/**
 * О чём уведомлять. Решает сервер (backend/app/core/notify.py): о лишнем он просто не присылает.
 * Здесь только показываем и меняем; настройки общие для всех устройств.
 */
class NoticeRules internal constructor(private val api: QuazarApi) {
    private val _all = MutableStateFlow<Map<Pair<NoticeScope, String>, NoticeRule>?>(null)
    /** null — ещё не знаем. */
    val all: StateFlow<Map<Pair<NoticeScope, String>, NoticeRule>?> = _all
    private val revision = MutableStateFlow(0)

    internal suspend fun refresh() {
        try {
            // Пока шёл ответ, настройку могли поменять: тогда спрашиваем ещё раз.
            repeat(3) {
                val before = revision.value
                val fresh = api.noticeRules().associateBy { it.scope to it.id }
                if (revision.value == before) { _all.value = fresh; return }
            }
        } catch (_: ApiException) {}
    }

    suspend fun set(scope: NoticeScope, id: String, level: NoticeLevel?, mutedUntil: Instant? = null) = apply(api.setNoticeRule(scope, id, level, mutedUntil?.toString()))

    internal fun onEvent(e: JsonObject) = apply(QuazarJson.decodeFromJsonElement<NoticeRule>(e))

    private fun apply(rule: NoticeRule) {
        revision.update { it + 1 }
        _all.update { all -> all?.let { if (rule.level == null && rule.mutedUntil == null) it - (rule.scope to rule.id) else it + ((rule.scope to rule.id) to rule) } }
    }
}

/** Что действует в Звезде без учёта Спутника. */
fun Map<Pair<NoticeScope, String>, NoticeRule>.star(starId: String): NoticeLevel =
    this[NoticeScope.Star to starId]?.let { if (it.muted()) NoticeLevel.None else it.level } ?: NoticeLevel.All

/** Что у Спутника без своей настройки. В чатах Комнат «Все сообщения» Звезды значат «Упоминания и ответы мне». */
fun Map<Pair<NoticeScope, String>, NoticeRule>.inherited(starId: String, room: Boolean): NoticeLevel =
    star(starId).let { if (room && it == NoticeLevel.All) NoticeLevel.Mentions else it }

/** Тишина Звезды сильнее настройки Спутника. */
fun Map<Pair<NoticeScope, String>, NoticeRule>.channel(starId: String, channelId: String, room: Boolean): NoticeLevel {
    val own = this[NoticeScope.Channel to channelId]
    return if (own?.muted() == true || this[NoticeScope.Star to starId]?.muted() == true) NoticeLevel.None else own?.level ?: inherited(starId, room)
}
