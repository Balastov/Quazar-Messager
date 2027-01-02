package ru.quazarmsg.core.api

import io.ktor.client.HttpClient
import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.HttpTimeoutConfig
import io.ktor.client.plugins.timeout
import io.ktor.client.plugins.websocket.WebSockets
import io.ktor.client.request.HttpRequestBuilder
import io.ktor.client.request.header
import io.ktor.client.request.parameter
import io.ktor.client.request.preparePost
import io.ktor.client.request.request
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsChannel
import io.ktor.client.statement.bodyAsText
import io.ktor.client.statement.readRawBytes
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.contentType
import io.ktor.http.encodeURLPathPart
import io.ktor.utils.io.readUTF8Line
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.add
import ru.quazarmsg.core.call.IceServers
import ru.quazarmsg.core.chat.NoticeLevel
import ru.quazarmsg.core.chat.NoticeRule
import ru.quazarmsg.core.chat.NoticeScope
import ru.quazarmsg.core.guide.BoardItem
import ru.quazarmsg.core.guide.BoardPage
import ru.quazarmsg.core.guide.Decided
import ru.quazarmsg.core.guide.GuideRoom
import ru.quazarmsg.core.guide.GuideState
import ru.quazarmsg.core.guide.QueueDecision
import ru.quazarmsg.core.guide.VisitInfo
import ru.quazarmsg.core.guide.VisitMessage
import ru.quazarmsg.core.guide.VisitPage
import ru.quazarmsg.core.guide.VisitProfile
import ru.quazarmsg.core.guide.VisitState
import ru.quazarmsg.core.guide.VisitUpload
import ru.quazarmsg.core.room.Knock
import ru.quazarmsg.core.room.RoomTicket
import ru.quazarmsg.core.room.Watching
import ru.quazarmsg.core.star.Channel
import ru.quazarmsg.core.star.InvitePreview
import ru.quazarmsg.core.star.Booking
import ru.quazarmsg.core.star.Gathering
import ru.quazarmsg.core.star.GatheringStep
import ru.quazarmsg.core.star.Poll
import ru.quazarmsg.core.star.SeriesScope
import ru.quazarmsg.core.star.Rewrite
import ru.quazarmsg.core.star.RoomKind
import ru.quazarmsg.core.star.Star
import ru.quazarmsg.core.star.StargazerExchange
import ru.quazarmsg.core.star.StarFile
import ru.quazarmsg.core.star.StarInfo
import ru.quazarmsg.core.star.StarInvite
import ru.quazarmsg.core.star.StarLimits
import ru.quazarmsg.core.star.StarMessage
import ru.quazarmsg.core.star.StarTask
import ru.quazarmsg.core.star.StarTasks
import ru.quazarmsg.core.star.StarUnread
import ru.quazarmsg.core.star.TaskDraft
import ru.quazarmsg.core.star.TaskTime
import kotlin.time.Instant

val QuazarJson = Json { ignoreUnknownKeys = true; coerceInputValues = true; explicitNulls = false }

/** Ошибка запроса с текстом для человека. status 0 — до сервера не достучались. */
class ApiException(val status: Int, message: String, cause: Throwable? = null) : Exception(message, cause) {
    val isNetwork get() = status == 0
    /** Сервер временно не справился — запрос стоит повторить. */
    val isTemporary get() = status == 0 || status == 408 || status == 429 || status >= 500
}

/** Кто обращается: попадает в журнал входов («android-native/0.1.0») и в список устройств. */
data class ClientInfo(val name: String, val userAgent: String)

class QuazarApi(engine: HttpClientEngine, val server: String, private val client: ClientInfo) {
    /** Токен входа; null — не вошли. */
    var token: String? = null
    /** Сервер ответил 401 на запрос с этим токеном. */
    var onRejected: (reason: String) -> Unit = {}

    internal val http = HttpClient(engine) {
        expectSuccess = false
        followRedirects = false
        install(HttpTimeout) { connectTimeoutMillis = 15_000; requestTimeoutMillis = 30_000; socketTimeoutMillis = 30_000 }
        install(WebSockets)
    }

    internal fun HttpRequestBuilder.identify() {
        header("X-Quazar-Client", client.name)
        header(HttpHeaders.UserAgent, client.userAgent)
    }

    // --- вход ---

    suspend fun loginProviders() = decode<LoginProviders>(call(HttpMethod.Get, "/auth/providers", anonymous = true))
    suspend fun oauthExchange(provider: OAuthProvider, code: String, verifier: String) =
        post<OAuthResult>("/auth/${provider.id}/exchange", anonymous = true) { put("code", code); put("verifier", verifier) }
    suspend fun startPhoneLogin(phone: String) = post<PhoneCheck>("/auth/phone-login/start", anonymous = true) { put("phone", phone) }
    suspend fun phoneLoginStatus(token: String, code: String? = null) = post<PhoneCheck>("/auth/phone-login/status", anonymous = true) {
        put("verification_token", token)
        if (code != null) put("code", code)
    }
    suspend fun completePhoneLogin(token: String) =
        post<Token>("/auth/phone-login/complete", anonymous = true) { put("verification_token", token) }.accessToken
    suspend fun startCodeLogin(phone: String) = post<CodeLogin>("/auth/code-login/start", anonymous = true) { put("phone", phone) }
    suspend fun completeCodeLogin(token: String, code: String) =
        post<Token>("/auth/code-login/complete", anonymous = true) { put("login_token", token); put("code", code) }.accessToken
    // Новый аккаунт: номер подтверждают так же, как при входе, но другими адресами.
    suspend fun startPhoneCheck(phone: String) = post<PhoneCheck>("/auth/phone-verification/start", anonymous = true) { put("phone", phone) }
    suspend fun phoneCheckStatus(token: String, code: String? = null) = post<PhoneCheck>("/auth/phone-verification/status", anonymous = true) {
        put("verification_token", token)
        if (code != null) put("code", code)
    }
    suspend fun checkNickname(name: String) =
        decode<NicknameCheck>(call(HttpMethod.Get, "/auth/username-available", anonymous = true) { parameter("username", name) })
    /** proof — подтверждение номера. Вернёт вход в новый аккаунт. */
    suspend fun register(person: NewAccount, proof: String) = post<Token>("/auth/register", anonymous = true) {
        put(person); put("phone_verification_token", proof)
        if (person.email.isNotBlank()) put("email", person.email.trim())
    }.accessToken
    /** Новичок пришёл через Яндекс ID или Битрикс24; proof не нужен, если номер подтвердил Яндекс. Почту сервер берёт у них сам. */
    suspend fun oauthRegister(provider: OAuthProvider, code: String, verifier: String, person: NewAccount, proof: String?) =
        post<Token>("/auth/${provider.id}/complete", anonymous = true) {
            put("code", code); put("verifier", verifier); put(person)
            if (proof != null) put("phone_verification_token", proof)
        }.accessToken
    private fun JsonObjectBuilder.put(person: NewAccount) {
        put("phone", person.phone); put("username", person.nickname); put("phone_discoverable", person.discoverable)
        if (person.firstName.isNotBlank()) put("first_name", person.firstName)
        if (person.lastName.isNotBlank()) put("last_name", person.lastName)
    }
    suspend fun passkeyLoginOptions() = post<PasskeyOptions>("/auth/passkeys/login/options", anonymous = true) {}
    suspend fun passkeyLogin(challengeId: String, credential: JsonObject) =
        post<PasskeyLogin>("/auth/passkeys/login", anonymous = true) { put("challenge_id", challengeId); put("credential", credential) }
    /** «Катапультирование»: сервер завершает все входы, и каждое устройство стирает у себя ключи. */
    /** Что будет со своими Звёздами, если удалить аккаунт. */
    suspend fun deletionPlan() = get<DeletionPlan>("/users/me/deletion")
    /** proof — подтверждение звонком (startProof); null — номера в аккаунте нет, и серверу хватит свежего входа. */
    suspend fun deleteAccount(proof: String?) { call(HttpMethod.Post, "/users/me/deletion", json { if (proof != null) put("phone_proof", proof) }) }
    suspend fun eject() { call(HttpMethod.Post, "/auth/eject") }
    suspend fun endSession() { call(HttpMethod.Delete, "/auth/devices/current") }

    // --- ключи доступа и подтверждение, что это владелец ---

    suspend fun passkeys() = get<List<Passkey>>("/auth/passkeys")
    /** 403 — вошли давно, нужен proof: подтверждение звонком. */
    suspend fun passkeyOptions(proof: String?) = post<PasskeyOptions>("/auth/passkeys/register/options") { if (proof != null) put("phone_proof", proof) }
    suspend fun addPasskey(challengeId: String, credential: JsonObject, name: String, keyBackup: String?) = post<Passkey>("/auth/passkeys/register") {
        put("challenge_id", challengeId); put("credential", credential); put("name", name)
        if (keyBackup != null) put("key_backup", keyBackup)
    }
    suspend fun savePasskeyBackup(id: String, keyBackup: String): Passkey =
        decode(call(HttpMethod.Put, "/auth/passkeys/${seg(id)}/key-backup", json { put("key_backup", keyBackup) }))
    suspend fun removePasskey(id: String) { call(HttpMethod.Delete, "/auth/passkeys/${seg(id)}") }
    suspend fun startProof() = post<PhoneCheck>("/users/me/phone-reauth/start") {}
    suspend fun proofStatus(token: String, code: String? = null) = post<PhoneCheck>("/users/me/phone-reauth/status") { put("verification_token", token); if (code != null) put("code", code) }

    // --- люди и ключи ---

    suspend fun me() = get<User>("/users/me")
    suspend fun searchUsers(query: String) = get<List<User>>("/users/search") { parameter("q", query) }
    /** Картинка профиля. Адрес сервер даёт относительным; на чужой адрес не ходим. */
    /** Кого из телефонной книги нашли в Quazar; книгу сверяли на любом из устройств. */
    suspend fun contacts() = get<Contacts>("/contacts").contacts
    suspend fun avatar(path: String): ByteArray {
        if (!path.startsWith("/") || path.startsWith("//")) throw ApiException(404, "Картинка недоступна")
        return call(HttpMethod.Get, path, root = "").readRawBytes()
    }
    suspend fun publicKey(userId: String) = get<PublicKey>("/users/${seg(userId)}/key").publicKey
    suspend fun uploadPublicKey(key: String) { call(HttpMethod.Put, "/users/me/key", json { put("public_key", key) }) }
    suspend fun keyBackup() = get<BackupBlob>("/users/me/key-backup").backup
    suspend fun keyArchives() = get<List<ArchiveBlob>>("/users/me/key-archive")
    suspend fun uploadKeyArchive(forKey: String, blob: String) {
        call(HttpMethod.Post, "/users/me/key-archive", json { put("for_key", forKey); put("blob", blob) })
    }
    suspend fun reportKey(key: String?) { call(HttpMethod.Put, "/auth/devices/current/key", json { put("public_key", key) }) }

    // --- ключи с другого устройства ---

    suspend fun requestKeys(publicKey: String, secret: String, deviceName: String, commitment: String) =
        post<KeyRequest>("/auth/device-pairing/key-requests") {
            put("public_key", publicKey); put("receiver_secret", secret); put("device_name", deviceName); put("commitment", commitment)
        }.request
    suspend fun keyRequestStatus(id: String, secret: String) =
        post<ru.quazarmsg.core.crypto.PairView>("/auth/device-pairing/requests/${seg(id)}/status", anonymous = true) { put("receiver_secret", secret) }
    suspend fun revealNonce(id: String, secret: String, nonce: String) =
        post<ru.quazarmsg.core.crypto.PairView>("/auth/device-pairing/key-requests/${seg(id)}/reveal") { put("receiver_secret", secret); put("nonce", nonce) }
    suspend fun consumeKeys(id: String, secret: String) =
        post<KeyConsumption>("/auth/device-pairing/key-requests/${seg(id)}/consume") { put("receiver_secret", secret) }
    suspend fun cancelKeyRequest(id: String, secret: String) {
        call(HttpMethod.Post, "/auth/device-pairing/requests/${seg(id)}/cancel", json { put("receiver_secret", secret) }, anonymous = true)
    }

    // --- чаты ---

    suspend fun chats() = get<List<Chat>>("/chats")
    suspend fun chat(id: String) = get<Chat>("/chats/${seg(id)}")
    suspend fun openDirect(userId: String) = post<Chat>("/chats/direct") { put("user_id", userId) }
    suspend fun openSaved() = post<Chat>("/chats/saved") {}
    suspend fun messages(chatId: String, beforeId: String? = null, limit: Int? = null) =
        get<List<Message>>("/chats/${seg(chatId)}/messages") {
            if (beforeId != null) parameter("before_id", beforeId)
            if (limit != null) parameter("limit", limit)
        }
    /** Прочитано до этого сообщения включительно — без живого соединения. */
    suspend fun markRead(chatId: String, upToMessageId: String) {
        call(HttpMethod.Post, "/chats/${seg(chatId)}/read", json { put("up_to_message_id", upToMessageId) })
    }

    /** clientId — метка отправки: повтор с той же меткой не создаёт второго сообщения. */
    suspend fun send(chatId: String, payload: String, clientId: String, replyToId: String? = null, attachmentIds: List<String> = emptyList()) =
        post<Message>("/chats/${seg(chatId)}/messages") {
            put("payload", payload)
            put("client_id", clientId)
            if (replyToId != null) put("reply_to_id", replyToId)
            if (attachmentIds.isNotEmpty()) putJsonArray("attachment_ids") { attachmentIds.forEach { add(it) } }
        }

    suspend fun edit(chatId: String, messageId: String, payload: String): Message =
        decode(call(HttpMethod.Patch, "/chats/${seg(chatId)}/messages/${seg(messageId)}", json { put("payload", payload) }))
    suspend fun delete(chatId: String, messageId: String) { call(HttpMethod.Delete, "/chats/${seg(chatId)}/messages/${seg(messageId)}") }
    suspend fun hide(chatId: String, messageId: String) { call(HttpMethod.Post, "/chats/${seg(chatId)}/messages/${seg(messageId)}/hide") }
    suspend fun react(chatId: String, messageId: String, payload: String?) {
        val path = "/chats/${seg(chatId)}/messages/${seg(messageId)}/reaction"
        if (payload == null) call(HttpMethod.Delete, path) else call(HttpMethod.Put, path, json { put("payload", payload) })
    }

    suspend fun upload(chatId: String, blob: ByteArray): String =
        decode<Uploaded>(call(HttpMethod.Post, "/chats/${seg(chatId)}/attachments", blob, timeoutMs = TRANSFER_MS)).id
    suspend fun download(chatId: String, attachmentId: String): ByteArray =
        call(HttpMethod.Get, "/chats/${seg(chatId)}/attachments/${seg(attachmentId)}", timeoutMs = TRANSFER_MS).readRawBytes()

    // --- Звёзды ---

    /** guide — «Путеводные» показывать умеем: старым приложениям сервер их не отдаёт. */
    suspend fun stars() = get<List<StarInfo>>("/stars") { parameter("guide", true) }
    suspend fun star(id: String) = get<Star>("/stars/${seg(id)}")
    suspend fun starUnread() = get<List<StarUnread>>("/stars/unread") { parameter("guide", true) }
    suspend fun acceptStarRules(id: String) { call(HttpMethod.Post, "/stars/${seg(id)}/rules/accept") }
    suspend fun starLimits() = get<StarLimits>("/stars/limits")
    suspend fun createStar(name: String, kind: String) = post<Star>("/stars") { put("name", name); put("kind", kind) }
    suspend fun starInvites(starId: String) = get<List<StarInvite>>("/stars/${seg(starId)}/invites")
    suspend fun createStarInvite(starId: String, hours: Int?, uses: Int?) = post<StarInvite>("/stars/${seg(starId)}/invites") { put("expires_in_hours", hours); put("max_uses", uses) }
    suspend fun revokeStarInvite(starId: String, code: String) { call(HttpMethod.Delete, "/stars/${seg(starId)}/invites/${seg(code)}") }
    suspend fun invitePreview(code: String) = get<InvitePreview>("/star-invites/${seg(code)}")
    suspend fun joinStar(code: String) = post<Star>("/star-invites/${seg(code)}/join") {}
    suspend fun createSatellite(starId: String, name: String, announcement: Boolean) =
        post<Channel>("/stars/${seg(starId)}/channels") { put("kind", "satellite"); put("name", name); put("announcement", announcement) }
    suspend fun createRoom(starId: String, name: String, kind: RoomKind?, byInvite: Boolean, floorId: String?) = post<Channel>("/stars/${seg(starId)}/channels") {
        put("kind", "planet"); put("name", name); put("access", if (byInvite) "invite" else "open")
        if (kind != null) put("room_kind", kind.wire)
        if (floorId != null) put("floor_id", floorId)
    }
    suspend fun renameChannel(starId: String, channelId: String, name: String): Channel = decode(call(HttpMethod.Patch, channel(starId, channelId), json { put("name", name) }))
    suspend fun deleteChannel(starId: String, channelId: String) { call(HttpMethod.Delete, channel(starId, channelId)) }
    suspend fun starMessages(starId: String, channelId: String, beforeId: String? = null) =
        get<List<StarMessage>>("${channel(starId, channelId)}/messages") { if (beforeId != null) parameter("before_id", beforeId) }
    suspend fun sendStarMessage(starId: String, channelId: String, text: String, replyToId: String? = null, threadId: String? = null, fileId: String? = null) =
        post<StarMessage>("${channel(starId, channelId)}/messages") {
            put("text", text)
            if (replyToId != null) put("reply_to_id", replyToId)
            if (threadId != null) put("thread_id", threadId)
            if (fileId != null) put("file_id", fileId)
        }
    suspend fun starThread(starId: String, channelId: String, rootId: String) = get<List<StarMessage>>("${channel(starId, channelId)}/threads/${seg(rootId)}") { parameter("limit", 200) }
    suspend fun readStarThread(starId: String, channelId: String, rootId: String) { call(HttpMethod.Post, "${channel(starId, channelId)}/threads/${seg(rootId)}/read") }
    suspend fun followStarThread(starId: String, channelId: String, rootId: String, on: Boolean) {
        call(HttpMethod.Put, "${channel(starId, channelId)}/threads/${seg(rootId)}/subscription", json { put("followed", on) })
    }
    suspend fun createPoll(starId: String, channelId: String, question: String, options: List<String>, multiple: Boolean, anonymous: Boolean, minutes: Int?) {
        call(HttpMethod.Post, "${channel(starId, channelId)}/polls", json {
            put("question", question); put("options", JsonArray(options.map(::JsonPrimitive))); put("multiple", multiple); put("anonymous", anonymous); put("closes_in_minutes", minutes)
        })
    }
    suspend fun vote(starId: String, pollId: String, options: List<Int>): Poll =
        decode(call(HttpMethod.Put, "/stars/${seg(starId)}/polls/${seg(pollId)}/vote", json { put("options", JsonArray(options.map(::JsonPrimitive))) }))
    suspend fun closePoll(starId: String, pollId: String) { call(HttpMethod.Post, "/stars/${seg(starId)}/polls/${seg(pollId)}/close") }
    suspend fun gathering(starId: String, id: String, step: GatheringStep): Gathering =
        decode(call(HttpMethod.Post, "/stars/${seg(starId)}/lfg/${seg(id)}/${step.wire}"))
    suspend fun remindGathering(starId: String, id: String, remind: List<Int>?): Gathering =
        decode(call(HttpMethod.Put, "/stars/${seg(starId)}/lfg/${seg(id)}/remind", json { put("remind", minutes(remind)) }))
    /** Брони всех Комнат Звезды; без дат — с этой минуты и на неделю вперёд. */
    suspend fun bookings(starId: String, from: Instant? = null, to: Instant? = null) =
        get<List<Booking>>("/stars/${seg(starId)}/bookings") { if (from != null) parameter("from", from.toString()); if (to != null) parameter("to", to.toString()) }
    suspend fun book(starId: String, channelId: String, title: String, from: Instant, to: Instant, attendees: List<String>, record: Boolean): Booking =
        decode(call(HttpMethod.Post, "${channel(starId, channelId)}/bookings", booking(title, from, to, attendees, record)))
    /** Напоминания не присылаем: сервер оставит прежние. */
    suspend fun rebook(starId: String, id: String, title: String, from: Instant, to: Instant, attendees: List<String>, record: Boolean, scope: SeriesScope): Booking =
        decode(call(HttpMethod.Put, "/stars/${seg(starId)}/bookings/${seg(id)}", booking(title, from, to, attendees, record)) { parameter("scope", scope.wire) })
    suspend fun cancelBooking(starId: String, id: String, scope: SeriesScope) { call(HttpMethod.Delete, "/stars/${seg(starId)}/bookings/${seg(id)}") { parameter("scope", scope.wire) } }
    private fun booking(title: String, from: Instant, to: Instant, attendees: List<String>, record: Boolean) = json {
        put("title", title); put("starts_at", from.toString()); put("ends_at", to.toString())
        put("attendees", JsonArray(attendees.map(::JsonPrimitive))); put("record", record)
    }
    /** Сервер ждёт бронь целиком; меняются только напоминания. */
    suspend fun remindBooking(starId: String, booking: Booking, remind: List<Int>?, scope: SeriesScope): Booking =
        decode(call(HttpMethod.Put, "/stars/${seg(starId)}/bookings/${seg(booking.id)}", json {
            put("title", booking.title); put("starts_at", booking.startsAt); put("ends_at", booking.endsAt)
            put("attendees", JsonArray(booking.attendees.map(::JsonPrimitive))); put("remind", minutes(remind))
        }) { parameter("scope", scope.wire) })
    private fun minutes(all: List<Int>?) = all?.let { JsonArray(it.map(::JsonPrimitive)) } ?: JsonNull
    suspend fun uploadStarFile(starId: String, channelId: String, name: String, mime: String, bytes: ByteArray): StarFile =
        decode(call(HttpMethod.Post, "${channel(starId, channelId)}/files", bytes, timeoutMs = TRANSFER_MS) { parameter("name", name); if (mime.isNotEmpty()) headers[HttpHeaders.ContentType] = mime })
    /** Размеры и обложка своего видео, пока оно не отправлено. */
    suspend fun describeStarVideo(starId: String, fileId: String, w: Int, h: Int, dur: Double, cover: ByteArray) {
        call(HttpMethod.Put, "/stars/${seg(starId)}/files/${seg(fileId)}/video", cover) { parameter("w", w); parameter("h", h); parameter("dur", dur) }
    }
    suspend fun starThumb(starId: String, fileId: String): ByteArray = call(HttpMethod.Get, "/stars/${seg(starId)}/files/${seg(fileId)}/thumb").readRawBytes()
    suspend fun editStarMessage(starId: String, channelId: String, id: String, text: String): StarMessage =
        decode(call(HttpMethod.Patch, "${channel(starId, channelId)}/messages/${seg(id)}", json { put("text", text) }))
    suspend fun deleteStarMessage(starId: String, channelId: String, id: String) { call(HttpMethod.Delete, "${channel(starId, channelId)}/messages/${seg(id)}") }
    suspend fun reactToStarMessage(starId: String, channelId: String, id: String, emoji: String?) {
        val path = "${channel(starId, channelId)}/messages/${seg(id)}/reaction"
        if (emoji == null) call(HttpMethod.Delete, path) else call(HttpMethod.Put, path, json { put("emoji", emoji) })
    }
    /** at — время последнего прочитанного сообщения; null — прочитано всё, что есть сейчас. */
    suspend fun readStarChannel(starId: String, channelId: String, at: String? = null) { call(HttpMethod.Post, "${channel(starId, channelId)}/read", json { if (at != null) put("at", at) }) }
    /** Свежие первыми, ответы в ветках тоже. channelId — искать только в этом Спутнике; before — время последнего из уже найденных. */
    suspend fun searchStar(starId: String, query: String, channelId: String? = null, before: String? = null, limit: Int) =
        get<List<StarMessage>>("/stars/${seg(starId)}/search") {
            parameter("q", query); parameter("limit", limit)
            if (channelId != null) parameter("channel_id", channelId)
            if (before != null) parameter("before", before)
        }
    suspend fun starFile(starId: String, fileId: String): ByteArray = call(HttpMethod.Get, "/stars/${seg(starId)}/files/${seg(fileId)}", timeoutMs = TRANSFER_MS).readRawBytes()

    // --- «Путеводная» ---

    private fun guide(starId: String, tail: String = "") = "/stars/${seg(starId)}/guide$tail"
    suspend fun guide(starId: String) = get<GuideState>(guide(starId, ""))
    suspend fun guideEnter(starId: String, channelId: String) = post<GuideState>(guide(starId, "/enter")) { put("channel_id", channelId) }
    suspend fun guideEnd(starId: String, channelId: String) = post<GuideState>(guide(starId, "/end")) { put("channel_id", channelId) }
    /** Второе — Комната, куда теперь идти учителю. */
    suspend fun guideDecide(starId: String, entryId: String, decision: QueueDecision): Pair<GuideState, String?> {
        val out = call(HttpMethod.Post, guide(starId, "/queue/${seg(entryId)}/decide"), json {
            put("choice", decision.choice)
            decision.personId?.let { put("person_id", it) }; decision.channelId?.let { put("channel_id", it) }
        }).bodyAsText()
        return QuazarJson.decodeFromString<GuideState>(out) to QuazarJson.decodeFromString<Decided>(out).channelId
    }
    suspend fun guideAddRoom(starId: String, names: List<String>) = post<GuideRoom>(guide(starId, "/rooms")) { put("names", JsonArray(names.map(::JsonPrimitive))) }
    suspend fun guideAddPerson(starId: String, channelId: String, name: String, history: Boolean) =
        post<GuideState>(guide(starId, "/rooms/${seg(channelId)}/people")) { put("name", name); put("history", history) }
    suspend fun guideRename(starId: String, personId: String, name: String): GuideState = decode(call(HttpMethod.Patch, guide(starId, "/people/${seg(personId)}"), json { put("name", name) }))
    suspend fun guideRemove(starId: String, channelId: String, personId: String): GuideState = decode(call(HttpMethod.Delete, guide(starId, "/rooms/${seg(channelId)}/people/${seg(personId)}")))
    suspend fun guideUnlink(starId: String, deviceId: String): GuideState = decode(call(HttpMethod.Delete, guide(starId, "/devices/${seg(deviceId)}")))
    suspend fun guideReplaceLink(starId: String) = post<GuideState>(guide(starId, "/link")) {}

    // --- «Путеводная» глазами ученика: он не участник, его знают по ключу устройства ---

    private fun visit(code: String, tail: String = "") = "/person/${seg(code)}$tail"
    private fun JsonObjectBuilder.key(me: VisitProfile) { put("identity", me.identity); put("secret", me.secret) }
    suspend fun visitInfo(code: String) = get<VisitInfo>(visit(code))
    suspend fun visitOpen(code: String, name: String, other: Boolean) = post<VisitProfile>(visit(code, "/device")) { put("name", name); put("other", other) }
    suspend fun visitState(code: String, me: VisitProfile) = post<VisitState>(visit(code, "/state")) { key(me) }
    suspend fun visitKnock(code: String, me: VisitProfile, channelId: String?) = post<VisitState>(visit(code, "/knock")) { key(me); if (channelId != null) put("channel_id", channelId) }
    suspend fun visitLeave(code: String, me: VisitProfile) { call(HttpMethod.Post, visit(code, "/leave"), json { key(me) }) }
    suspend fun visitJoin(code: String, me: VisitProfile) = post<RoomTicket>(visit(code, "/join")) { key(me) }
    suspend fun visitCamera(code: String, me: VisitProfile, on: Boolean) { call(HttpMethod.Post, visit(code, "/camera"), json { key(me); put("on", on) }) }
    suspend fun visitQuiet(code: String, me: VisitProfile, micOff: Boolean, soundOff: Boolean) {
        call(HttpMethod.Put, visit(code, "/quiet"), json { key(me); put("mic_off", micOff); put("sound_off", soundOff) })
    }
    suspend fun visitHand(code: String, me: VisitProfile, up: Boolean) { call(HttpMethod.Put, visit(code, "/hand"), json { key(me); put("up", up) }) }
    internal suspend fun visitChat(code: String, me: VisitProfile, channelId: String, before: String?) =
        post<VisitPage>(visit(code, "/chat")) { key(me); put("channel_id", channelId); if (before != null) put("before", before) }
    internal suspend fun visitSend(code: String, me: VisitProfile, channelId: String, text: String, file: VisitUpload?) = post<VisitMessage>(visit(code, "/chat/messages")) {
        key(me); put("channel_id", channelId); put("text", text)
        if (file != null) { put("file_id", file.file.id); put("file_key", file.key) }
    }
    internal suspend fun visitUpload(code: String, me: VisitProfile, channelId: String, name: String, mime: String, bytes: ByteArray): VisitUpload =
        decode(call(HttpMethod.Post, visit(code, "/chat/files"), bytes, timeoutMs = TRANSFER_MS) {
            parameter("channel_id", channelId); parameter("name", name); header("X-Guest-Identity", me.identity); header("X-Guest-Secret", me.secret)
            if (mime.isNotEmpty()) headers[HttpHeaders.ContentType] = mime
        })
    /** Файл — по ссылке на несколько минут. */
    suspend fun visitFile(code: String, me: VisitProfile, channelId: String, fileId: String): ByteArray {
        val link = post<FileLink>(visit(code, "/chat/files/${seg(fileId)}/link")) { key(me); put("channel_id", channelId) }
        return call(HttpMethod.Get, link.url, timeoutMs = TRANSFER_MS).readRawBytes()
    }
    @Serializable private data class FileLink(val url: String)
    internal suspend fun visitBoard(code: String, me: VisitProfile, channelId: String) = post<BoardPage>(visit(code, "/board")) { key(me); put("channel_id", channelId) }
    internal suspend fun visitDraw(code: String, me: VisitProfile, channelId: String, item: BoardItem): BoardItem = decode(call(HttpMethod.Put, visit(code, "/board/${seg(item.id)}"), json {
        key(me); put("channel_id", channelId); put("item", QuazarJson.encodeToJsonElement(item))
    }))
    internal suspend fun visitErase(code: String, me: VisitProfile, channelId: String, item: BoardItem) {
        call(HttpMethod.Post, visit(code, "/board/${seg(item.id)}/delete"), json { key(me); put("channel_id", channelId); put("revision", item.revision) })
    }

    // --- Звездочёт ---

    private fun stargazer(starId: String, tail: String = "") = "/stars/${seg(starId)}/stargazer$tail"
    suspend fun stargazerHistory(starId: String) = get<List<StargazerExchange>>(stargazer(starId, "/history"))
    suspend fun clearStargazer(starId: String) { call(HttpMethod.Delete, stargazer(starId, "/history")) }
    /** tz — пояс телефона: «вчера» считается в нём. Ответ пишет языковая модель, это бывает долго. */
    suspend fun askStargazer(starId: String, question: String, tz: String) { slowly(stargazer(starId), json { put("question", question); put("tz", tz) }) }
    suspend fun rewriteStargazer(starId: String, id: String, how: Rewrite, tz: String) { slowly(stargazer(starId, "/${seg(id)}/regenerate"), json { put("mode", how.mode); put("tz", tz) }) }
    private suspend fun slowly(path: String, body: JsonObject) = call(HttpMethod.Post, path, body) { timeout { requestTimeoutMillis = ANSWER_MS; socketTimeoutMillis = ANSWER_MS } }

    // --- задачи Звезды ---

    suspend fun tasks(starId: String, mine: Boolean, after: StarTask?) = get<StarTasks>("/stars/${seg(starId)}/tasks") {
        parameter("mine", mine)
        if (after != null) { parameter("before", after.createdAt); parameter("before_id", after.id) }
    }
    suspend fun task(starId: String, id: String) = get<StarTask>(task(starId, id, ""))
    /** requestId — метка запроса: повтор с той же меткой второй задачи не создаст. */
    suspend fun createTask(starId: String, requestId: String, draft: TaskDraft) = post<StarTask>("/stars/${seg(starId)}/tasks") {
        put("request_id", requestId); put("title", draft.title); put("assignee_id", draft.assigneeId); put("due_on", draft.dueOn)
        put("estimate_hours", draft.estimateHours); put("channel_id", draft.channelId)
    }
    /** Только то, что изменили: остальное тем временем мог поменять кто-то другой. */
    suspend fun editTask(before: StarTask, draft: TaskDraft): StarTask = decode(call(HttpMethod.Patch, task(before.starId, before.id, ""), json {
        if (draft.title != before.title) put("title", draft.title)
        if (draft.assigneeId != before.assigneeId) put("assignee_id", draft.assigneeId)
        if (draft.dueOn != before.dueOn) put("due_on", draft.dueOn)
        if (draft.estimateHours != before.estimateHours) put("estimate_hours", draft.estimateHours)
    }))
    suspend fun setTaskStatus(starId: String, id: String, status: String): StarTask = decode(call(HttpMethod.Patch, task(starId, id, ""), json { put("status", status) }))
    /** hours — null, чтобы убрать оценку. */
    suspend fun setTaskEstimate(starId: String, id: String, hours: Int?): StarTask = decode(call(HttpMethod.Patch, task(starId, id, ""), json { put("estimate_hours", hours) }))
    suspend fun taskTime(starId: String, id: String) = get<List<TaskTime>>(task(starId, id, "/time"))
    /** requestId — метка запроса: повтор с той же меткой второй раз не спишет. */
    suspend fun logTaskTime(starId: String, id: String, requestId: String, minutes: Int, comment: String) =
        post<TaskTime>(task(starId, id, "/time")) { put("request_id", requestId); put("minutes", minutes); put("comment", comment) }
    suspend fun deleteTaskTime(starId: String, id: String, entryId: String) { call(HttpMethod.Delete, task(starId, id, "/time/${seg(entryId)}")) }
    private fun task(starId: String, id: String, rest: String) = "/stars/${seg(starId)}/tasks/${seg(id)}$rest"

    // --- Комнаты ---

    suspend fun joinRoom(starId: String, channelId: String) = post<RoomTicket>("${planet(starId, channelId)}/join") {}
    /** Место для камеры: их в Комнате не больше девяти. */
    suspend fun startCamera(starId: String, channelId: String) { call(HttpMethod.Post, "${planet(starId, channelId)}/camera") }
    suspend fun stopCamera(starId: String, channelId: String) { call(HttpMethod.Delete, "${planet(starId, channelId)}/camera") }
    suspend fun callIn(starId: String, channelId: String, userId: String) { call(HttpMethod.Post, "${planet(starId, channelId)}/invite", json { put("user_id", userId) }) }
    suspend fun makeHost(starId: String, channelId: String, userId: String) { call(HttpMethod.Post, "${planet(starId, channelId)}/host", json { put("user_id", userId) }) }
    /** Наши микрофон и звук выключены или включены: это видят в списках участников. */
    suspend fun shareQuiet(starId: String, channelId: String, micOff: Boolean, soundOff: Boolean) { call(HttpMethod.Put, "${planet(starId, channelId)}/voice/quiet", json { put("mic_off", micOff); put("sound_off", soundOff) }) }
    suspend fun raiseHand(starId: String, channelId: String, up: Boolean) { call(HttpMethod.Put, "${planet(starId, channelId)}/voice/hand", json { put("up", up) }) }
    suspend fun silence(starId: String, channelId: String, userId: String, on: Boolean) { call(HttpMethod.Post, "${planet(starId, channelId)}/voice/${seg(userId)}/mute", json { put("muted", on) }) }
    suspend fun blockCamera(starId: String, channelId: String, userId: String, on: Boolean) { call(HttpMethod.Post, "${planet(starId, channelId)}/voice/${seg(userId)}/camera", json { put("blocked", on) }) }
    suspend fun stopScreenOf(starId: String, channelId: String, userId: String) { call(HttpMethod.Post, "${planet(starId, channelId)}/voice/${seg(userId)}/screen/stop") }
    suspend fun removeFromRoom(starId: String, channelId: String, userId: String) { call(HttpMethod.Post, "${planet(starId, channelId)}/voice/${seg(userId)}/remove") }
    internal suspend fun knock(starId: String, channelId: String) = post<Knock>("${planet(starId, channelId)}/knock") {}
    suspend fun knocks(starId: String) = get<List<JsonObject>>("/stars/${seg(starId)}/knocks")
    suspend fun cancelKnock(starId: String, id: String) { call(HttpMethod.Delete, "/stars/${seg(starId)}/knocks/${seg(id)}") }
    suspend fun answerKnock(starId: String, id: String, action: String) { call(HttpMethod.Post, "/stars/${seg(starId)}/knocks/${seg(id)}/answer", json { put("action", action) }) }
    suspend fun blocks() = get<List<Block>>("/users/me/blocks/details")
    // --- совместный просмотр ---

    private fun watch(starId: String, channelId: String, tail: String = "") = "${planet(starId, channelId)}/activities$tail"
    suspend fun watching(starId: String, channelId: String) = get<Watching>(watch(starId, channelId))
    /** version — какое состояние мы видели: устаревшую команду сервер отклонит с кодом 409. */
    suspend fun watch(starId: String, channelId: String, action: String, version: Int, itemId: String?, position: Double?, duration: Double?, shared: Boolean?) =
        post<Watching>(watch(starId, channelId, "/video")) {
            put("action", action); put("version", version)
            itemId?.let { put("file_id", it) }; position?.let { put("position", it) }; duration?.let { put("duration", it) }; shared?.let { put("shared_controls", it) }
        }
    suspend fun addWatchLink(starId: String, channelId: String, url: String) = post<Watching>(watch(starId, channelId, "/links")) { put("url", url) }
    suspend fun describeWatchLink(starId: String, channelId: String, id: String, title: String?, duration: Double?): Watching =
        decode(call(HttpMethod.Put, watch(starId, channelId, "/links/${seg(id)}/meta"), json { title?.let { put("title", it) }; duration?.let { put("duration", it) } }))
    suspend fun removeWatchLink(starId: String, channelId: String, id: String): Watching = decode(call(HttpMethod.Delete, watch(starId, channelId, "/links/${seg(id)}")))
    suspend fun removeWatchFile(starId: String, channelId: String, id: String): Watching = decode(call(HttpMethod.Delete, watch(starId, channelId, "/videos/${seg(id)}")))
    suspend fun watchFile(starId: String, channelId: String, id: String): ByteArray =
        call(HttpMethod.Get, watch(starId, channelId, "/videos/${seg(id)}"), timeoutMs = TRANSFER_MS).readRawBytes()

    private fun planet(starId: String, channelId: String) = "/stars/${seg(starId)}/planets/${seg(channelId)}"
    private fun channel(starId: String, channelId: String) = "/stars/${seg(starId)}/channels/${seg(channelId)}"

    // --- о чём уведомлять ---

    internal suspend fun noticeRules() = get<List<NoticeRule>>("/users/me/notify")
    internal suspend fun setNoticeRule(scope: NoticeScope, id: String, level: NoticeLevel?, mutedUntil: String?): NoticeRule =
        decode(call(HttpMethod.Put, "/users/me/notify/${scope.path}/${seg(id)}", json { put("level", QuazarJson.encodeToJsonElement(level)); put("muted_until", mutedUntil) }))

    // --- звонки ---

    suspend fun iceServers() = get<IceServers>("/calls/ice-servers").iceServers
    suspend fun callHistory() = get<List<CallRecord>>("/calls/history") { parameter("limit", 100) }
    /** Отклонить по ключу из уведомления: входа и живого соединения не нужно. */
    suspend fun declineCall(id: String, token: String) { call(HttpMethod.Post, "/calls/${seg(id)}/decline", json { put("token", token) }, anonymous = true) }

    // --- стикеры ---

    suspend fun stickerPacks() = get<List<StickerPack>>("/stickers/packs")
    /** Адрес приходит из каталога; за пределы стикеров по нему не ходим. */
    suspend fun stickerFile(url: String): ByteArray {
        if (!url.startsWith("/stickers/files/") || ".." in url) throw ApiException(404, "Стикер недоступен")
        return call(HttpMethod.Get, url).readRawBytes()
    }

    // --- уведомления на телефон ---

    /** version решает, в каком виде сервер пришлёт уведомление (backend/app/core/fcm.py). */
    suspend fun registerPush(address: String, version: String) {
        call(HttpMethod.Put, "/push/fcm", json { put("token", address); put("app_version", version) })
    }
    suspend fun unregisterPush(address: String) { call(HttpMethod.Post, "/push/fcm/unregister", json { put("token", address) }, anonymous = true) }
    suspend fun testPush(address: String) = post<PushTest>("/push/fcm/test") { put("token", address) }

    /** Долгий запрос своей линии (LiveLine): вернётся, когда соединение закроют. */
    internal suspend fun live(address: String, onRow: suspend (String) -> Unit) {
        val sentToken = token ?: return
        try {
            http.preparePost("$server/ws/push") {
                identify()
                header(HttpHeaders.Authorization, "Bearer $sentToken")
                contentType(ContentType.Application.Json)
                setBody(json { put("address", address) }.toString())
                timeout { requestTimeoutMillis = HttpTimeoutConfig.INFINITE_TIMEOUT_MS; socketTimeoutMillis = HttpTimeoutConfig.INFINITE_TIMEOUT_MS }
            }.execute { response ->
                if (response.status.value !in 200..299) refuse(response, sentToken)
                val rows = response.bodyAsChannel()
                while (true) onRow(rows.readUTF8Line() ?: break)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiException) {
            throw e
        } catch (e: Exception) {
            throw ApiException(0, "Нет связи с сервером Quazar", e)
        }
    }
    internal suspend fun liveReceived(address: String, ids: List<Long>) {
        call(HttpMethod.Post, "/push/live/received", json { put("address", address); put("ids", QuazarJson.encodeToJsonElement(ids)) }, anonymous = true)
    }

    /** Адреса iPhone или iPad: token — для уведомлений, calls — для звонков. sandbox — сборка из Xcode. */
    suspend fun registerApple(token: String, calls: String?, sandbox: Boolean, version: String) {
        call(HttpMethod.Put, "/push/apns", json { put("token", token); put("voip_token", calls); put("sandbox", sandbox); put("app_version", version) })
    }
    suspend fun unregisterApple(token: String) { call(HttpMethod.Post, "/push/apns/unregister", json { put("token", token) }, anonymous = true) }
    suspend fun testApple(token: String) = post<PushTest>("/push/apns/test") { put("token", token) }

    // --- запросы ---

    private suspend inline fun <reified T> get(path: String, noinline setup: HttpRequestBuilder.() -> Unit = {}): T =
        decode(call(HttpMethod.Get, path, setup = setup))

    private suspend inline fun <reified T> post(path: String, anonymous: Boolean = false, noinline body: JsonObjectBuilder.() -> Unit): T =
        decode(call(HttpMethod.Post, path, json(body), anonymous))

    private fun json(build: JsonObjectBuilder.() -> Unit) = buildJsonObject(build)

    private suspend inline fun <reified T> decode(response: HttpResponse): T =
        try { QuazarJson.decodeFromString(response.bodyAsText()) }
        catch (e: IllegalArgumentException) { throw ApiException(response.status.value, "Сервер ответил непонятно. Возможно, приложение пора обновить", e) }

    private suspend fun call(
        method: HttpMethod, path: String, body: Any? = null, anonymous: Boolean = false, timeoutMs: Long? = null, root: String = "/api",
        setup: HttpRequestBuilder.() -> Unit = {},
    ): HttpResponse {
        val sentToken = if (anonymous) null else token
        val response = try {
            http.request("$server$root$path") {
                this.method = method
                identify()
                sentToken?.let { header(HttpHeaders.Authorization, "Bearer $it") }
                when (body) {
                    null -> {}
                    is ByteArray -> { contentType(ContentType.Application.OctetStream); setBody(body) }
                    else -> { contentType(ContentType.Application.Json); setBody(body.toString()) }
                }
                timeoutMs?.let { ms -> timeout { requestTimeoutMillis = ms; socketTimeoutMillis = 60_000 } }
                setup()
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            throw ApiException(0, "Нет связи с сервером Quazar", e)
        }
        if (response.status.value in 200..299) return response
        refuse(response, sentToken)
    }

    private suspend fun refuse(response: HttpResponse, sentToken: String?): Nothing {
        val status = response.status.value
        val text = runCatching { response.bodyAsText() }.getOrDefault("")
        if (status == 401 && sentToken != null && sentToken == token) onRejected(errorText(status, text))
        throw ApiException(status, errorText(status, text))
    }

    private fun errorText(status: Int, body: String): String {
        val detail = runCatching { (QuazarJson.parseToJsonElement(body) as? JsonObject)?.get("detail") }.getOrNull()
        return when {
            status == 401 && detail.text() == null -> "Вход больше не действует. Войдите ещё раз"
            detail.text() != null -> detail.text()!!
            detail is JsonArray -> detail.firstNotNullOfOrNull { ((it as? JsonObject)?.get("msg")).text() }?.removePrefix("Value error, ") ?: "Проверьте введённые данные"
            // Занятые дни серии броней приходят списком, а рядом — объяснение.
            detail is JsonObject && detail["message"].text() != null -> detail["message"].text()!!
            status == 429 -> "Слишком много попыток. Подождите немного"
            status >= 500 -> "Сервер Quazar временно не отвечает"
            else -> "Не получилось выполнить запрос ($status)"
        }
    }

    private fun JsonElement?.text(): String? = (this as? JsonPrimitive)?.takeIf { it.isString && this !is JsonNull }?.contentOrNull

    private fun seg(value: String) = value.encodeURLPathPart()

    private companion object { const val TRANSFER_MS = 10 * 60_000L; const val ANSWER_MS = 3 * 60_000L }
}
