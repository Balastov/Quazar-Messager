package ru.quazarmsg.core.star

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.api.Reaction
import ru.quazarmsg.core.api.Reply
import ru.quazarmsg.core.api.User
import ru.quazarmsg.core.chat.FileRef
import ru.quazarmsg.core.chat.ImageRef
import ru.quazarmsg.core.chat.LinkPreview
import ru.quazarmsg.core.chat.Payloads
import ru.quazarmsg.core.chat.VideoMeta

/** Звезда в списке. kind: work — с этажами и Комнатами, gaming — с Планетами, guide — «Путеводная»: учитель и Комнаты учеников. */
@Serializable
data class StarInfo(
    val id: String, val name: String, val kind: String = "work",
    @SerialName("avatar_url") val avatarUrl: String? = null,
    @SerialName("member_count") val memberCount: Int = 0,
    /** owner, admin, moderator, member, visitor — вошёл по гостевой ссылке. */
    @SerialName("my_role") val myRole: String = "member",
) {
    val isGuide get() = kind == GUIDE
}

internal const val GUIDE = "guide"

@Serializable
data class StarMember(val user: User, val role: String = "member")

@Serializable
data class SharedStar(val id: String, val name: String)

/** Спутник (переписка) или Планета (голос). В рабочей Звезде Планеты называются Комнатами. */
@Serializable
data class Channel(
    val id: String, val kind: String, val name: String, val position: Int = 0,
    val capacity: Int? = null,
    @SerialName("room_kind") val roomKind: String? = null,
    /** open, invite — по приглашениям, personal — кабинет, gathering — для сбора группы. */
    val access: String = "open",
    /** Пишут только владелец и админы. */
    val announcement: Boolean = false,
    @SerialName("floor_id") val floorId: String? = null,
    @SerialName("shared_from") val sharedFrom: SharedStar? = null,
    /** Звёзды, которым открыт этот Спутник. */
    @SerialName("shared_with") val sharedWith: List<SharedStar> = emptyList(),
    /** Говорить здесь нельзя: только слушать. */
    @SerialName("listen_only") val listenOnly: Boolean = false,
    @SerialName("cabinet_owner_id") val cabinetOwnerId: String? = null,
    @SerialName("gathering_members") val gatheringMembers: List<String>? = null,
    @SerialName("gathering_admins") val gatheringAdmins: List<String>? = null,
) {
    val isRoom get() = kind == "planet"
    val isLobby get() = roomKind == "lobby"
}

@Serializable
data class Floor(val id: String, val name: String, val position: Int = 0)

/** Кто в Комнате. hidden — «Скрывать, кто в комнате»: известно только, что кто-то есть. */
@Serializable
data class Occupant(
    @SerialName("user_id") val userId: String,
    val name: String? = null,
    @SerialName("guest_name") val guestName: String? = null,
    @SerialName("avatar_url") val avatarUrl: String? = null,
    val hidden: Boolean = false,
    /** Модератор выключил микрофон. */
    @SerialName("server_muted") val silenced: Boolean = false,
    /** Модератор выключил камеру и не даёт включить. */
    @SerialName("camera_blocked") val unfilmed: Boolean = false,
    @SerialName("is_host") val host: Boolean = false,
    /** Камера включена. */
    val camera: Boolean = false,
    /** Микрофон выключен самим человеком. null — сервер прежней версии и об этом не знает. */
    @SerialName("mic_off") val micOff: Boolean? = null,
    /** Человек выключил звук и никого не слышит. */
    @SerialName("sound_off") val soundOff: Boolean = false,
    /** Просит слова. null — сервер прежней версии и об этом не знает. */
    val hand: Boolean? = null,
) {
    /** Микрофон выключен — самим человеком или модератором. */
    val mute get() = silenced || micOff == true
    /** Пришёл по ссылке, без аккаунта. */
    val isGuest get() = userId.startsWith("guest-")
}

@Serializable
data class Star(
    val id: String, val name: String, val kind: String = "work",
    @SerialName("avatar_url") val avatarUrl: String? = null,
    @SerialName("my_role") val myRole: String = "member",
    @SerialName("my_permissions") val permissions: List<String> = emptyList(),
    val channels: List<Channel> = emptyList(),
    val members: List<StarMember> = emptyList(),
    val voice: Map<String, List<Occupant>> = emptyMap(),
    val floors: List<Floor> = emptyList(),
    /** Комнаты, куда нас пустили гостевой ссылкой. */
    @SerialName("room_passes") val passes: Map<String, String> = emptyMap(),
    @SerialName("rules_text") val rules: String? = null,
    @SerialName("rules_accepted") val rulesAccepted: Boolean = true,
    /** Можно спрашивать Звездочёта: решает сервер. */
    @SerialName("stargazer_enabled") val stargazer: Boolean = false,
) {
    val isWork get() = kind == "work"
    val isGuide get() = kind == GUIDE
    /** Голосовые места — Комнаты, а не Планеты. */
    val hasRooms get() = kind != "gaming"
    val rooms get() = channels.filter { it.isRoom }
    val satellites get() = channels.filterNot { it.isRoom }
    /** Спутники, к которым можно привязать задачу: только внутренние. */
    val taskSatellites get() = satellites.filter { it.sharedFrom == null && it.sharedWith.isEmpty() }
    val isAdmin get() = myRole == "owner" || myRole == "admin"
    val canInvite get() = "invite" in permissions
    val canBuild get() = "manage_channels" in permissions
    val isStaff get() = isAdmin || myRole == "moderator"

    /** Этажи с Комнатами по порядку. Комнаты, у которых этажа нет, — под null в конце. */
    fun byFloor(): List<Pair<Floor?, List<Channel>>> {
        val known = floors.mapTo(HashSet()) { it.id }
        val rest = rooms.filter { it.floorId !in known }
        return floors.map { f -> f to rooms.filter { it.floorId == f.id } } + if (rest.isEmpty()) emptyList() else listOf(null to rest)
    }

    fun people(room: Channel) = voice[room.id].orEmpty()
    fun nameOf(person: Occupant): String? = if (person.hidden) null else person.guestName ?: person.name ?: members.firstOrNull { it.user.id == person.userId }?.user?.title
    fun faceOf(person: Occupant): String? = person.avatarUrl ?: members.firstOrNull { it.user.id == person.userId }?.user?.avatarUrl
}

/** Какой бывает Звезда. Рабочую владелец может на сайте сделать «Путеводной», других превращений нет. */
enum class StarKind(internal val wire: String) { Gaming("gaming"), Work("work"), Guide(GUIDE) }

/** Сколько Звёзд можно создать. */
@Serializable
data class StarLimits(
    /** null — без ограничения. */
    @SerialName("max_owned_stars") val most: Int? = null,
    @SerialName("owned_stars") val owned: Int = 0,
    /** Звёзды «Работа» — с Quazar Premium и в пробном месяце. */
    @SerialName("can_create_work") val work: Boolean = true,
    @SerialName("max_star_members") val members: Int = 0,
    /** Сколько Спутников и Планет в игровой Звезде; 0 — без ограничения. */
    @SerialName("gaming_max_satellites") val satellites: Int = 3,
    @SerialName("gaming_max_planets") val planets: Int = 5,
    /** «Путеводная» — с подпиской «Бизнес»; null — сервер о ней ещё не знает. */
    @SerialName("can_create_guide") val guide: Boolean? = null,
) {
    val reached get() = most != null && owned >= most
}

/** Ссылка-приглашение в Звезду. */
@Serializable
data class StarInvite(
    val code: String,
    @SerialName("created_by") val createdBy: String? = null,
    @SerialName("expires_at") val expiresAt: String? = null,
    @SerialName("max_uses") val maxUses: Int? = null,
    val uses: Int = 0,
) {
    companion object {
        private val LINK = Regex("/invite/([A-Za-z0-9_-]+)")
        private val CODE = Regex("[A-Za-z0-9_-]{6,32}")

        /** Код из ссылки или сам код, если вставили только его. Как parseInviteCode на сайте. */
        fun code(text: String): String? = LINK.find(text)?.groupValues?.get(1) ?: text.trim().takeIf(CODE::matches)
    }
}

/** Куда зовёт приглашение. */
@Serializable
data class InvitePreview(
    val code: String,
    @SerialName("star_id") val starId: String,
    @SerialName("star_name") val name: String,
    @SerialName("star_kind") val kind: String = "work",
    @SerialName("star_avatar_url") val avatarUrl: String? = null,
    @SerialName("member_count") val members: Int = 0,
    @SerialName("already_member") val member: Boolean = false,
)

/** Какой бывает Комната в рабочей Звезде. Вместимость по умолчанию знает сервер. */
enum class RoomKind(internal val wire: String) { Coworking("coworking"), Meeting("meeting"), Smoking("smoking"), Kitchen("kitchen"), Custom("custom") }

@Serializable
data class StarUnread(
    @SerialName("star_id") val starId: String, @SerialName("channel_id") val channelId: String,
    val count: Int = 0, val mentions: Int = 0,
)

@Serializable
data class StarReply(val id: String, val sender: User? = null, val text: String = "")

@Serializable
data class StarReaction(@SerialName("user_id") val userId: String, val emoji: String)

@Serializable
data class StarVideo(val w: Double = 0.0, val h: Double = 0.0, val dur: Double = 0.0, val thumb: Boolean = false)

@Serializable
data class StarFile(val id: String, val name: String, val mime: String = "", val size: Double = 0.0, val video: StarVideo? = null)

@Serializable
data class PollOption(
    val text: String, val votes: Int = 0,
    /** Кто за него; в анонимном опросе — пусто. */
    val voters: List<String> = emptyList(),
)

@Serializable
data class Poll(
    val id: String, val question: String, val options: List<PollOption> = emptyList(),
    val multiple: Boolean = false, val anonymous: Boolean = false,
    @SerialName("closes_at") val closesAt: String? = null, val closed: Boolean = false,
    @SerialName("total_voters") val totalVoters: Int = 0,
    /** Мои варианты. В событиях для всех сервер их не присылает. */
    @SerialName("my_votes") val myVotes: List<Int> = emptyList(),
    @SerialName("created_by") val createdBy: String? = null,
)

@Serializable
data class Titled(val title: String = "")

/** Сообщение Спутника или чата Комнаты. Сервер его видит: сквозного шифрования в Звёздах нет. */
@Serializable
data class StarMessage(
    val id: String,
    @SerialName("star_id") val starId: String,
    @SerialName("channel_id") val channelId: String,
    val sender: User? = null,
    val text: String = "",
    /** text, file, system, bot, poll, lfg, recording, meeting_recap. */
    val kind: String = "text",
    val file: StarFile? = null,
    val mentions: List<String> = emptyList(),
    @SerialName("mention_all") val mentionAll: Boolean = false,
    @SerialName("link_preview") val link: LinkPreview? = null,
    @SerialName("bot_name") val botName: String? = null,
    val poll: Poll? = null,
    val lfg: Gathering? = null,
    val recording: Titled? = null,
    @SerialName("thread_id") val threadId: String? = null,
    @SerialName("thread_count") val threadCount: Int = 0,
    /** Новые для меня ответы в ветке. */
    @SerialName("thread_unread") val threadUnread: Int = 0,
    @SerialName("thread_followed") val threadFollowed: Boolean? = null,
    @SerialName("created_at") val createdAt: String,
    @SerialName("edited_at") val editedAt: String? = null,
    @SerialName("reply_to") val replyTo: StarReply? = null,
    val reactions: List<StarReaction> = emptyList(),
) {
    /** В виде обычного сообщения: лента и меню у Спутников те же, что у чатов. */
    fun asMessage() = Message(
        id, channelId, senderId = sender?.id ?: botName?.let { "bot:$it" }, payload = payload(), createdAt = createdAt, editedAt = editedAt,
        replyTo = replyTo?.let { Reply(it.id, it.sender?.id, Payloads.encodeText(it.text)) },
        reactions = reactions.map { Reaction(it.userId, it.emoji) },
    )

    private fun payload(): String {
        val later = "Откроется на сайте quazar-msg.ru"
        val body = when {
            // Размеров картинки сервер не знает: в ленте она обрезана под 4:3, целиком — по нажатию.
            kind == "file" && file != null && file.mime in Payloads.IMAGE_TYPES && file.size <= PHOTO_BYTES ->
                return Payloads.encodeAlbum(listOf(ImageRef(file.id, fileKey(starId), file.mime, 1200.0, 900.0)), text)
            kind == "file" && file != null -> return Payloads.encodeFile(
                FileRef(file.id, fileKey(starId), file.name, file.mime, file.size, file.video?.let { v ->
                    VideoMeta(v.w, v.h, v.dur, if (v.thumb) ImageRef(file.id, thumbKey(starId), "image/jpeg", v.w, v.h) else null)
                }), text,
            )
            // Сам опрос и сбор лента рисует отдельно, а это — для цитат.
            kind == "poll" && poll != null -> "📊 ${poll.question}"
            kind == "lfg" -> "🎮 Сбор: ${lfg?.title.orEmpty()}"
            kind == "recording" -> "🎙 Запись встречи ${recording?.title.orEmpty()}".trimEnd() + "\n$later"
            else -> text
        }
        val plain = Payloads.encodeText(body)
        return link?.let { Payloads.encodeLink(plain, it) } ?: plain
    }

    companion object {
        /** У файлов Звезды своего ключа нет: сервер отдаёт их как есть тем, кто видит Спутник. */
        fun fileKey(starId: String) = "star:$starId"
        fun thumbKey(starId: String) = "star:$starId:thumb"
        /** Картинки тяжелее сайт тоже показывает файлом. */
        private const val PHOTO_BYTES = 10.0 * 1024 * 1024
    }
}

/** Лента Спутника или ветка в нём: у ветки первым идёт её корень. */
data class StarFeed(
    val messages: List<StarMessage> = emptyList(), val complete: Boolean = false, val loading: Boolean = false, val error: String? = null,
    /** Слежу ли за веткой; null — пока не знаем. */
    val followed: Boolean? = null,
)

/** ids — прочитанные Спутники, чаты Комнат и ветки (по корню). С others наоборот: прочитаны все Спутники, кроме этих. */
data class StarRead(val ids: Set<String>, val others: Boolean = false)

/** Что человек смотрел последним: Звезда и этаж, на котором строили, в каждой из них. folded — свёрнутые этажи и разделы. */
@Serializable
data class StarPlace(val star: String? = null, val floors: Map<String, String> = emptyMap(), val folded: Set<String> = emptySet())
