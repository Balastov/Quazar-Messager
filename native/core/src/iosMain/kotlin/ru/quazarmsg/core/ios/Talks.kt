package ru.quazarmsg.core.ios

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import platform.Foundation.NSData
import platform.Foundation.NSDate
import platform.Foundation.NSTimeZone
import platform.Foundation.dateWithTimeIntervalSince1970
import platform.Foundation.localTimeZone
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.api.Contact
import ru.quazarmsg.core.api.DeletionPlan
import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.api.Presence
import ru.quazarmsg.core.api.StickerPack
import ru.quazarmsg.core.api.User
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.ChatLine
import ru.quazarmsg.core.chat.Feed
import ru.quazarmsg.core.chat.FeedRow
import ru.quazarmsg.core.chat.KeyRequestState
import ru.quazarmsg.core.chat.KeyStatus
import ru.quazarmsg.core.chat.Opus
import ru.quazarmsg.core.chat.Payloads
import ru.quazarmsg.core.chat.PeerKey
import ru.quazarmsg.core.chat.PhotoFile
import ru.quazarmsg.core.chat.Search
import ru.quazarmsg.core.chat.VideoMeta
import ru.quazarmsg.core.chat.VoiceRef
import ru.quazarmsg.core.chat.time
import ru.quazarmsg.core.crypto.SafetyCode

data class ChatList(val lines: List<ChatLine>, val loaded: Boolean, val connected: Boolean, val keys: KeyStatus)

/** Открытый чат целиком. */
data class ChatView(
    val line: ChatLine, val encrypted: Boolean, val members: Int,
    /** Кто печатает: имя, а в личном чате — собеседник. */
    val typing: String?,
    val presence: Presence?, val trust: PeerKey?, val keys: KeyStatus, val connected: Boolean,
    /** Новые сверху. */
    val rows: List<FeedRow>,
    val loading: Boolean, val complete: Boolean, val error: String?,
    /** Это Спутник, чат Комнаты или ветка, а не личная переписка. */
    val satellite: SatelliteView? = null,
)

/** people — null, пока ответа нет. */
data class People(val people: List<User>? = null, val error: String? = null)

/** Найденное в чате сообщение: parts — кусок текста вокруг совпадения, root — корень ветки, если сообщение в ней. */
data class Found(val id: String, val author: String, val at: String, val parts: List<Search.Part>, val root: String? = null)

/** hits — null, пока искать нечего или ответа ещё нет; complete — просмотрена вся история; served — ищет сервер. */
data class Findings(val hits: List<Found>?, val complete: Boolean, val served: Boolean = false, val error: String? = null)

/** Картинка или файл сообщения. Оба пусты — вложение больше не хранится. */
data class Loaded(val data: NSData?, val error: String?)

/** Подтверждение владельца: звонок на callPhone, а без него — код из Telegram. token — чем потом доказать, null — подтверждать нечем. */
class Proof(val token: String?, val callPhone: String?)

/** Фото, уже уменьшенное для отправки. */
class Shot(val data: NSData, val width: Int, val height: Int) { internal fun file() = PhotoFile(data.toBytes(), "image/jpeg", width, height) }

/**
 * Переписка вошедшего глазами Swift. Ничего не бросает: о неудаче говорит watchProblems или ответ done.
 * Состояния и ответы приходят в главном потоке, вся работа идёт не в нём.
 */
class Talks internal constructor(internal val account: Account, internal val scope: CoroutineScope, internal val screens: CoroutineScope) {
    val me: User get() = account.user
    val stars = Constellation(this)
    val rooms = RoomDesk(this)
    val calls = CallDesk(this)
    val guide = GuideDesk(this)
    val gazer = GazerDesk(this)
    val visits = VisitDesk(this)
    val passkeys = PasskeyDesk(this)
    /** Личный чат или группа глазами экрана чата. */
    fun talk(chatId: String): Talk = ChatTalk(this, chatId)
    private val problems = MutableSharedFlow<String>(extraBufferCapacity = 8, onBufferOverflow = BufferOverflow.DROP_OLDEST)

    internal fun day(at: String): Int? {
        val seconds = time(at).epochSeconds
        if (seconds <= 0) return null
        val shift = NSTimeZone.localTimeZone.secondsFromGMTForDate(NSDate.dateWithTimeIntervalSince1970(seconds.toDouble()))
        return ((seconds + shift) / 86_400).toInt()
    }

    internal fun <T> Flow<T>.watch(onEach: (T) -> Unit) = Watch(screens.launch { distinctUntilChanged().conflate().flowOn(Dispatchers.Default).collect { onEach(it) } })

    fun watchProblems(onEach: (String) -> Unit) = Watch(screens.launch { problems.collect { onEach(it) } })

    private fun lines(feed: Feed) = combine(account.chats, account.outbox, account.connected, account.presence, account.typing, feed::lines)

    fun watchList(onEach: (ChatList) -> Unit): Watch =
        combine(lines(Feed(account.myId, ::day)), account.chatsLoaded, account.connected, account.keys, ::ChatList).watch(onEach)

    private class Live(val presence: Map<String, Presence>, val typing: Map<String, Set<String>>, val peers: Map<String, PeerKey>, val keys: KeyStatus, val connected: Boolean)

    /** null — такого чата больше нет. */
    fun watchChat(chatId: String, onEach: (ChatView?) -> Unit): Watch {
        val feed = Feed(account.myId, ::day)
        val head = Feed(account.myId, ::day)
        val live = combine(account.presence, account.typing, account.peers, account.keys, account.connected, ::Live)
        return combine(account.chats, account.chatsLoaded, account.history(chatId), account.outbox, live) { chats, _, history, outbox, now ->
            val chat = chats.firstOrNull { it.id == chatId } ?: return@combine null
            val peer = chat.peer(account.myId)?.id
            val typing = now.typing[chatId].orEmpty().takeIf { now.connected }.orEmpty()
            ChatView(
                head.lines(listOf(chat), emptyList(), now.connected, now.presence, now.typing).single(), chat.isEncrypted, chat.members.size,
                typing = if (typing.isEmpty()) null else chat.members.firstOrNull { it.user.id in typing }?.user?.title ?: "Кто-то",
                presence = now.presence[peer], trust = now.peers[peer], keys = now.keys, connected = now.connected,
                rows = feed.rows(chat, history.messages, outbox.filter { it.chatId == chatId }),
                loading = history.loading, complete = history.complete, error = history.error,
            )
        }.watch(onEach)
    }

    // --- чаты ---

    private var opening: Job? = null
    /** Чат на экране: его сообщения прочитаны. */
    fun enter(chatId: String) {
        opening?.cancel()
        opening = scope.launch { account.setActive(chatId) }
    }
    fun leave(chatId: String) {
        if (account.openChat == chatId) opening?.cancel()
        account.leave(chatId)
    }

    fun loadOlder(chatId: String) = attempt { account.loadOlder(chatId) }
    fun refresh(done: () -> Unit) { ask(done = { _: Unit?, _ -> done() }) { account.refreshChats() } }

    /** Сервер переписку прочитать не может: ищем здесь, в загруженной ленте. */
    fun watchSearch(chatId: String, query: String, onEach: (Findings) -> Unit): Watch {
        val words = Search.words(query)
        return combine(account.chats, account.history(chatId)) { chats, history ->
            val chat = chats.firstOrNull { it.id == chatId }
            val hits = if (Search.ready(words)) Search.find(history.messages, words).map { hit ->
                val from = hit.message.senderId
                val name = if (from == account.myId) "Вы" else (chat?.members?.firstOrNull { it.user.id == from }?.user ?: chat?.peer(account.myId))?.title
                Found(hit.message.id, name ?: "Удалённый аккаунт", hit.message.createdAt, hit.parts)
            } else null
            Findings(hits, history.complete)
        }.watch(onEach)
    }

    /** Загрузить прошлое для поиска: десять страниц за раз. done(текст) — не вышло. */
    fun deeper(chatId: String, done: (String?) -> Unit) = ask(done = { ok: Unit?, error -> done(if (ok != null) null else error) }) {
        val history = account.history(chatId)
        repeat(10) {
            val before = history.first { !it.loading }
            if (before.complete) return@ask
            account.loadOlder(chatId)
            val after = history.first { !it.loading }
            if (after.messages.size == before.messages.size && !after.complete) error(after.error ?: "Не удалось загрузить историю")
        }
    }

    fun search(query: String, done: (People) -> Unit): Watch = Watch(screens.launch {
        delay(300)
        done(try { withContext(Dispatchers.Default) { People(account.search(query)) } } catch (e: CancellationException) { throw e } catch (e: Exception) { People(error = e.message) })
    })
    /** Без связи — те, с кем уже переписывались. */
    fun contacts(done: (List<Contact>) -> Unit) = ask(done = { found: List<Contact>?, _ -> done(found.orEmpty()) }) {
        val book = try { account.contacts() } catch (e: CancellationException) { throw e } catch (_: Exception) { emptyList() }
        (book + account.chats.value.mapNotNull { it.peer(account.myId) }.map { Contact(it) }).distinctBy { it.user.id }.sortedBy { it.title.lowercase() }
    }

    fun openDirect(userId: String, done: (String) -> Unit) = open(done) { account.openDirect(userId).id }
    fun openSaved(done: (String) -> Unit) = open(done) { account.openSaved().id }
    private fun open(done: (String) -> Unit, find: suspend () -> String) =
        ask(done = { id: String?, error -> if (id != null) done(id) else problems.tryEmit(error ?: "Не получилось открыть чат") }, find)

    // --- сообщения ---

    fun send(chatId: String, text: String, replyTo: Message?) = attempt { account.sendText(chatId, text, replyTo) }
    fun sendSticker(chatId: String, pack: String, id: String, replyTo: Message?) = attempt { account.sendText(chatId, Payloads.encodeSticker(pack, id), replyTo) }
    fun typing(chatId: String) { scope.launch { account.typing(chatId) } }
    fun edit(message: Message, text: String) = attempt { account.edit(message, text) }
    fun delete(message: Message) = attempt { account.delete(message) }
    fun hide(message: Message) = attempt { account.hide(message) }
    fun react(message: Message, emoji: String) = attempt { account.react(message, emoji) }
    fun retry(key: String) = account.retry(key)
    fun discard(key: String) = account.discard(key)

    /** Отправить сразу и дождаться: очереди у «Поделиться» нет. */
    fun deliver(chatId: String, text: String, done: (String?) -> Unit) = ship(done) {
        account.answer(chatId, text)?.let { account.discard(it.clientId); error(it.error ?: "Нет связи с сервером Quazar") }
    }

    // --- вложения; done(null) — ушло ---

    fun sendPhotos(chatId: String, shots: List<Shot>, caption: String, replyTo: Message?, done: (String?) -> Unit) =
        ship(done) { account.sendPhotos(chatId, shots.map { it.file() }, caption, replyTo) }
    /** video = null — просто файл. */
    fun sendFile(chatId: String, data: NSData, name: String, mime: String, video: VideoMeta?, cover: Shot?, replyTo: Message?, done: (String?) -> Unit) =
        ship(done) { account.sendVideo(chatId, data.toBytes(), name, mime, video, cover?.file(), replyTo) }
    /** levels — громкость во время записи, по порядку. */
    fun sendVoice(chatId: String, data: NSData, seconds: Double, levels: List<Int>, replyTo: Message?, done: (String?) -> Unit) =
        ship(done) { account.sendVoice(chatId, data.toBytes(), "audio/mp4", seconds, VoiceRef.wave(levels), replyTo) }
    internal fun ship(done: (String?) -> Unit, work: suspend () -> Unit) = ask(done = { ok: Unit?, error -> done(if (ok != null) null else error ?: "Не отправлено") }, work)

    fun attachment(chatId: String, id: String, key: String, done: (Loaded) -> Unit) =
        ask(done = { found: Loaded?, error -> done(found ?: Loaded(null, error ?: "Не загрузилось")) }) { Loaded(account.attachment(chatId, id, key)?.toData(), null) }
    /** Голосовое в виде, который играет iPhone. */
    fun voice(chatId: String, ref: VoiceRef, done: (Loaded) -> Unit) = ask(done = { found: Loaded?, error -> done(found ?: Loaded(null, error ?: "Не загрузилось")) }) {
        Loaded(account.attachment(chatId, ref.id, ref.key)?.let { Opus.toCaf(it) ?: it }?.toData(), null)
    }
    fun avatar(path: String, done: (NSData?) -> Unit) = ask(done = { data: NSData?, _ -> done(data) }) { account.avatar(path).toData() }

    // --- стикеры ---

    fun watchStickers(onEach: (List<StickerPack>) -> Unit): Watch = account.stickers.watch(onEach)
    /** Обновить каталог. done(текст) — не вышло. */
    fun loadStickers(done: (String?) -> Unit) = ask(done = { ok: Unit?, error -> done(if (ok != null) null else error ?: "Стикеры не загрузились") }) { account.loadStickers() }
    /** Анимация Lottie; null — такого стикера нет или он не загрузился. */
    fun sticker(pack: String, id: String, done: (NSData?) -> Unit) = ask(done = { data: NSData?, _ -> done(data) }) {
        fun find() = account.stickers.value.firstOrNull { it.id == pack }?.stickers?.firstOrNull { it.id == id }
        if (find() == null) account.loadStickers()
        find()?.let { account.stickerFile(it).toData() }
    }

    // --- ключи ---

    fun watchKeys(onEach: (KeyStatus) -> Unit): Watch = account.keys.watch(onEach)
    /** Остановили — запрос отменяется и на другом устройстве. */
    fun askKeys(deviceName: String, onEach: (KeyRequestState) -> Unit): Watch = Watch(screens.launch { account.requestKeys(deviceName).flowOn(Dispatchers.Default).collect { onEach(it) } })
    fun restoreKeys(password: String, done: (String?) -> Unit) = ask(done = { ok: Unit?, error -> done(if (ok != null) null else error ?: "Не удалось открыть копию") }) { account.restoreFromBackup(password) }
    fun retryKeys(done: () -> Unit) = ask(done = { _: Unit?, _ -> done() }) { account.syncKeys() }
    /** Что будет со своими Звёздами, если удалить аккаунт. */
    fun deletionPlan(done: (DeletionPlan?, String?) -> Unit) = ask(done = done) { account.deletionPlan() }
    /** Просим подтвердить, что это владелец: звонком на callPhone. null — в аккаунте нет подтверждённого номера. */
    fun startProof(done: (Proof?, String?) -> Unit) = ask(done = done) {
        try { account.startProof().let { Proof(it.token, it.callPhone) } } catch (e: ApiException) { if (e.status == 403) Proof(null, null) else throw e }
    }
    /** Ждём звонка: done(null) — дождались, иначе почему нет. */
    fun watchProof(token: String, done: (String?) -> Unit) = Watch(screens.launch {
        try {
            while (true) {
                delay(3_000)
                val check = try { account.proofStatus(token) } catch (e: ApiException) { if (e.isTemporary) continue else throw e }
                if (check.state == "verified") return@launch done(null)
                if (check.state != "pending") return@launch done("Звонка не дождались. Попробуйте ещё раз")
            }
        } catch (e: CancellationException) { throw e } catch (e: Exception) { done(e.message ?: "Не удалось проверить звонок") }
    })
    /** Код из Telegram. */
    fun checkProof(token: String, code: String, done: (Unit?, String?) -> Unit) = ask(done = done) { check(account.proofStatus(token, code).state == "verified") { "Код не подошёл" } }
    fun hasBackup(done: (Boolean) -> Unit) = ask(done = { has: Boolean?, _ -> done(has != false) }) { account.hasBackup() }

    fun checkPeer(userId: String) = attempt { account.checkPeer(userId) }
    /** null — ключи ещё не готовы. */
    fun safetyCode(peer: PeerKey): SafetyCode? = account.safetyCode(peer)
    fun verifyPeer(userId: String, key: PeerKey) = attempt { account.verifyPeer(userId, key.publicKey) }
    fun dismissRekey(userId: String) = attempt { account.dismissRekey(userId) }

    // --- как это устроено ---

    internal fun attempt(work: suspend () -> Unit) {
        scope.launch { try { work() } catch (e: CancellationException) { throw e } catch (e: Exception) { problems.tryEmit(e.message ?: "Не получилось. Попробуйте ещё раз") } }
    }

    internal fun <T> ask(done: (T?, String?) -> Unit, work: suspend () -> T) {
        screens.launch {
            var error: String? = null
            val result = try { withContext(Dispatchers.Default) { work() } } catch (e: CancellationException) { throw e } catch (e: Exception) { error = e.message; null }
            done(result, error)
        }
    }
}
