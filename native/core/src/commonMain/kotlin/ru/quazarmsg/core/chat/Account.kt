package ru.quazarmsg.core.chat

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.add
import ru.quazarmsg.core.call.CallLines
import ru.quazarmsg.core.call.Calls
import ru.quazarmsg.core.crypto.PasskeyBackup
import ru.quazarmsg.core.room.RoomLines
import ru.quazarmsg.core.guide.Guides
import ru.quazarmsg.core.guide.Visits
import ru.quazarmsg.core.room.Rooms
import ru.quazarmsg.core.star.Stars
import ru.quazarmsg.core.api.Passkey
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.api.Chat
import ru.quazarmsg.core.api.Contact
import ru.quazarmsg.core.api.LiveLine
import ru.quazarmsg.core.api.LivePush
import ru.quazarmsg.core.api.Message
import ru.quazarmsg.core.api.Premium
import ru.quazarmsg.core.api.Presence
import ru.quazarmsg.core.api.QuazarApi
import ru.quazarmsg.core.api.QuazarJson
import ru.quazarmsg.core.api.Reaction
import ru.quazarmsg.core.api.Realtime
import ru.quazarmsg.core.api.Reply
import ru.quazarmsg.core.api.StickerInfo
import ru.quazarmsg.core.api.StickerPack
import ru.quazarmsg.core.api.User
import ru.quazarmsg.core.api.string
import ru.quazarmsg.core.api.strings
import ru.quazarmsg.core.crypto.DeviceTransfer
import ru.quazarmsg.core.crypto.Envelope
import ru.quazarmsg.core.crypto.KeyException
import ru.quazarmsg.core.crypto.Nacl
import ru.quazarmsg.core.crypto.PairView
import ru.quazarmsg.core.crypto.PlatformCrypto
import ru.quazarmsg.core.crypto.SafetyCode
import ru.quazarmsg.core.crypto.fromBase64
import ru.quazarmsg.core.crypto.toBase64
import ru.quazarmsg.core.crypto.toHex
import kotlin.time.Clock
import kotlin.time.Instant

/** Лента чата. messages — по времени, старые первыми; complete — история загружена до самого начала. */
data class History(val messages: List<Message> = emptyList(), val complete: Boolean = false, val loading: Boolean = false, val error: String? = null)

@Serializable
data class OutboxItem(
    val clientId: String, val chatId: String, val text: String, val createdAt: String,
    val replyTo: Reply? = null,
    /** Сервер отказал — ждём решения человека. null — уйдёт само. */
    val error: String? = null,
)

sealed interface KeyRequestState {
    data object Sending : KeyRequestState
    /** Ждём, пока на другом устройстве нажмут «Да, это я». */
    data object Waiting : KeyRequestState
    data class Number(val value: Int) : KeyRequestState
    data object Done : KeyRequestState
    data class Failed(val message: String) : KeyRequestState
}

/**
 * Вошедший аккаунт: ключи, чаты, ленты, очередь отправки. Живёт от входа до выхода; после close()
 * запоздавшие ответы сервера остаются в этом объекте и ни на что не влияют.
 */
class Account internal constructor(
    val user: User,
    private val api: QuazarApi,
    private val store: SecretStore,
    private val blobs: BlobCache,
    private val platform: PlatformCrypto,
    private val scope: CoroutineScope,
    lines: CallLines? = null,
    roomLines: RoomLines? = null,
) {
    val myId: String get() = user.id
    private val _premium = MutableStateFlow(user.premium)
    /** Меняется сразу, как Premium выдали, продлили или сняли: перезаходить не нужно. */
    val premium: StateFlow<Premium?> = _premium
    private val keyring = Keyring(user.id, api, store, platform)
    private val trust = PeerTrust(user.id, store)
    /** Ключи тех, с кем переписывались; кого здесь нет, того ещё не спрашивали у сервера. */
    val peers: StateFlow<Map<String, PeerKey>> = trust.peers
    private val envelope = Envelope(platform)
    private val realtime = Realtime(api, scope)
    val calls = Calls(user.id, api, realtime, lines, scope)
    val stars = Stars(user.id, api, scope, ::saveSoon) { name -> attempt { store.read("$SNAPSHOTS$myId/$name")?.decodeToString() } }
    val noticeRules = NoticeRules(api)
    val rooms = Rooms(user.id, api, stars, calls.now, roomLines, scope, ::saveSoon) { name -> attempt { store.read("$SNAPSHOTS$myId/$name")?.decodeToString() } }
    /** «Путеводные», где мы учитель. */
    val guides = Guides(api, stars, rooms, scope)
    /** «Путеводные», куда ходим учиться: по ссылке учителя. */
    val visits = Visits(api, rooms, scope, ::saveSoon) { name -> attempt { store.read("$SNAPSHOTS$myId/$name")?.decodeToString() } }

    private val _keys = MutableStateFlow<KeyStatus>(KeyStatus.Checking)
    val keys: StateFlow<KeyStatus> = _keys
    private val _chats = MutableStateFlow<List<Chat>>(emptyList())
    /** Свежие сверху. */
    val chats: StateFlow<List<Chat>> = _chats
    private val _chatsLoaded = MutableStateFlow(false)
    val chatsLoaded: StateFlow<Boolean> = _chatsLoaded
    private val _outbox = MutableStateFlow<List<OutboxItem>>(emptyList())
    val outbox: StateFlow<List<OutboxItem>> = _outbox
    private val _presence = MutableStateFlow<Map<String, Presence>>(emptyMap())
    val presence: StateFlow<Map<String, Presence>> = _presence
    private val _typing = MutableStateFlow<Map<String, Set<String>>>(emptyMap())
    /** Чат → кто сейчас печатает. */
    val typing: StateFlow<Map<String, Set<String>>> = _typing
    val connected: StateFlow<Boolean> = realtime.connected

    private val _stickers = MutableStateFlow<List<StickerPack>>(emptyList())
    /** Наборы стикеров; пусто, пока не попросили loadStickers. */
    val stickers: StateFlow<List<StickerPack>> = _stickers
    private val stickersLoading = Mutex()
    private var stickersFresh = false

    private val histories = MutableStateFlow<Map<String, MutableStateFlow<History>>>(emptyMap())
    private val peerKeys = MutableStateFlow<Map<String, String>>(emptyMap())
    /** Чат перед глазами: новые сообщения в нём сразу прочитаны. */
    private val activeChat = MutableStateFlow<String?>(null)
    val openChat: String? get() = activeChat.value
    private val _read = MutableSharedFlow<Set<String>>(extraBufferCapacity = 64, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    /** Чаты, где непрочитанного больше нет: прочитали здесь или на другом устройстве. */
    val read: SharedFlow<Set<String>> = _read
    private val keySync = Mutex()
    private val refreshing = Mutex()
    /** Растёт с каждым изменением списка чатов не из GET /chats. */
    private val chatsRevision = MutableStateFlow(0)
    private val sending = Mutex()
    private val writes = Mutex()
    private var closed = false
    private val saveJobs = mutableMapOf<String, Job>()
    private val typingJobs = mutableMapOf<String, Job>()
    private val jobsLock = Mutex()
    private var typingSentAt: Instant? = null

    init {
        realtime.onEvent = ::onEvent
        realtime.onOpen = ::catchUp
    }

    internal suspend fun start() {
        try { keyring.load() } catch (e: KeyException) { _keys.value = KeyStatus.Failed(e.message!!) }
        trust.start()
        load<List<Chat>>("chats")?.let { saved -> _chats.update { it.ifEmpty { saved } } }
        load<List<OutboxItem>>("outbox")?.let { saved -> _outbox.value = saved }
        stars.start(); rooms.start(); visits.start()
    }

    internal fun wake() { realtime.start() }
    internal suspend fun sleep() { realtime.stop() }

    internal suspend fun close(forgetKeys: Boolean) = withContext(NonCancellable) {
        calls.quit()
        rooms.quit()
        realtime.stop()
        writes.withLock {
            closed = true
            store.deleteAll("$SNAPSHOTS$myId/")
            if (forgetKeys) { store.delete(Keyring.name(myId)); store.delete(Keyring.STRAYS) }
        }
        trust.close(forgetKeys)
        blobs.clear()
    }

    /** Всё, что могли пропустить без связи. */
    private suspend fun catchUp() {
        peerKeys.value = emptyMap()
        syncKeys()
        refreshChats()
        activeChat.value?.let { checkPeerOf(it) }
        for ((chatId, history) in histories.value) if (history.value.messages.isNotEmpty() || activeChat.value == chatId) refreshLatest(chatId)
        flushOutbox()
        stars.refresh()
        guides.refresh()
        rooms.refresh()
        noticeRules.refresh()
    }

    // --- ключи ---

    suspend fun syncKeys() {
        keySync.withLock {
            try {
                val status = keyring.sync()
                _keys.value = status
                runCatching { api.reportKey(if (status == KeyStatus.Ready) keyring.account()?.publicKey else null) }
                if (status == KeyStatus.Ready && attempt { keyring.syncArchive() } == true) reopenAll()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // Без связи прежнее «готово» остаётся в силе.
                if (_keys.value !is KeyStatus.Ready && _keys.value !is KeyStatus.NeedsKeys) {
                    _keys.value = KeyStatus.Failed(e.message ?: "Не удалось проверить ключи шифрования")
                }
            }
        }
    }

    suspend fun restoreFromBackup(password: String) {
        keyring.restore(password)
        syncKeys()
        reopenAll()
    }

    /** Попросить ключи у другого своего устройства. Сбор прекратили — запрос отменяется. */
    fun requestKeys(deviceName: String): Flow<KeyRequestState> = channelFlow {
        val transfer = DeviceTransfer(platform)
        val receiver = transfer.newReceiver()
        var flow: PairView? = null
        var finished = false
        send(KeyRequestState.Sending)
        try {
            var now = transfer.checkUpdate(null, api.requestKeys(receiver.keys.publicKey, receiver.secret, deviceName, transfer.commitment(receiver)), receiver)
            flow = now
            send(KeyRequestState.Waiting)
            var shown = false
            while (true) {
                when (now.state) {
                    "claimed" -> if (now.approverNonce != null && !shown) {
                        // Своё число раскрываем только после чужого: иначе его можно было бы подобрать.
                        now = transfer.checkUpdate(now, api.revealNonce(now.id, receiver.secret, receiver.nonce), receiver)
                        if (now.receiverNonce != receiver.nonce) throw KeyException("Данные запроса изменились. Отправьте его снова")
                        send(KeyRequestState.Number(transfer.number(now)))
                        shown = true
                    }
                    "approved" -> {
                        val result = api.consumeKeys(now.id, receiver.secret)
                        val consumed = transfer.checkUpdate(now, result.request, receiver)
                        if (consumed.account?.id != myId) throw KeyException("Запрос относится к другому аккаунту")
                        val box = result.encryptedKeys ?: throw KeyException("Ключи не пришли. Отправьте запрос снова")
                        val keys = transfer.open(box, consumed, receiver)
                        keyring.accept(keys.current, keys.archived)
                        finished = true
                        syncKeys()
                        reopenAll()
                        send(KeyRequestState.Done)
                        return@channelFlow
                    }
                    "rejected" -> { finished = true; send(KeyRequestState.Failed("Запрос отклонён на другом устройстве")); return@channelFlow }
                    "expired" -> { finished = true; send(KeyRequestState.Failed("Ответа не дождались, запрос истёк")); return@channelFlow }
                }
                delay(1_500)
                try { now = transfer.checkUpdate(now, api.keyRequestStatus(now.id, receiver.secret), receiver) }
                catch (e: ApiException) { if (!e.isTemporary) throw e }
                flow = now
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            send(KeyRequestState.Failed(e.message ?: "Не удалось получить ключи"))
        } finally {
            val pending = flow
            if (!finished && pending != null) withContext(NonCancellable) { runCatching { api.cancelKeyRequest(pending.id, receiver.secret) } }
        }
    }

    // --- ключи доступа ---

    private val passkeyBackup = PasskeyBackup(platform)

    suspend fun passkeys(): List<Passkey> = api.passkeys()
    suspend fun removePasskey(passkey: Passkey) = api.removePasskey(passkey.id)

    /**
     * Добавить ключ доступа и положить в него ключ переписки, если телефон так умеет. ApiException 403 —
     * вошли давно: нужен proof, токен подтверждения звонком (startProof).
     */
    suspend fun addPasskey(device: PasskeyDevice, name: String, proof: String? = null): Passkey {
        val ask = api.passkeyOptions(proof)
        val answer = PasskeyAnswer.created(device, ask.options, passkeyBackup.salt())
        val key = chatKey()
        val added = api.addPasskey(ask.challengeId, answer.json, name, if (key != null && answer.prf != null) passkeyBackup.seal(key, answer.prf, myId) else null)
        if (added.keyBackup != null || key == null || !answer.canPrf) return added
        // Секрет при создании дают не все телефоны: тогда ещё одно касание. Ключ уже добавлен, поэтому отказ не ошибка.
        return try { saveChatKey(device, added) } catch (e: CancellationException) { throw e } catch (_: Exception) { added }
    }

    /** Положить ключ переписки в уже добавленный ключ доступа. */
    suspend fun saveChatKey(device: PasskeyDevice, passkey: Passkey): Passkey {
        val key = chatKey() ?: throw PasskeyException("Сначала откройте переписку на этом телефоне")
        val prf = secretOf(device, listOf(passkey)).second
        return api.savePasskeyBackup(passkey.id, passkeyBackup.seal(key, prf, myId))
    }

    /** Открыть переписку ключом, который лежит в одном из этих ключей доступа. */
    suspend fun openWithPasskey(device: PasskeyDevice, passkeys: List<Passkey>) {
        val (passkey, prf) = secretOf(device, passkeys.filter { it.keyBackup != null })
        val key = passkey.keyBackup?.let { passkeyBackup.open(it, prf, myId) }
        if (key == null || !keyring.acceptIfCurrent(key)) throw PasskeyException("Копия в ключе доступа устарела. Откройте переписку другим способом")
        syncKeys()
        reopenAll()
    }

    /** Сервер этот ответ не проверяет: нужен только секрет, а он с телефона не уходит. */
    private suspend fun secretOf(device: PasskeyDevice, passkeys: List<Passkey>): Pair<Passkey, ByteArray> {
        val answer = PasskeyAnswer.signed(device, api.passkeyLoginOptions().options, passkeyBackup.salt(), passkeys.map { it.credentialId })
        val passkey = passkeys.firstOrNull { it.credentialId == answer.id } ?: throw PasskeyException("Выбран другой ключ доступа. Попробуйте ещё раз")
        return passkey to (answer.prf ?: throw PasskeyException("Этот ключ доступа не умеет хранить переписку"))
    }

    private fun chatKey() = if (keys.value == KeyStatus.Ready) keyring.account() else null

    /** Подтвердить звонком, что это владелец аккаунта. */
    suspend fun deletionPlan() = api.deletionPlan()
    suspend fun startProof() = api.startProof()
    suspend fun proofStatus(token: String, code: String? = null) = api.proofStatus(token, code)

    private fun open(payload: String): String =
        if (Envelope.isEncrypted(payload)) Envelope.decrypt(payload, keyring.secrets()) ?: payload else payload

    /** Не открывшееся остаётся шифротекстом — откроется, когда придёт ключ. Нечитаемые реакции не показываем. */
    private fun open(m: Message): Message = m.copy(
        payload = open(m.payload),
        replyTo = m.replyTo?.let { it.copy(payload = open(it.payload)) },
        reactions = m.reactions.map { it.copy(payload = open(it.payload)) }.filterNot { Envelope.isEncrypted(it.payload) },
    )

    private fun reopenAll() {
        _chats.update { list -> list.map { c -> c.copy(lastMessage = c.lastMessage?.let(::open)) } }
        saveChats()
        for ((chatId, history) in histories.value) {
            history.update { h -> h.copy(messages = h.messages.map(::open)) }
            saveHistory(chatId)
        }
    }

    private suspend fun seal(chat: Chat, text: String): String {
        if (!chat.isEncrypted) return text
        val mine = keyring.account()?.takeIf { _keys.value == KeyStatus.Ready }
            ?: throw KeyException("Сначала откройте переписку на этом устройстве")
        if (chat.type == "saved") return envelope.encrypt(text, mine.publicKeyBytes, mine.publicKeyBytes)
        val peer = chat.peer(myId)?.id ?: throw KeyException("Собеседник удалил аккаунт")
        val key = peerKey(peer)
        val bytes = key?.fromBase64()?.takeIf { it.size == Nacl.KEY_BYTES }
            ?: throw KeyException("Собеседник ещё не настроил шифрование. Написать пока нельзя")
        if (trust.meet(peer, key) == PeerKey.State.Changed) throw KeyException("Ключ собеседника изменился. Откройте чат и подтвердите новый ключ")
        return envelope.encrypt(text, bytes, mine.publicKeyBytes)
    }

    private suspend fun peerKey(peer: String) = peerKeys.value[peer] ?: api.publicKey(peer)?.also { found -> peerKeys.update { it + (peer to found) } }

    // --- сверка ключей ---

    /** Узнать, прежний ли у собеседника ключ. Нет связи — останется то, что знали. */
    suspend fun checkPeer(peer: String) { attempt { peerKey(peer)?.takeIf { it.fromBase64()?.size == Nacl.KEY_BYTES }?.let { trust.meet(peer, it) } } }

    /** Код для сверки с собеседником; null — наш ключ ещё не готов. */
    fun safetyCode(peer: PeerKey): SafetyCode? =
        keyring.account()?.takeIf { _keys.value == KeyStatus.Ready }?.let { SafetyCode.of(it.publicKey, peer.publicKey, platform) }

    /** Коды совпали или человек доверяет новому ключу. publicKey — тот, чей код он видел: за это время ключ мог смениться ещё раз. */
    suspend fun verifyPeer(peer: String, publicKey: String) {
        trust.verify(peer, publicKey)
        checkPeer(peer)
    }

    suspend fun dismissRekey(peer: String) = trust.dismiss(peer)

    // --- чаты ---

    suspend fun refreshChats(): Unit = refreshing.withLock {
        try {
            // Пока шёл запрос, могло прийти сообщение или открыться новый чат: такой ответ уже устарел, спрашиваем снова.
            var fresh: List<Chat>
            var attempts = 0
            do {
                val before = chatsRevision.value
                fresh = api.chats().map { c -> c.copy(lastMessage = c.lastMessage?.let(::open)) }
            } while (chatsRevision.value != before && ++attempts < 3)
            _chats.value = fresh.sortedByDescending(::activity)
            _chatsLoaded.value = true
            _read.tryEmit(fresh.filter { it.unreadCount == 0 }.mapTo(HashSet()) { it.id })
            saveChats()
        } catch (e: ApiException) {
            if (!e.isTemporary) throw e
        }
    }

    suspend fun search(query: String): List<User> = if (query.trim().length < 2) emptyList() else api.searchUsers(query.trim()).filter { it.id != myId }
    suspend fun contacts(): List<Contact> = api.contacts().filter { it.user.id != myId }
    /** Есть ли на сервере резервная копия ключей. */
    suspend fun hasBackup(): Boolean = api.keyBackup() != null
    suspend fun openDirect(userId: String): Chat = remember(api.openDirect(userId))
    suspend fun openSaved(): Chat = remember(api.openSaved())

    private fun remember(chat: Chat): Chat {
        chatsRevision.update { it + 1 }
        _chats.update { list -> if (list.any { it.id == chat.id }) list else (list + chat).sortedByDescending(::activity) }
        saveChats()
        return _chats.value.firstOrNull { it.id == chat.id } ?: chat
    }

    private fun activity(chat: Chat): Instant = time(chat.lastActivityAt ?: chat.createdAt)

    // --- лента ---

    fun history(chatId: String): StateFlow<History> = historyFlow(chatId)

    private fun historyFlow(chatId: String): MutableStateFlow<History> {
        histories.value[chatId]?.let { return it }
        val created = MutableStateFlow(History(loading = true))
        histories.update { if (chatId in it) it else it + (chatId to created) }
        return histories.value.getValue(chatId)
    }

    /** Чат открыт на экране: показать сохранённое, догрузить свежее, отметить прочитанным. */
    suspend fun setActive(chatId: String) {
        activeChat.value = chatId
        val history = historyFlow(chatId)
        if (history.value.messages.isEmpty()) {
            load<List<Message>>("messages/$chatId")?.let { saved -> history.update { h -> if (h.messages.isEmpty()) h.copy(messages = saved.map(::open)) else h } }
        }
        scope.launch { checkPeerOf(chatId) }
        refreshLatest(chatId)
    }

    private suspend fun checkPeerOf(chatId: String) { _chats.value.firstOrNull { it.id == chatId && it.type == "direct" }?.peer(myId)?.let { checkPeer(it.id) } }

    /** Чат закрыли. Если уже открыли другой, его не трогаем. */
    fun leave(chatId: String) { activeChat.compareAndSet(chatId, null) }

    private suspend fun refreshLatest(chatId: String) {
        val history = historyFlow(chatId)
        history.update { it.copy(loading = true, error = null) }
        try {
            val fresh = api.messages(chatId).map(::open)
            history.update { it.merge(fresh) }
            saveHistory(chatId)
            acknowledge(chatId)
        } catch (e: ApiException) {
            history.update { it.copy(loading = false, error = e.message) }
        }
    }

    private fun History.merge(fresh: List<Message>): History =
        splice(messages, complete, fresh, PAGE, { it.id }, { it.createdAt }).let { (list, all) -> History(list, all) }

    suspend fun loadOlder(chatId: String) {
        val history = historyFlow(chatId)
        val before = history.value
        if (before.complete || before.loading || before.messages.isEmpty()) return
        history.update { it.copy(loading = true) }
        try {
            val page = api.messages(chatId, before.messages.first().id).map(::open)
            history.update { h ->
                val known = h.messages.mapTo(HashSet()) { it.id }
                h.copy(messages = page.filter { it.id !in known } + h.messages, complete = page.size < PAGE, loading = false, error = null)
            }
        } catch (e: ApiException) {
            history.update { it.copy(loading = false, error = e.message) }
        }
    }

    // --- отправка ---

    /** Сообщение сразу встаёт в очередь (видно «часиками») и уходит, когда есть связь. */
    suspend fun sendText(chatId: String, text: String, replyTo: Message? = null) {
        if (enqueue(chatId, text, replyTo) != null) scope.launch { flushOutbox() }
    }

    private suspend fun enqueue(chatId: String, text: String, replyTo: Message?): String? {
        val body = text.trim()
        if (body.isEmpty()) return null
        val item = OutboxItem(platform.random(16).toHex(), chatId, body, Clock.System.now().toString(), replyTo?.let { Reply(it.id, it.senderId, it.payload) })
        _outbox.update { it + item }
        save("outbox") { QuazarJson.encodeToString(_outbox.value) }
        return item.clientId
    }

    fun retry(clientId: String) {
        updateOutbox { list -> list.map { if (it.clientId == clientId) it.copy(error = null) else it } }
        scope.launch { flushOutbox() }
    }

    fun discard(clientId: String) = updateOutbox { list -> list.filterNot { it.clientId == clientId } }

    private fun updateOutbox(change: (List<OutboxItem>) -> List<OutboxItem>) {
        _outbox.update(change)
        scope.launch { save("outbox") { QuazarJson.encodeToString(_outbox.value) } }
    }

    private suspend fun flushOutbox(): Unit = sending.withLock {
        while (true) {
            val item = _outbox.value.firstOrNull { it.error == null } ?: return@withLock
            val chat = _chats.value.firstOrNull { it.id == item.chatId }
            try {
                // Список чатов ещё не пришёл с сервера — подождём его; в свежем чата нет — отправить некуда.
                if (chat == null) { if (_chatsLoaded.value) throw KeyException("Чат недоступен") else return@withLock }
                // Ключи ещё не сверены с сервером: это не отказ, подождём.
                if (chat.isEncrypted && (_keys.value is KeyStatus.Checking || _keys.value is KeyStatus.Failed)) return@withLock
                val sent = api.send(chat.id, seal(chat, item.text), item.clientId, item.replyTo?.id)
                insert(open(sent))
                updateOutbox { list -> list.filterNot { it.clientId == item.clientId } }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (e is ApiException && e.isTemporary) {
                    // Соединение живо, а запрос не прошёл — повторим сами; без соединения повторит catchUp.
                    scope.launch { delay(RETRY_MS); if (connected.value) flushOutbox() }
                    return@withLock
                }
                updateOutbox { list -> list.map { if (it.clientId == item.clientId) it.copy(error = e.message ?: "Не отправлено") else it } }
            }
        }
    }

    // --- без живого соединения: приложение закрыто, его разбудило уведомление ---

    /** Сообщение, о котором пришло уведомление, уже расшифрованное. null — его нет среди свежих. */
    suspend fun incoming(chatId: String, messageId: String): Message? =
        api.messages(chatId, limit = RECENT).firstOrNull { it.id == messageId }?.let(::open)

    /** Ответ из уведомления. null — ушёл; с error — сервер отказал; без error — ждёт связи в очереди. */
    suspend fun answer(chatId: String, text: String): OutboxItem? {
        val id = enqueue(chatId, text, null) ?: return null
        flush()
        return _outbox.value.firstOrNull { it.clientId == id }
    }

    /** Отправить очередь: чаты и ключи сверяем сами, раз соединения нет. */
    suspend fun flush() {
        if (_outbox.value.none { it.error == null }) return
        if (!_chatsLoaded.value) refreshChats()
        if (_keys.value != KeyStatus.Ready) syncKeys()
        flushOutbox()
    }

    suspend fun markRead(chatId: String, upToMessageId: String) {
        api.markRead(chatId, upToMessageId)
        // Могли прийти и более новые: точный счёт даст сервер при открытии.
        if (_chats.value.firstOrNull { it.id == chatId }?.lastMessage?.id == upToMessageId) setUnread(chatId, 0)
    }

    suspend fun registerPush(address: String, version: String) = api.registerPush(address, version)
    suspend fun testPush(address: String) = api.testPush(address)
    /** Уведомления без сервисов Google. Адрес придумывает само приложение: «live:» и случайные знаки. */
    fun liveLine(address: String, version: String, now: () -> Long, onPush: suspend (LivePush) -> Unit) =
        LiveLine(api, address, now, { api.registerPush(address, version) }, onPush)
    suspend fun registerApple(token: String, calls: String?, sandbox: Boolean, version: String) = api.registerApple(token, calls, sandbox, version)
    suspend fun testApple(token: String) = api.testApple(token)

    suspend fun sendPhoto(chatId: String, bytes: ByteArray, mime: String, width: Int, height: Int, replyTo: Message? = null) =
        sendPhotos(chatId, listOf(PhotoFile(bytes, mime, width, height)), "", replyTo)

    /** До шести фото одним сообщением, с подписью или без. Фото уже подготовлены (уменьшены, JPEG). */
    suspend fun sendPhotos(chatId: String, photos: List<PhotoFile>, caption: String, replyTo: Message? = null) {
        val images = photos.map { upload(chatId, it) }
        post(chatId, Payloads.encodeAlbum(images, caption.trim()), images.map { it.id }, replyTo)
    }

    suspend fun sendFile(chatId: String, bytes: ByteArray, name: String, mime: String, replyTo: Message? = null) =
        sendVideo(chatId, bytes, name, mime, null, null, replyTo)

    /** Видео — тот же файл, но с размерами, длительностью и обложкой; video = null — просто файл. */
    suspend fun sendVideo(chatId: String, bytes: ByteArray, name: String, mime: String, video: VideoMeta?, cover: PhotoFile?, replyTo: Message? = null) {
        val file = upload(chatId, bytes)
        val thumb = if (video == null || cover == null) null else upload(chatId, cover)
        val ref = FileRef(file.id, file.key, Payloads.fileName(name), mime, bytes.size.toDouble(), video?.copy(thumb = thumb))
        post(chatId, Payloads.encodeFile(ref), listOfNotNull(file.id, thumb?.id), replyTo)
    }

    suspend fun sendVoice(chatId: String, bytes: ByteArray, mime: String, seconds: Double, wave: List<Double>, replyTo: Message? = null) {
        val file = upload(chatId, bytes)
        post(chatId, Payloads.encodeVoice(VoiceRef(file.id, file.key, mime, seconds, bytes.size.toDouble(), wave)), listOf(file.id), replyTo)
    }

    private class Uploaded(val id: String, val key: String)

    private suspend fun upload(chatId: String, photo: PhotoFile): ImageRef =
        upload(chatId, photo.bytes).let { ImageRef(it.id, it.key, photo.mime, photo.width.toDouble(), photo.height.toDouble(), photo.bytes.size.toDouble()) }

    /** Каждое вложение шифруем своим ключом, а ключ уходит в самом сообщении. */
    private suspend fun upload(chatId: String, bytes: ByteArray): Uploaded {
        val key = platform.random(Nacl.KEY_BYTES)
        val nonce = platform.random(Nacl.NONCE_BYTES)
        val blob = nonce + Nacl.secretbox(bytes, nonce, key)
        val id = api.upload(chatId, blob)
        if (blob.size <= CACHED_BLOB) blobs.write(id, blob)
        return Uploaded(id, key.toBase64())
    }

    private suspend fun post(chatId: String, payload: String, attachments: List<String>, replyTo: Message?) {
        val chat = _chats.value.firstOrNull { it.id == chatId } ?: throw KeyException("Чат недоступен")
        insert(open(api.send(chatId, seal(chat, payload), platform.random(16).toHex(), replyTo?.id, attachments)))
    }

    /** null — вложение удалено по сроку хранения или повреждено. */
    suspend fun attachment(chatId: String, id: String, key64: String): ByteArray? {
        if (key64.startsWith("star:")) return try {
            val star = key64.removePrefix("star:")
            if (star.startsWith(Visits.PLACE)) visits.file(star, id) else if (star.endsWith(":thumb")) api.starThumb(star.removeSuffix(":thumb"), id) else api.starFile(star, id)
        } catch (e: ApiException) { if (e.status == 404) null else throw e }
        val key = key64.fromBase64()?.takeIf { it.size == Nacl.KEY_BYTES } ?: return null
        val blob = blobs.read(id) ?: try { api.download(chatId, id).also { if (it.size <= CACHED_BLOB) blobs.write(id, it) } }
            catch (e: ApiException) { if (e.status == 404) return null else throw e }
        if (blob.size <= Nacl.NONCE_BYTES) return null
        return Nacl.secretboxOpen(blob.copyOfRange(Nacl.NONCE_BYTES, blob.size), blob.copyOf(Nacl.NONCE_BYTES), key)
    }

    suspend fun image(chatId: String, ref: ImageRef): ByteArray? = attachment(chatId, ref.id, ref.key)

    suspend fun avatar(path: String): ByteArray = api.avatar(path)

    /** Каталог стикеров: сначала сохранённый, затем с сервера — один раз за запуск. */
    suspend fun loadStickers(): Unit = stickersLoading.withLock {
        if (stickersFresh) return@withLock
        if (_stickers.value.isEmpty()) load<List<StickerPack>>("stickers")?.let { _stickers.value = it }
        try {
            val packs = api.stickerPacks()
            _stickers.value = packs
            stickersFresh = true
            save("stickers") { QuazarJson.encodeToString(packs) }
        } catch (e: ApiException) {
            // Без связи хватит и сохранённого.
            if (_stickers.value.isEmpty()) throw e
        }
    }

    /** Анимация Lottie. По её адресу всегда один и тот же файл, поэтому хватает одной загрузки. */
    suspend fun stickerFile(sticker: StickerInfo): ByteArray {
        val name = "sticker" + sticker.url.map { if (it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it == '_' || it == '-') it else '.' }.joinToString("")
        return blobs.read(name) ?: api.stickerFile(sticker.url).also { blobs.write(name, it) }
    }

    suspend fun edit(message: Message, text: String) {
        val chat = _chats.value.firstOrNull { it.id == message.chatId } ?: return
        val out = api.edit(chat.id, message.id, seal(chat, text.trim()))
        edited(chat.id, message.id, text.trim(), out.editedAt)
    }

    suspend fun delete(message: Message) { api.delete(message.chatId, message.id); removed(message.chatId, message.id) }
    suspend fun hide(message: Message) { api.hide(message.chatId, message.id); removed(message.chatId, message.id) }

    /** Поставить реакцию; повторно та же — снять. */
    suspend fun react(message: Message, emoji: String) {
        val chat = _chats.value.firstOrNull { it.id == message.chatId } ?: return
        val next = emoji.takeIf { message.reactions.none { it.userId == myId && it.payload == emoji } }
        api.react(chat.id, message.id, next?.let { seal(chat, it) })
        reacted(chat.id, message.id, myId, next)
    }

    /** Человек набирает текст; серверу — не чаще раза в 3 секунды. */
    suspend fun typing(chatId: String) {
        val now = Clock.System.now()
        if (typingSentAt?.let { (now - it).inWholeMilliseconds < 3_000 } == true) return
        typingSentAt = now
        realtime.send(buildJsonObject { put("type", "typing"); put("chat_id", chatId) })
    }

    // --- события сервера ---

    private suspend fun onEvent(type: String, e: JsonObject) {
        when (type) {
            "new_message" -> {
                val chatId = e.string("chat_id") ?: return
                val sender = e.string("sender_id")
                val message = open(Message(
                    id = e.string("message_id") ?: return, chatId = chatId, senderId = sender,
                    payload = e.string("payload") ?: return, status = e.string("status") ?: Message.SENT,
                    createdAt = e.string("timestamp") ?: return, expiresAt = e.string("expires_at"),
                    replyTo = (e["reply_to"] as? JsonObject)?.let { QuazarJson.decodeFromJsonElement<Reply>(it) },
                ))
                if (sender != null) stopTyping(chatId, sender)
                if (_chats.value.none { it.id == chatId }) { scope.launch { runCatching { refreshChats() }; acknowledge(chatId) } }
                insert(message)
                if (sender != myId) {
                    if (activeChat.value == chatId) acknowledge(chatId)
                    else sendStatus(listOf(message.id), Message.DELIVERED)
                }
            }
            "message_edited" -> edited(e.string("chat_id") ?: return, e.string("message_id") ?: return, open(e.string("payload") ?: return), e.string("edited_at"))
            "message_deleted" -> removed(e.string("chat_id") ?: return, e.string("message_id") ?: return)
            "message_reaction" -> {
                val payload = e.string("payload")?.let(::open)
                if (payload != null && Envelope.isEncrypted(payload)) return
                reacted(e.string("chat_id") ?: return, e.string("message_id") ?: return, e.string("user_id") ?: return, payload)
            }
            "message_status" -> {
                val id = e.string("message_id") ?: return
                val status = e.string("status") ?: return
                val chatId = histories.value.entries.firstOrNull { (_, h) -> h.value.messages.any { it.id == id } }?.key
                    ?: _chats.value.firstOrNull { it.lastMessage?.id == id }?.id ?: return
                change(chatId, id) { if (Message.rank(status) > Message.rank(it.status)) it.copy(status = status) else it }
            }
            "chat_read" -> {
                val chatId = e.string("chat_id") ?: return
                val upTo = time(e.string("read_up_to") ?: return)
                val chat = _chats.value.firstOrNull { it.id == chatId } ?: return
                val last = chat.lastMessage
                if (last == null || time(last.createdAt) <= upTo) setUnread(chatId, 0) else if (chat.unreadCount > 0) scope.launch { runCatching { refreshChats() } }
            }
            "typing" -> startTyping(e.string("chat_id") ?: return, e.string("user_id") ?: return)
            "presence" -> { val p = QuazarJson.decodeFromJsonElement<Presence>(e); _presence.update { it + (p.userId to p) } }
            "presence_snapshot" -> _presence.value = e.getValue("users").jsonArray.map { QuazarJson.decodeFromJsonElement<Presence>(it) }.associateBy { it.userId }
            "key_changed" -> {
                val id = e.string("user_id") ?: return
                peerKeys.update { it - id }
                if (id == myId) scope.launch { syncKeys() }
                // С кем не переписывались, о том и помнить нечего.
                else if (trust.knows(id)) scope.launch { checkPeer(id) }
            }
            "notify_setting" -> noticeRules.onEvent(e)
            "key_archive" -> scope.launch { syncKeys() }
            "user_updated" -> {
                val changed = QuazarJson.decodeFromJsonElement<User>(e.getValue("user"))
                _chats.update { list -> list.map { c -> c.copy(members = c.members.map { if (it.user.id == changed.id) it.copy(user = changed) else it }) } }
                if (changed.id == myId) _premium.value = changed.premium
            }
            else -> when {
                type.startsWith("call_") -> {
                    // Звонит тот, с кем ещё не говорили: без чата не узнать, как его зовут.
                    if (type == "call_invite" && _chats.value.none { it.id == e.string("chat_id") }) scope.launch { runCatching { refreshChats() } }
                    calls.onEvent(type, e)
                }
                type.startsWith("star_") || type == "stargazer_history" -> { stars.onEvent(type, e); guides.onEvent(type, e.string("star_id")) }
                type.startsWith("planet_") || type == "blocks_changed" || type == "room_activity_state" -> rooms.onEvent(type, e)
            }
        }
    }

    private fun insert(message: Message) {
        chatsRevision.update { it + 1 }
        histories.value[message.chatId]?.update { h ->
            when {
                h.messages.any { it.id == message.id } -> h
                // Лента ещё не загружена: одно сообщение не выдаём за всю историю.
                h.messages.isEmpty() && h.loading -> h
                else -> h.copy(messages = (h.messages + message).let { list ->
                    if (h.messages.isEmpty() || time(h.messages.last().createdAt) <= time(message.createdAt)) list else list.sortedBy { time(it.createdAt) }
                })
            }
        }
        _chats.update { list ->
            list.map { c ->
                if (c.id != message.chatId || c.lastMessage?.id == message.id) return@map c
                val previous = c.lastMessage
                if (previous != null && time(previous.createdAt) > time(message.createdAt)) return@map c
                val unread = if (message.senderId == myId || activeChat.value == c.id) c.unreadCount else c.unreadCount + 1
                c.copy(lastMessage = message, lastActivityAt = message.createdAt, unreadCount = unread)
            }.sortedByDescending(::activity)
        }
        saveHistory(message.chatId)
        saveChats()
    }

    private fun change(chatId: String, id: String, edit: (Message) -> Message) {
        histories.value[chatId]?.update { h -> h.copy(messages = h.messages.map { if (it.id == id) edit(it) else it }) }
        _chats.update { list -> list.map { c -> if (c.id == chatId && c.lastMessage?.id == id) c.copy(lastMessage = edit(c.lastMessage)) else c } }
        saveHistory(chatId)
        saveChats()
    }

    private fun edited(chatId: String, id: String, payload: String, at: String?) {
        change(chatId, id) { it.copy(payload = payload, editedAt = at ?: it.editedAt) }
        histories.value[chatId]?.update { h ->
            h.copy(messages = h.messages.map { if (it.replyTo?.id == id) it.copy(replyTo = it.replyTo.copy(payload = payload)) else it })
        }
    }

    private fun reacted(chatId: String, id: String, userId: String, emoji: String?) =
        change(chatId, id) { m -> m.copy(reactions = m.reactions.filterNot { it.userId == userId } + listOfNotNull(emoji?.let { Reaction(userId, it) })) }

    private fun removed(chatId: String, id: String) {
        histories.value[chatId]?.update { h -> h.copy(messages = h.messages.filterNot { it.id == id }) }
        saveHistory(chatId)
        // Какое сообщение теперь последнее и сколько непрочитанных, знает сервер.
        if (_chats.value.any { it.id == chatId && it.lastMessage?.id == id }) {
            _chats.update { list -> list.map { c -> if (c.id == chatId) c.copy(lastMessage = histories.value[chatId]?.value?.messages?.lastOrNull()) else c } }
        }
        scope.launch { runCatching { refreshChats() } }
    }

    /** Отметить прочитанным всё загруженное, если чат перед глазами. Не ушло — повторит catchUp. */
    private suspend fun acknowledge(chatId: String) {
        if (activeChat.value != chatId) return
        val group = _chats.value.firstOrNull { it.id == chatId }?.type == "group"
        val ids = histories.value[chatId]?.value?.messages.orEmpty()
            .filter { it.senderId != null && it.senderId != myId && (if (group) !it.readByMe else Message.rank(it.status) < 2) }.map { it.id }
        if (ids.isNotEmpty()) {
            if (!sendStatus(ids, Message.READ)) return
            val done = ids.toSet()
            histories.value[chatId]?.update { h -> h.copy(messages = h.messages.map { if (it.id in done) it.copy(status = Message.READ, readByMe = true) else it }) }
            saveHistory(chatId)
        }
        setUnread(chatId, 0)
    }

    private suspend fun sendStatus(ids: List<String>, status: String): Boolean = ids.chunked(250).all { part ->
        realtime.send(buildJsonObject {
            put("type", "message_status")
            put("status", status)
            putJsonArray("message_ids") { part.forEach { add(it) } }
        })
    }

    private fun setUnread(chatId: String, count: Int) {
        chatsRevision.update { it + 1 }
        if (count == 0) _read.tryEmit(setOf(chatId))
        if (_chats.value.none { it.id == chatId && it.unreadCount != count }) return
        _chats.update { list -> list.map { if (it.id == chatId) it.copy(unreadCount = count) else it } }
        saveChats()
    }

    private suspend fun startTyping(chatId: String, userId: String): Unit {
        _typing.update { it + (chatId to (it[chatId].orEmpty() + userId)) }
        jobsLock.withLock {
            typingJobs.remove("$chatId|$userId")?.cancel()
            typingJobs["$chatId|$userId"] = scope.launch { delay(6_000); stopTyping(chatId, userId) }
        }
    }

    private fun stopTyping(chatId: String, userId: String): Unit = _typing.update { all ->
        val rest = all[chatId].orEmpty() - userId
        if (rest.isEmpty()) all - chatId else all + (chatId to rest)
    }

    // --- снимки на устройстве ---

    private fun saveChats() = saveSoon("chats") { QuazarJson.encodeToString(_chats.value) }
    private fun saveHistory(chatId: String) = saveSoon("messages/$chatId") {
        // Исчезающие сообщения на диск не пишем: иначе они пережили бы свой срок.
        QuazarJson.encodeToString(histories.value[chatId]?.value?.messages.orEmpty().filter { it.expiresAt == null }.takeLast(CACHED))
    }

    /** Частые изменения подряд — одна запись. */
    private fun saveSoon(name: String, value: () -> String) {
        scope.launch {
            jobsLock.withLock {
                saveJobs[name]?.cancel()
                saveJobs[name] = scope.launch { delay(400); save(name, value) }
            }
        }
    }

    private suspend fun save(name: String, value: () -> String) = withContext(NonCancellable) {
        writes.withLock { if (!closed) runCatching { store.write("$SNAPSHOTS$myId/$name", value().encodeToByteArray()) } }
    }

    private suspend inline fun <reified T> load(name: String): T? =
        attempt { store.read("$SNAPSHOTS$myId/$name")?.let { QuazarJson.decodeFromString<T>(it.decodeToString()) } }

    private inline fun <T> attempt(block: () -> T): T? = try { block() } catch (e: CancellationException) { throw e } catch (_: Exception) { null }


    private companion object {
        const val SNAPSHOTS = "data/"
        const val PAGE = 50
        /** Сколько последних сообщений смотреть ради одного из уведомления. */
        const val RECENT = 20
        const val CACHED = 200
        /** Вложения крупнее в кэше не держим: он занял бы весь телефон. */
        const val CACHED_BLOB = 20 * 1024 * 1024
        const val RETRY_MS = 20_000L
    }
}
