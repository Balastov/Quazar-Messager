package ru.quazarmsg.core.login

import io.ktor.http.parseQueryString
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.api.LoginProviders
import ru.quazarmsg.core.api.NewAccount
import ru.quazarmsg.core.api.OAuthLogin
import ru.quazarmsg.core.api.OAuthProfile
import ru.quazarmsg.core.api.OAuthProvider
import ru.quazarmsg.core.chat.Messenger
import ru.quazarmsg.core.chat.PasskeyCancelled
import ru.quazarmsg.core.chat.PasskeyDevice
import ru.quazarmsg.core.crypto.PlatformCrypto
import kotlin.time.Clock
import kotlin.time.Duration.Companion.seconds
import kotlin.time.Instant

sealed interface LoginStep {
    data object Phone : LoginStep
    /** Позвонить с номера входа на callPhone. */
    data class Call(val callPhone: String, val until: Instant) : LoginStep
    data object Telegram : LoginStep
    /** Код от Quazar_Admin_bot на другом своём устройстве. */
    data class Code(val resendAt: Instant) : LoginStep
    /** Новый аккаунт: номер подтверждён, осталась анкета. */
    data object Profile : LoginStep
}

data class LoginState(
    val step: LoginStep = LoginStep.Phone, val phone: String = "", val busy: Boolean = false, val error: String? = null,
    val providers: LoginProviders = LoginProviders(),
    /** Создаём аккаунт; null — входим в готовый. */
    val signup: Signup? = null,
) {
    val e164: String? get() = Phone.e164(phone)
}

interface LoginActions {
    fun phone(value: String)
    fun verify()
    fun codeLogin()
    fun oauth(provider: OAuthProvider)
    fun passkey()
    fun submitCode(code: String)
    fun signup()
    fun profile(value: Signup)
    fun recheck()
    fun create()
    fun back()
}

/** Где секрет входа через Яндекс или Битрикс24 ждёт, пока человек в браузере. */
interface VerifierKeeper { var verifier: String? }

/** Вход и новый аккаунт: шаги, проверки и тексты ошибок. Экраны у каждой системы свои, поведение общее. */
class Login(private val messenger: Messenger, private val crypto: PlatformCrypto, private val scope: CoroutineScope, private val keeper: VerifierKeeper) : LoginActions {
    private val api = messenger.login
    private val _state = MutableStateFlow(LoginState())
    val state: StateFlow<LoginState> = _state
    private var token: String? = null
    private var work: Job? = null
    /** Подтверждённый для нового аккаунта номер и чем это доказать. */
    private var proof: Pair<String, String>? = null
    /** Код и секрет Яндекса или Битрикс24, через которые пришёл новичок. */
    private var oauth: Pair<String, String>? = null
    private var checking: Job? = null

    override fun phone(value: String) = _state.update { it.copy(phone = Phone.clean(value), error = null) }

    /** Подтвердить номер звонком или, для других стран, кодом из Telegram. */
    override fun verify() = run {
        val phone = _state.value.e164 ?: return@run
        val signup = _state.value.signup
        // Вернулись к номеру и не меняли его: второй раз звонить незачем.
        if (signup != null && (proof?.first == phone || signup.confirmedPhone == phone)) return@run show(LoginStep.Profile)
        val check = if (signup != null) api.startPhoneCheck(phone) else api.startPhoneLogin(phone)
        token = check.token
        val call = check.callPhone
        if (check.method == "telegram" || call == null) show(LoginStep.Telegram)
        else {
            show(LoginStep.Call(call, instant(check.expiresAt)))
            waitForCall()
        }
    }

    private suspend fun waitForCall() {
        while (true) {
            delay(3_000)
            val check = try { phoneStatus() } catch (e: ApiException) {
                if (!e.isTemporary) throw e
                delay(4_000)
                continue
            }
            when (check.state) {
                "verified" -> { verified(); return }
                "pending" -> {}
                else -> { back("Звонка не дождались. Начните ещё раз"); return }
            }
        }
    }

    private suspend fun phoneStatus(code: String? = null) = token!!.let { if (_state.value.signup != null) api.phoneCheckStatus(it, code) else api.phoneLoginStatus(it, code) }

    private suspend fun verified() {
        val done = token!!
        if (_state.value.signup == null) return finish(api.completePhoneLogin(done))
        proof = _state.value.e164!! to done
        show(LoginStep.Profile)
    }

    override fun signup() {
        if (_state.value.busy) return
        work?.cancel()
        _state.update { it.copy(signup = Signup(), error = null) }
    }

    override fun profile(value: Signup) {
        val before = _state.value.signup ?: return
        // Ответ о никнейме мог прийти, пока экран ещё показывал прежний: value о нём не знает.
        if (value.nickname == before.nickname) return _state.update { it.copy(signup = value.copy(check = before.check)) }
        _state.update { it.copy(signup = value.copy(check = if (value.nickname.isEmpty()) NameCheck.Idle else NameCheck.Checking), error = null) }
        checkNickname(400)
    }

    override fun recheck() {
        _state.update { it.copy(signup = it.signup?.copy(check = NameCheck.Checking)) }
        checkNickname(0)
    }

    /** Правила никнейма знает сервер, он же говорит, занят ли. Спрашиваем, когда человек перестал печатать. */
    private fun checkNickname(after: Long) {
        checking?.cancel()
        val name = _state.value.signup?.nickname?.ifEmpty { null } ?: return
        checking = scope.launch {
            delay(after)
            val check = try { api.checkNickname(name).let { if (it.available) NameCheck.Free else NameCheck.Bad(it.reason ?: "Никнейм недоступен") } }
                catch (_: ApiException) { NameCheck.Failed }
            _state.update { if (it.signup?.nickname == name) it.copy(signup = it.signup.copy(check = check)) else it }
        }
    }

    override fun create() = run {
        val state = _state.value
        val form = state.signup ?: return@run
        val phone = state.e164 ?: return@run
        val person = NewAccount(phone, form.nickname, form.discoverable ?: return@run, form.firstName, form.lastName, form.email)
        val done = proof?.takeIf { it.first == phone }?.second
        val from = form.provider
        val session = try {
            if (from != null) oauth!!.let { (code, verifier) -> api.oauthRegister(from, code, verifier, person, done) }
            else api.register(person, done.orEmpty())
        } catch (e: ApiException) {
            when {
                // Подтверждение живёт пять минут. Анкета остаётся, номер подтверждают заново.
                e.status == 400 && e.message.orEmpty().startsWith("Подтвердите телефон") -> { proof = null; phoneAgain("Подтверждение номера устарело. Подтвердите его ещё раз") }
                e.status == 410 -> back(e.message, signup = null)
                else -> throw e
            }
            return@run
        }
        finish(session)
    }

    private fun phoneAgain(error: String?) = _state.update { it.copy(step = LoginStep.Phone, busy = false, error = error) }

    override fun codeLogin() = run {
        val login = api.startCodeLogin(_state.value.e164 ?: return@run)
        token = login.token
        show(LoginStep.Code(instant(login.resendAt)))
    }

    private val _browser = Channel<String>(Channel.CONFLATED)
    /** Адрес, который надо открыть в браузере. */
    val browser = _browser.receiveAsFlow()

    init {
        scope.launch {
            // Без связи кнопок Яндекса и Битрикс24 нет, вход по номеру остаётся; пробуем, пока не ответит.
            while (true) {
                try { val on = api.loginProviders(); _state.update { it.copy(providers = on) }; break }
                catch (e: CancellationException) { throw e } catch (_: Exception) { delay(5_000) }
            }
        }
    }

    override fun oauth(provider: OAuthProvider) {
        if (_state.value.busy) return
        val login = OAuthLogin.new(provider, crypto)
        keeper.verifier = login.verifier
        _state.update { it.copy(error = null) }
        _browser.trySend(login.startUrl(api.server, crypto))
    }

    private val _finger = Channel<Unit>(Channel.CONFLATED)
    /** Пора показать окно отпечатка: его открывает экран. */
    val finger = _finger.receiveAsFlow()
    override fun passkey() { if (!_state.value.busy) _finger.trySend(Unit) }
    fun signIn(device: PasskeyDevice) = run {
        messenger.signIn(device)
        _state.update { LoginState(providers = it.providers) }
    }

    /** Браузер вернул человека: quazar://auth/<провайдер>#code=… или #error=…. */
    fun returned(link: String) {
        val provider = OAuthProvider.entries.firstOrNull { it.id == link.substringBefore('#').substringBefore('?').trimEnd('/').substringAfterLast('/') } ?: return
        val answer = parseQueryString(link.substringAfter('#', ""))
        val code = answer["code"]
        val verifier = keeper.verifier.also { keeper.verifier = null }
        if (code == null || verifier == null) { back(OAuthLogin.errorText(provider, answer["error"])); return }
        work?.cancel()
        _state.update { LoginState(phone = it.phone, providers = it.providers) }
        run {
            val result = api.oauthExchange(provider, code, verifier)
            val session = result.accessToken
            if (session != null) finish(session) else newcomer(provider, result.profile ?: OAuthProfile(), code to verifier)
        }
    }

    /** Аккаунта с этой учётной записью ещё нет: создаём, подставив то, что о человеке уже известно. */
    private fun newcomer(provider: OAuthProvider, known: OAuthProfile, answer: Pair<String, String>) {
        oauth = answer
        proof = null
        val confirmed = known.phone?.takeIf { known.phoneConfirmed }
        _state.update {
            LoginState(
                if (confirmed != null) LoginStep.Profile else LoginStep.Phone, known.phone?.let(Phone::clean) ?: it.phone, providers = it.providers,
                signup = Signup(known.username.orEmpty(), firstName = known.firstName.orEmpty(), lastName = known.lastName.orEmpty(), email = known.email.orEmpty(),
                    provider = provider, confirmedPhone = confirmed, phoneTaken = known.phoneTaken),
            )
        }
        if (known.username != null) recheck()
    }

    override fun submitCode(code: String) = run {
        val current = token ?: return@run
        if (_state.value.step is LoginStep.Telegram) {
            when (phoneStatus(code).state) {
                "verified" -> verified()
                "pending" -> _state.update { it.copy(busy = false, error = "Код не подошёл") }
                else -> back("Код больше не действует. Начните ещё раз")
            }
        } else finish(api.completeCodeLogin(current, code))
    }

    override fun back() {
        // Аккаунт уже создаётся: бросить запрос на полпути нельзя, номер окажется занят.
        if (_state.value.step == LoginStep.Profile && _state.value.busy) return
        // С первого шага нового аккаунта — ко входу, с остальных — к номеру.
        if (_state.value.step == LoginStep.Phone) back(null, signup = null) else back(null)
    }

    private fun back(error: String?, signup: Signup? = _state.value.signup) {
        if (error == null) work?.cancel()
        token = null
        if (signup == null) { checking?.cancel(); proof = null; oauth = null }
        _state.update { LoginState(phone = it.phone, error = error, providers = it.providers, signup = signup) }
    }

    private suspend fun finish(session: String) {
        _state.update { it.copy(busy = true) }
        messenger.signIn(session)
        token = null
        proof = null
        oauth = null
        _state.update { LoginState(providers = it.providers) }
    }

    private fun show(step: LoginStep) = _state.update { it.copy(step = step, busy = false, error = null) }

    private fun run(block: suspend () -> Unit) {
        if (_state.value.busy) return
        work?.cancel()
        _state.update { it.copy(busy = true, error = null) }
        work = scope.launch {
            try { block() } catch (e: CancellationException) { throw e } catch (_: PasskeyCancelled) { _state.update { it.copy(busy = false) } } catch (e: Exception) {
                // Звонок уже не проверить — возвращаемся к номеру.
                if (_state.value.step is LoginStep.Call) back(e.message ?: "Не удалось проверить звонок")
                else _state.update { it.copy(busy = false, error = e.message ?: "Не удалось войти") }
            }
        }
    }

    private fun instant(value: String): Instant = Instant.parseOrNull(value) ?: (Clock.System.now() + 60.seconds)
}
