package ru.quazarmsg.core.ios

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.launch
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.api.CallRecord
import ru.quazarmsg.core.api.Chat
import ru.quazarmsg.core.api.Presence
import ru.quazarmsg.core.api.User
import ru.quazarmsg.core.call.Call
import ru.quazarmsg.core.room.DoorKind
import ru.quazarmsg.core.room.KnockReply
import ru.quazarmsg.core.room.MyKnock
import ru.quazarmsg.core.room.OpenDoor
import ru.quazarmsg.core.room.Picture
import ru.quazarmsg.core.room.Stay
import ru.quazarmsg.core.room.Visitor
import ru.quazarmsg.core.room.Watching
import ru.quazarmsg.core.room.callsInto
import ru.quazarmsg.core.room.controlsWatching
import ru.quazarmsg.core.room.hosts
import ru.quazarmsg.core.room.isFull
import ru.quazarmsg.core.room.leadsWatching
import ru.quazarmsg.core.room.moderates
import ru.quazarmsg.core.room.opens
import ru.quazarmsg.core.room.stopsScreen
import ru.quazarmsg.core.star.RoomDays
import ru.quazarmsg.core.star.Star
import ru.quazarmsg.core.star.StarUnread

/** Сосед по Комнате и что с ним можно сделать. name == null — кто это, скрыто. */
data class Neighbour(
    val id: String, val name: String?, val face: String?, val guest: Boolean, val host: Boolean,
    /** quiet — микрофон выключен, silenced — его выключил модератор. */
    val quiet: Boolean, val silenced: Boolean, val deaf: Boolean, val hand: Boolean, val films: Boolean, val unfilmed: Boolean, val sharing: Boolean,
    val moderated: Boolean, val stoppable: Boolean, val crownable: Boolean,
)

/** Комната, в которой мы сейчас, целиком. */
data class RoomNow(
    val stay: Stay, val me: String, val name: String, val capacity: Int?, val others: List<Neighbour>, val pictures: List<Picture>,
    /** Сервер умеет поднятые руки. */
    val hands: Boolean,
    /** Модератор запретил нам камеру. */
    val unfilmed: Boolean,
    val invites: Boolean, val bookable: Boolean, val talkative: Boolean, val unread: Int,
    /** Мы здесь учитель: встречу заканчиваем мы. */
    val teaches: Boolean,
    /** null — о «Совместном просмотре» не знаем: мы гость или сервер ещё не ответил. */
    val cinema: CinemaNow?,
    /** Кого можно позвать: участники, которых здесь нет, кто в сети — первыми. */
    val absent: List<MemberLine>, val called: Set<String>, val volumes: Map<String, Float>,
    /** Можем стереть всю доску. */
    val clears: Boolean = false,
)

/** Новости у дверей: нас зовут, к нам стучатся, мы стучимся сами. */
data class Doors(val open: List<OpenDoor>, val visitors: List<Visitor>, val knock: MyKnock?)

/** Комнаты с голосом глазами Swift. */
class RoomDesk internal constructor(private val talks: Talks) {
    val cinema = CinemaDesk(talks)
    private val account get() = talks.account
    private val rooms get() = account.rooms

    private class Around(val called: Set<String>, val volumes: Map<String, Float>, val presence: Map<String, Presence>, val unread: Map<String, StarUnread>, val watching: Watching?)
    private class Inside(val stay: Stay?, val open: Set<String>?, val people: Map<String, String>, val pictures: Set<Picture>)

    fun watch(onEach: (RoomNow?) -> Unit): Watch {
        val inside = combine(rooms.now, rooms.open, rooms.people, rooms.pictures, ::Inside)
        val around = combine(rooms.called, rooms.volumes, account.presence, account.stars.unread, rooms.watch.now, ::Around)
        val visits = combine(account.visits.all, account.stars.stars, ::Pair)
        val now: Flow<RoomNow?> = combine(inside, around, visits) { inside, around, (visits, stars) ->
            val stay = inside.stay ?: return@combine null
            val guest = stay.guest
            if (guest != null) visiting(stay, guest.id, inside, visits[guest.code]?.unread ?: 0, around.volumes) else view(stay, stars[stay.starId], inside, around)
        }
        return with(talks) { now.watch(onEach) }
    }

    /** Ученик о составе знает только от связи. */
    private fun visiting(stay: Stay, me: String, inside: Inside, unread: Int, volumes: Map<String, Float>) = RoomNow(
        stay, me, stay.name, null,
        inside.people.map { (id, name) -> Neighbour(id, name, null, false, false, inside.open?.contains(id) == false, false, false, false, false, false, Picture(id, screen = true) in inside.pictures, false, false, false) },
        inside.pictures.toList(), hands = true, unfilmed = false, invites = false, bookable = false, talkative = true, unread = unread, teaches = false, cinema = null, absent = emptyList(), called = emptySet(), volumes = volumes,
    )

    private fun view(stay: Stay, star: Star?, inside: Inside, around: Around): RoomNow {
        val me = account.myId
        val room = star?.rooms?.firstOrNull { it.id == stay.channelId }
        val people = if (star == null || room == null) emptyList() else star.people(room)
        val mine = people.firstOrNull { it.userId == me }
        return RoomNow(
            stay, me, room?.name ?: stay.name, room?.capacity,
            if (star == null || room == null) emptyList() else people.filter { it.userId != me }.map { who ->
                val sharing = Picture(who.userId, screen = true) in inside.pictures
                Neighbour(
                    who.userId, star.nameOf(who), star.faceOf(who), who.isGuest, star.hosts(room, who.userId), who.silenced || inside.open?.contains(who.userId) == false, who.silenced, who.soundOff, who.hand == true,
                    who.camera, who.unfilmed, sharing, star.moderates(room, who, me), sharing && star.stopsScreen(room, who, me), star.hosts(room, me) && !who.isGuest,
                )
            },
            inside.pictures.toList(), hands = mine?.hand != null, unfilmed = stay.listenOnly || mine?.unfilmed == true,
            invites = room != null && star.callsInto(room, me), bookable = room != null && RoomDays.bookable(star, room), talkative = room?.isLobby == false, unread = around.unread[stay.channelId]?.count ?: 0,
            teaches = star?.isGuide == true && star.myRole != "visitor", cinema = around.watching?.takeIf { star != null && room != null && it.channelId == room.id }?.let { now ->
                CinemaNow(now, star!!.controlsWatching(room!!, now, me), star.leadsWatching(room, now, me), star.members.firstOrNull { it.user.id == now.video?.ownerId }?.user?.title)
            },
            absent = star?.members.orEmpty().filter { m -> m.user.id != me && people.none { it.userId == m.user.id } }.map { MemberLine(it.user, it.role, around.presence[it.user.id]?.online == true) }
                .sortedWith(compareBy({ !it.online }, { it.user.title.lowercase() })),
            called = around.called, volumes = around.volumes, clears = star?.isStaff == true || mine?.host == true,
        )
    }

    /** Кто как громко говорит, 0…1; часто. */
    fun watchVoices(onEach: (Map<String, Float>) -> Unit): Watch = rooms.voices.let { with(talks) { it.watch(onEach) } }
    fun watchDoors(onEach: (Doors) -> Unit): Watch {
        // Впустили — входим сами, спрашивать не о чем; для этого есть watchAdmitted.
        val now = combine(rooms.doors, rooms.visitors, rooms.knock, rooms.now) { doors, visitors, knock, stay -> Doors(doors.filter { (it.kind == DoorKind.Invited || it.kind == DoorKind.Free) && it.channelId != stay?.channelId }, visitors, knock) }
        return with(talks) { now.watch(onEach) }
    }
    fun watchAdmitted(onEach: (OpenDoor) -> Unit): Watch =
        rooms.doors.map { all -> all.firstOrNull { it.kind == DoorKind.Admitted || it.kind == DoorKind.Lobby } }.filterNotNull().onEach { rooms.dismiss(it) }.let { with(talks) { it.watch(onEach) } }
    /** Что случилось, словами для человека. */
    fun watchNotices(onEach: (String) -> Unit): Watch = Watch(talks.screens.launch { rooms.notice.collect { if (it != null) { rooms.noted(); onEach(it) } } })
    /** Кто-то поднял руку. */
    fun watchHands(onEach: () -> Unit): Watch = Watch(talks.screens.launch { rooms.raised.collect { onEach() } })

    val calling get() = rooms.calling
    /** Микрофон уже спросили; speak = false — войдём слушать. В «Путеводной» сначала кончается прежняя встреча. */
    fun enter(starId: String, roomId: String, speak: Boolean, done: (String?) -> Unit) = talks.ask(done = { ok: Unit?, error -> done(if (ok != null) null else error ?: "Не получилось войти") }) {
        if (account.stars.isGuide(starId)) account.guides.enter(starId, roomId)
        rooms.enter(starId, roomId, speak)
    }
    /** Здесь только слушают: микрофон и спрашивать незачем. */
    fun listens(starId: String, roomId: String) = account.stars.stars.value[starId]?.channels?.firstOrNull { it.id == roomId }?.listenOnly == true
    fun knock(starId: String, roomId: String) = rooms.knock(starId, roomId)
    fun cancelKnock() = rooms.cancelKnock()
    fun answer(visitor: Visitor, reply: KnockReply) = rooms.answer(visitor, reply)
    fun dismiss(door: OpenDoor) = rooms.dismiss(door)

    /** Доска Комнаты, в которой мы сейчас; null — мы не в Комнате. */
    fun board(): Slate? {
        val guest = rooms.now.value?.guest
        val board = if (guest != null) account.visits.board(guest.code, rooms.now.value?.channelId ?: return null) else rooms.board.value
        return board?.let { Slate(talks, it) }
    }

    fun leave() = account.guides.leave()
    fun mute(on: Boolean) = rooms.mute(on)
    fun camera(on: Boolean) = rooms.camera(on)
    fun flip() = rooms.flip()
    /** Занять или отдать место для показа своего экрана. done(текст) — нельзя. */
    fun screen(on: Boolean, done: (String?) -> Unit) = talks.ask(done = { ok: Unit?, error -> done(if (ok != null) null else error ?: "Не удалось показать экран. Попробуйте ещё раз") }) { rooms.screen(on) }
    fun deaf(on: Boolean) = rooms.deaf(on)
    fun hand(up: Boolean) = rooms.hand(up)
    /** Экран Комнаты скрыт: камера на это время гаснет. */
    fun hidden(on: Boolean) = rooms.hidden(on)
    fun volume(userId: String, level: Float) = rooms.volume(userId, level)
    fun callIn(userId: String) = rooms.callIn(userId)
    fun silence(userId: String, on: Boolean) = rooms.silence(userId, on)
    fun unfilm(userId: String, on: Boolean) = rooms.unfilm(userId, on)
    fun stopScreen(userId: String) = rooms.stopScreen(userId)
    fun expel(userId: String) = rooms.expel(userId)
    fun crown(userId: String) = rooms.crown(userId)
}

/** Можно ли войти в Комнату и как. */
enum class Way { Inside, Full, Open, Knocking, Knock }

internal fun Star.way(room: ru.quazarmsg.core.star.Channel, myId: String, inside: String?, knocking: String?) = when {
    inside == room.id -> Way.Inside
    isFull(room, myId) -> Way.Full
    opens(room, myId) -> Way.Open
    knocking == room.id -> Way.Knocking
    else -> Way.Knock
}

/** Звонок и с кем он. Время — секунды от 1970 года. */
data class CallNow(val call: Call, val name: String, val face: String?, val since: Double?, val lostUntil: Double?, val talked: Double?)

/** Строка журнала звонков; person == null — аккаунта больше нет. */
data class CallRow(val record: CallRecord, val person: User?, val missed: Boolean, val outgoing: Boolean)

/** Личные звонки глазами Swift, пока Quazar открыт. */
class CallDesk internal constructor(private val talks: Talks) {
    private val account get() = talks.account
    private val calls get() = account.calls

    private fun person(chats: List<Chat>, chatId: String, id: String?) = chats.firstOrNull { it.id == chatId }?.members?.firstOrNull { it.user.id == id }?.user

    fun watch(onEach: (CallNow?) -> Unit): Watch {
        val now: Flow<CallNow?> = combine(calls.now, account.chats) { call, chats ->
            if (call == null) return@combine null
            val person = person(chats, call.chatId, call.peerId)
            CallNow(call, person?.title ?: call.name ?: "Собеседник", person?.avatarUrl, call.since?.toEpochMilliseconds()?.div(1000.0), call.lostUntil?.toEpochMilliseconds()?.div(1000.0), call.talked?.inWholeMilliseconds?.div(1000.0))
        }
        return with(talks) { now.watch(onEach) }
    }
    fun watchVoices(onEach: (peer: Float, mine: Float) -> Unit): Watch = calls.voices.let { all -> with(talks) { all.watch { onEach(it.peer, it.mine) } } }

    /** Микрофон уже разрешён. */
    fun start(chatId: String) { account.chats.value.firstOrNull { it.id == chatId }?.peer(account.myId)?.let { calls.start(chatId, it.id) } }
    fun accept(camera: Boolean) = calls.accept(camera)
    fun hangUp() = calls.hangUp()
    /** Отклонить и ответить сообщением. */
    fun reply(call: Call, text: String) { calls.hangUp(); talks.send(call.chatId, text, null) }
    fun mute(on: Boolean) = calls.mute(on)
    fun camera(on: Boolean) = calls.camera(on)
    fun flip() = calls.flip()
    fun hidden(on: Boolean) = calls.hidden(on)
    fun dismiss() = calls.dismiss()

    /** Звонок пропустили: кто звонил и чат с ним. */
    fun watchMissed(onEach: (name: String, chatId: String) -> Unit): Watch = Watch(talks.screens.launch {
        calls.unanswered.collect { id ->
            // Без ответа сервера не узнать, пропущен звонок или принят на другом устройстве.
            val record = try { calls.missed(id) } catch (_: ApiException) { null } ?: return@collect
            onEach(person(account.chats.value, record.chatId, record.peerId(account.myId))?.title ?: "Собеседник", record.chatId)
        }
    })

    /** null — ещё не загрузили. */
    fun watchHistory(onEach: (List<CallRow>?) -> Unit): Watch {
        val rows: Flow<List<CallRow>?> = combine(calls.history, account.chats) { all, chats -> all?.map { CallRow(it, person(chats, it.chatId, it.peerId(account.myId)), it.missed(account.myId), it.outgoing(account.myId)) } }
        return with(talks) { rows.watch(onEach) }
    }
    fun refresh(done: (String?) -> Unit) = talks.ask(done = { ok: Unit?, error -> done(if (ok != null) null else error ?: "Журнал не загрузился") }) { calls.refreshHistory() }
}
