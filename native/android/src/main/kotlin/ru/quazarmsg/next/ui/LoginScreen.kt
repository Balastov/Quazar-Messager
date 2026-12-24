package ru.quazarmsg.next.ui

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.net.toUri
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import java.time.Instant
import java.time.OffsetDateTime
import kotlinx.coroutines.CancellationException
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
import ru.quazarmsg.core.api.OAuthLogin
import ru.quazarmsg.core.api.OAuthProvider
import ru.quazarmsg.core.chat.Messenger
import ru.quazarmsg.core.chat.PasskeyCancelled
import ru.quazarmsg.core.chat.PasskeyDevice
import ru.quazarmsg.core.crypto.JvmCrypto
import ru.quazarmsg.next.QuazarApp

private const val VERIFIER = "oauth-verifier"

sealed interface LoginStep {
    data object Phone : LoginStep
    /** Позвонить с номера входа на callPhone. */
    data class Call(val callPhone: String, val until: Instant) : LoginStep
    data object Telegram : LoginStep
    /** Код от Quazar_Admin_bot на другом своём устройстве. */
    data class Code(val resendAt: Instant) : LoginStep
}

data class LoginState(
    val step: LoginStep = LoginStep.Phone, val phone: String = "", val busy: Boolean = false, val error: String? = null,
    val providers: LoginProviders = LoginProviders(),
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
    fun back()
}

class LoginModel(private val messenger: Messenger, private val saved: SavedStateHandle) : ViewModel(), LoginActions {
    private val api = messenger.login
    private val _state = MutableStateFlow(LoginState())
    val state: StateFlow<LoginState> = _state
    private var token: String? = null
    private var work: Job? = null

    override fun phone(value: String) = _state.update { it.copy(phone = Phone.clean(value), error = null) }

    /** Подтвердить номер звонком или, для других стран, кодом из Telegram. */
    override fun verify() = run {
        val check = api.startPhoneLogin(_state.value.e164 ?: return@run)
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
            val check = try { api.phoneLoginStatus(token!!) } catch (e: ApiException) {
                if (!e.isTemporary) throw e
                delay(4_000)
                continue
            }
            when (check.state) {
                "verified" -> { finish(api.completePhoneLogin(token!!)); return }
                "pending" -> {}
                else -> { back("Звонка не дождались. Начните ещё раз"); return }
            }
        }
    }

    override fun codeLogin() = run {
        val login = api.startCodeLogin(_state.value.e164 ?: return@run)
        token = login.token
        show(LoginStep.Code(instant(login.resendAt)))
    }

    private val _browser = Channel<String>(Channel.CONFLATED)
    /** Адрес, который надо открыть в браузере. */
    val browser = _browser.receiveAsFlow()

    init {
        viewModelScope.launch {
            // Без связи кнопок Яндекса и Битрикс24 нет, вход по номеру остаётся; пробуем, пока не ответит.
            while (true) {
                try { val on = api.loginProviders(); _state.update { it.copy(providers = on) }; break }
                catch (e: CancellationException) { throw e } catch (_: Exception) { delay(5_000) }
            }
        }
    }

    override fun oauth(provider: OAuthProvider) {
        if (_state.value.busy) return
        val login = OAuthLogin.new(provider, JvmCrypto)
        // Пока человек в браузере, система может выгрузить приложение: секрет переживёт это в её памяти.
        saved[VERIFIER] = login.verifier
        _state.update { it.copy(error = null) }
        _browser.trySend(login.startUrl(api.server, JvmCrypto))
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
    fun returned(link: Uri) {
        val provider = OAuthProvider.entries.firstOrNull { it.id == link.lastPathSegment } ?: return
        val answer = "?${link.encodedFragment.orEmpty()}".toUri()
        val code = answer.getQueryParameter("code")
        val verifier = saved.remove<String>(VERIFIER)
        if (code == null || verifier == null) { back(OAuthLogin.errorText(provider, answer.getQueryParameter("error"))); return }
        work?.cancel()
        _state.update { LoginState(phone = it.phone, providers = it.providers) }
        run {
            val result = api.oauthExchange(provider, code, verifier)
            val session = result.accessToken
            if (session != null) finish(session)
            else back("Аккаунт Quazar с этой учётной записью ещё не связан. Войдите по номеру и привяжите её в настройках на сайте. Если аккаунта нет, создайте его на quazar-msg.ru")
        }
    }

    override fun submitCode(code: String) = run {
        val current = token ?: return@run
        if (_state.value.step is LoginStep.Telegram) {
            if (api.phoneLoginStatus(current, code).state == "verified") finish(api.completePhoneLogin(current))
            else _state.update { it.copy(busy = false, error = "Код не подошёл") }
        } else finish(api.completeCodeLogin(current, code))
    }

    override fun back() = back(null)
    private fun back(error: String?) { if (error == null) work?.cancel(); token = null; _state.update { LoginState(phone = it.phone, error = error, providers = it.providers) } }

    private suspend fun finish(session: String) {
        _state.update { it.copy(busy = true) }
        messenger.signIn(session)
        token = null
        _state.update { LoginState(providers = it.providers) }
    }

    private fun show(step: LoginStep) = _state.update { it.copy(step = step, busy = false, error = null) }

    private fun run(block: suspend () -> Unit) {
        if (_state.value.busy) return
        work?.cancel()
        _state.update { it.copy(busy = true, error = null) }
        work = viewModelScope.launch {
            try { block() } catch (e: CancellationException) { throw e } catch (_: PasskeyCancelled) { _state.update { it.copy(busy = false) } } catch (e: Exception) {
                // Звонок уже не проверить — возвращаемся к номеру.
                if (_state.value.step is LoginStep.Call) back(e.message ?: "Не удалось проверить звонок")
                else _state.update { it.copy(busy = false, error = e.message ?: "Не удалось войти") }
            }
        }
    }

    private fun instant(value: String): Instant = runCatching { OffsetDateTime.parse(value).toInstant() }.getOrElse { Instant.now().plusSeconds(60) }
}

@Composable
fun LoginRoute(app: QuazarApp, model: LoginModel, notice: String?) {
    val state by model.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val colorScheme = if (colors.dark) CustomTabsIntent.COLOR_SCHEME_DARK else CustomTabsIntent.COLOR_SCHEME_LIGHT
    LaunchedEffect(model) {
        model.browser.collect { url ->
            try { app.openPage(context, url, colorScheme) } catch (_: ActivityNotFoundException) { Toast.makeText(context, "На телефоне нет браузера", Toast.LENGTH_LONG).show() }
        }
    }
    LaunchedEffect(model) { app.returns.collect(model::returned) }
    val ask = rememberPasskeys(app)
    val now by rememberUpdatedState(ask)
    LaunchedEffect(model) { model.finger.collect { now?.invoke(model::signIn) } }
    BackHandler(state.step != LoginStep.Phone) { model.back() }
    LoginScreen(state, notice, model, passkeys = ask != null)
}

/** Вход всегда ночной, под небо: тему человек выбирает уже внутри (см. MainActivity). */
@Composable
fun LoginScreen(state: LoginState, notice: String?, act: LoginActions, passkeys: Boolean = true) = Column(
    Modifier.fillMaxSize().sky(110).systemBarsPadding().imePadding(), horizontalAlignment = Alignment.CenterHorizontally,
) {
    // Знаку достаётся место, свободное от полей и клавиатуры; если его почти нет, знака не видно.
    BoxWithConstraints(Modifier.weight(1f).fillMaxWidth(), Alignment.Center) {
        val side = minOf(maxHeight * 0.8f, maxWidth * 0.68f, 300.dp)
        if (side >= 72.dp) GlowingMark(side)
    }
    Column(
        // reverseScrolling: на низком экране и с клавиатурой сначала видны поле и кнопки, а не заголовок.
        Modifier.verticalScroll(rememberScrollState(), reverseScrolling = true).widthIn(max = 460.dp).fillMaxWidth().padding(24.dp),
        Arrangement.spacedBy(12.dp),
    ) {
        Text("Quazar", Modifier.fillMaxWidth(), fontSize = 44.sp, lineHeight = 48.sp, fontWeight = FontWeight.Bold, letterSpacing = (-0.5).sp, textAlign = TextAlign.Center)
        when (val step = state.step) {
            LoginStep.Phone -> PhoneStep(state, notice, act, passkeys)
            is LoginStep.Call -> CallStep(state, step)
            LoginStep.Telegram -> CodeStep(state, act, 6, "Код из Telegram", "Мы отправили код в Telegram аккаунта с номером ${Phone.display(state.e164.orEmpty())}. Код действует 5 минут.")
            is LoginStep.Code -> {
                CodeStep(state, act, 5, "Код из сообщения", "Код пришёл от Quazar_Admin_bot. Откройте Quazar на телефоне или компьютере, где вы уже вошли.")
                val now by rememberNow()
                val wait = step.resendAt.epochSecond - now.epochSecond
                LinkButton(if (wait > 0) "Новый код через $wait с" else "Отправить код ещё раз", act::codeLogin, Modifier.fillMaxWidth(), enabled = wait <= 0 && !state.busy)
            }
        }
        if (state.step != LoginStep.Phone) LinkButton("Другой номер или способ", act::back, Modifier.fillMaxWidth())
    }
}

/** Текущее время раз в секунду — для обратного отсчёта. */
@Composable
private fun rememberNow() = produceState(Instant.now()) { while (true) { value = Instant.now(); delay(1_000) } }

@Composable
private fun PhoneStep(state: LoginState, notice: String?, act: LoginActions, passkeys: Boolean) {
    Text(notice?.takeIf { state.error == null } ?: "Войдите по номеру телефона", Modifier.fillMaxWidth().padding(bottom = 4.dp), colors.outgoingMuted, lineHeight = 22.sp, textAlign = TextAlign.Center)
    val ready = state.e164 != null && !state.busy
    Field(
        state.phone, act::phone, "Номер телефона", Modifier.semantics { contentType = ContentType.PhoneNumber }, error = state.error, placeholder = "+7 (999) 000-00-00",
        keyboard = KeyboardOptions(keyboardType = KeyboardType.Phone, imeAction = ImeAction.Done),
        actions = KeyboardActions { if (ready) act.verify() }, visual = PhoneMask, style = TextStyle(fontSize = 18.sp, fontWeight = FontWeight.Medium),
    )
    val foreign = state.e164?.let(Phone::isForeign) == true
    MainButton(if (foreign && state.providers.telegramCodes) "Войти с кодом из Telegram" else "Войти по звонку", act::verify, enabled = ready || state.busy, busy = state.busy)
    SecondButton("Получить код в Quazar", act::codeLogin, enabled = ready)
    if (passkeys) SecondButton("Войти по отпечатку или лицу", act::passkey, enabled = !state.busy) { Icon(Icons.Fingerprint, null, Modifier.size(22.dp), colors.accentText) }
    if (state.providers.yandex || state.providers.bitrix24) {
        Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
            HorizontalDivider(Modifier.weight(1f), color = colors.line)
            Hint("или")
            HorizontalDivider(Modifier.weight(1f), color = colors.line)
        }
        val bitrix: @Composable (Modifier) -> Unit = { SecondButton("Битрикс24", { act.oauth(OAuthProvider.Bitrix24) }, it, enabled = !state.busy) { Badge("Б24", Color(0xFF0B7FA8)) } }
        val yandex: @Composable (Modifier) -> Unit = { SecondButton("Яндекс ID", { act.oauth(OAuthProvider.Yandex) }, it, enabled = !state.busy) { Badge("Я", Color(0xFFE0301E)) } }
        val shown = listOfNotNull(bitrix.takeIf { state.providers.bitrix24 }, yandex.takeIf { state.providers.yandex })
        BoxWithConstraints {
            // На узком экране с крупным шрифтом рядом не помещаются.
            if (maxWidth / LocalDensity.current.fontScale < 300.dp) Column(verticalArrangement = Arrangement.spacedBy(12.dp)) { shown.forEach { it(Modifier) } }
            else Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) { shown.forEach { it(Modifier.weight(1f)) } }
        }
    }
}

@Composable
private fun Badge(text: String, color: Color) = Box(Modifier.background(color, CircleShape).defaultMinSize(26.dp, 26.dp).padding(horizontal = 6.dp), Alignment.Center) {
    Text(text, color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.Bold)
}

/** Проверочный номер и «Позвонить». */
@Composable
fun CallButton(phone: String, busy: Boolean = false) {
    val context = LocalContext.current
    SelectionContainer { Text(Phone.display(phone), Modifier.fillMaxWidth(), textAlign = TextAlign.Center, fontSize = 24.sp, fontWeight = FontWeight.SemiBold, color = colors.accentText) }
    MainButton("Позвонить", {
        // Открываем набор номера: звонит сам человек, разрешение на звонки не нужно.
        try { context.startActivity(Intent(Intent.ACTION_DIAL, "tel:$phone".toUri())) } catch (_: ActivityNotFoundException) {}
    }, busy = busy)
}

@Composable
private fun CallStep(state: LoginState, step: LoginStep.Call) {
    Text("Позвоните с номера ${Phone.display(state.e164.orEmpty())} на проверочный номер", Modifier.fillMaxWidth(), fontSize = 17.sp, lineHeight = 24.sp, textAlign = TextAlign.Center)
    CallButton(step.callPhone, state.busy)
    Hint(
        "Говорить и вводить код не нужно: робот скажет, что номер подтверждён, и вы войдёте. " +
            if (Phone.isForeign(state.e164.orEmpty())) "Проверочный номер российский: оператор может взять плату за международный звонок." else "Звонок из России бесплатный.",
        Modifier.fillMaxWidth(), center = true,
    )
    val now by rememberNow()
    Hint("Ждём звонка, осталось ${Dates.left(step.until, now)}", Modifier.fillMaxWidth(), center = true)
}

@Composable
private fun CodeStep(state: LoginState, act: LoginActions, length: Int, label: String, text: String) {
    var code by remember { mutableStateOf("") }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    LaunchedEffect(state.error) { if (state.error != null) code = "" }
    Hint(text, Modifier.fillMaxWidth(), center = true)
    Field(
        code, { value ->
            val digits = value.filter { it in '0'..'9' }.take(length)
            val complete = digits.length == length && code.length < length
            code = digits
            if (complete) act.submitCode(digits)
        },
        label, Modifier.focusRequester(focus).semantics { contentType = ContentType.SmsOtpCode }, enabled = !state.busy, error = state.error,
        keyboard = KeyboardOptions(keyboardType = KeyboardType.NumberPassword, imeAction = ImeAction.Done),
        style = TextStyle(fontSize = 26.sp, letterSpacing = 8.sp, textAlign = TextAlign.Center),
    )
    MainButton("Войти", { act.submitCode(code) }, enabled = code.length == length || state.busy, busy = state.busy)
}
