package ru.quazarmsg.next.ui

import android.content.ActivityNotFoundException
import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.net.toUri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.chat.Messenger
import java.time.Instant
import java.time.OffsetDateTime

sealed interface LoginStep {
    data object Phone : LoginStep
    /** Позвонить с номера входа на callPhone. */
    data class Call(val callPhone: String, val until: Instant) : LoginStep
    data object Telegram : LoginStep
    /** Код от Quazar_Admin_bot на другом своём устройстве. */
    data class Code(val resendAt: Instant) : LoginStep
    data object Password : LoginStep
}

data class LoginState(val step: LoginStep = LoginStep.Phone, val phone: String = "", val busy: Boolean = false, val error: String? = null) {
    val e164: String? get() = Phone.e164(phone)
}

interface LoginActions {
    fun phone(value: String)
    fun verify()
    fun codeLogin()
    fun password()
    fun submitCode(code: String)
    fun submitPassword(password: String)
    fun back()
}

class LoginModel(private val messenger: Messenger) : ViewModel(), LoginActions {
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

    override fun password() = run {
        if (api.passwordAllowed(_state.value.e164 ?: return@run)) show(LoginStep.Password)
        else _state.update { it.copy(busy = false, error = "Для этого номера вход по паролю недоступен") }
    }

    override fun submitCode(code: String) = run {
        val current = token ?: return@run
        if (_state.value.step is LoginStep.Telegram) {
            if (api.phoneLoginStatus(current, code).state == "verified") finish(api.completePhoneLogin(current))
            else _state.update { it.copy(busy = false, error = "Код не подошёл") }
        } else finish(api.completeCodeLogin(current, code))
    }

    override fun submitPassword(password: String) = run { finish(api.loginPassword(_state.value.e164 ?: return@run, password)) }

    override fun back() = back(null)
    private fun back(error: String?) { if (error == null) work?.cancel(); token = null; _state.update { LoginState(phone = it.phone, error = error) } }

    private suspend fun finish(session: String) {
        _state.update { it.copy(busy = true) }
        messenger.signIn(session)
        token = null
        _state.value = LoginState()
    }

    private fun show(step: LoginStep) = _state.update { it.copy(step = step, busy = false, error = null) }

    private fun run(block: suspend () -> Unit) {
        if (_state.value.busy) return
        work?.cancel()
        _state.update { it.copy(busy = true, error = null) }
        work = viewModelScope.launch {
            try { block() } catch (e: CancellationException) { throw e } catch (e: Exception) {
                // Звонок уже не проверить — возвращаемся к номеру.
                if (_state.value.step is LoginStep.Call) back(e.message ?: "Не удалось проверить звонок")
                else _state.update { it.copy(busy = false, error = e.message ?: "Не удалось войти") }
            }
        }
    }

    private fun instant(value: String): Instant = runCatching { OffsetDateTime.parse(value).toInstant() }.getOrElse { Instant.now().plusSeconds(60) }
}

@Composable
fun LoginRoute(model: LoginModel, notice: String?) {
    val state by model.state.collectAsStateWithLifecycle()
    BackHandler(state.step != LoginStep.Phone) { model.back() }
    LoginScreen(state, notice, model)
}

@Composable
fun LoginScreen(state: LoginState, notice: String?, act: LoginActions) = Column(
    Modifier.fillMaxSize().systemBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp, vertical = 32.dp),
    Arrangement.Center, Alignment.CenterHorizontally,
) {
    Column(Modifier.widthIn(max = 420.dp).fillMaxWidth(), Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally) {
        QuazarMark(76.dp)
        Text("Quazar", fontSize = 28.sp, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.height(8.dp))
        when (val step = state.step) {
            LoginStep.Phone -> PhoneStep(state, notice, act)
            is LoginStep.Call -> CallStep(state, step)
            LoginStep.Telegram -> CodeStep(state, act, 6, "Код из Telegram", "Мы отправили код в Telegram аккаунта с номером ${Phone.display(state.e164.orEmpty())}. Код действует 5 минут.")
            is LoginStep.Code -> {
                CodeStep(state, act, 5, "Код из сообщения", "Код пришёл от Quazar_Admin_bot. Откройте Quazar на телефоне или компьютере, где вы уже вошли.")
                val now by rememberNow()
                val wait = step.resendAt.epochSecond - now.epochSecond
                LinkButton(if (wait > 0) "Новый код через $wait с" else "Отправить код ещё раз", act::codeLogin, enabled = wait <= 0 && !state.busy)
            }
            LoginStep.Password -> PasswordStep(state, act)
        }
        if (state.step != LoginStep.Phone) LinkButton("Другой номер или способ", act::back)
    }
}

/** Текущее время раз в секунду — для обратного отсчёта. */
@Composable
private fun rememberNow() = produceState(Instant.now()) { while (true) { value = Instant.now(); delay(1_000) } }

@Composable
private fun PhoneStep(state: LoginState, notice: String?, act: LoginActions) {
    if (notice != null && state.error == null) Hint(notice, center = true)
    val ready = state.e164 != null && !state.busy
    Field(
        state.phone, act::phone, "Номер телефона", Modifier.semantics { contentType = ContentType.PhoneNumber }, error = state.error, placeholder = "+7 (999) 000-00-00",
        keyboard = KeyboardOptions(keyboardType = KeyboardType.Phone, imeAction = ImeAction.Done),
        actions = KeyboardActions { if (ready) act.verify() }, visual = PhoneMask, style = TextStyle(fontSize = 20.sp),
    )
    val foreign = state.e164?.let(Phone::isForeign) == true
    MainButton(if (foreign) "Войти с кодом из Telegram" else "Войти по звонку", act::verify, enabled = ready || state.busy, busy = state.busy)
    SecondButton("Получить код в Quazar", act::codeLogin, enabled = ready)
    LinkButton("Войти с паролем", act::password, enabled = ready)
}

@Composable
private fun CallStep(state: LoginState, step: LoginStep.Call) {
    val context = LocalContext.current
    Text("Позвоните с номера ${Phone.display(state.e164.orEmpty())} на проверочный номер", fontSize = 17.sp, lineHeight = 24.sp, textAlign = TextAlign.Center)
    SelectionContainer { Text(Phone.display(step.callPhone), fontSize = 24.sp, fontWeight = FontWeight.SemiBold, color = colors.accentText) }
    MainButton("Позвонить", {
        // Открываем набор номера: звонит сам человек, разрешение на звонки не нужно.
        try { context.startActivity(Intent(Intent.ACTION_DIAL, "tel:${step.callPhone}".toUri())) } catch (_: ActivityNotFoundException) {}
    }, busy = state.busy)
    Hint(
        "Говорить и вводить код не нужно: робот скажет, что номер подтверждён, и вы войдёте. " +
            if (Phone.isForeign(state.e164.orEmpty())) "Проверочный номер российский: оператор может взять плату за международный звонок." else "Звонок из России бесплатный.",
        center = true,
    )
    val now by rememberNow()
    Hint("Ждём звонка, осталось ${Dates.left(step.until, now)}", center = true, color = colors.dim)
}

@Composable
private fun CodeStep(state: LoginState, act: LoginActions, length: Int, label: String, text: String) {
    var code by remember { mutableStateOf("") }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    LaunchedEffect(state.error) { if (state.error != null) code = "" }
    Hint(text, center = true)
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

@Composable
private fun PasswordStep(state: LoginState, act: LoginActions) {
    var password by remember { mutableStateOf("") }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    Hint(Phone.display(state.e164.orEmpty()), center = true)
    Field(
        password, { password = it }, "Пароль", Modifier.focusRequester(focus).semantics { contentType = ContentType.Password }, error = state.error,
        keyboard = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
        actions = KeyboardActions { if (password.isNotEmpty()) act.submitPassword(password) }, visual = PasswordVisualTransformation(),
    )
    MainButton("Войти", { act.submitPassword(password) }, enabled = password.isNotEmpty(), busy = state.busy)
}
