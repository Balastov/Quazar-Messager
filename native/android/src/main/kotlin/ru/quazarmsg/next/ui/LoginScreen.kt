package ru.quazarmsg.next.ui

import android.content.ActivityNotFoundException
import android.content.Intent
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
import kotlin.time.toJavaInstant
import kotlinx.coroutines.delay
import ru.quazarmsg.core.api.OAuthProvider
import ru.quazarmsg.core.chat.Messenger
import ru.quazarmsg.core.crypto.JvmCrypto
import ru.quazarmsg.core.login.Login
import ru.quazarmsg.core.login.LoginActions
import ru.quazarmsg.core.login.LoginState
import ru.quazarmsg.core.login.LoginStep
import ru.quazarmsg.core.login.Phone
import ru.quazarmsg.core.login.Signup
import ru.quazarmsg.core.login.VerifierKeeper
import ru.quazarmsg.next.QuazarApp

/** Держит вход, пока жив экран; само поведение — в ядре, оно общее с iPhone. */
class LoginModel(messenger: Messenger, saved: SavedStateHandle) : ViewModel() {
    // Пока человек в браузере, система может выгрузить приложение: секрет переживёт это в её памяти.
    val login = Login(messenger, JvmCrypto, viewModelScope, object : VerifierKeeper {
        override var verifier: String?
            get() = saved["oauth-verifier"]
            set(value) { saved["oauth-verifier"] = value }
    })
}

@Composable
fun LoginRoute(app: QuazarApp, model: Login, notice: String?) {
    val state by model.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val colorScheme = if (colors.dark) CustomTabsIntent.COLOR_SCHEME_DARK else CustomTabsIntent.COLOR_SCHEME_LIGHT
    LaunchedEffect(model) {
        model.browser.collect { url ->
            try { app.openPage(context, url, colorScheme) } catch (_: ActivityNotFoundException) { Toast.makeText(context, "На телефоне нет браузера", Toast.LENGTH_LONG).show() }
        }
    }
    LaunchedEffect(model) { app.returns.collect { model.returned(it.toString()) } }
    val ask = rememberPasskeys(app)
    val now by rememberUpdatedState(ask)
    LaunchedEffect(model) { model.finger.collect { now?.invoke(model::signIn) } }
    BackHandler(state.step != LoginStep.Phone || state.signup != null) { model.back() }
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
        // Анкете нужно всё место.
        if (side >= 72.dp && state.step != LoginStep.Profile) GlowingMark(side)
    }
    Column(
        // reverseScrolling: на низком экране и с клавиатурой сначала видны поле и кнопки, а не заголовок. Анкету читают сверху.
        Modifier.verticalScroll(rememberScrollState(), reverseScrolling = state.step != LoginStep.Profile).widthIn(max = 460.dp).fillMaxWidth().padding(24.dp),
        Arrangement.spacedBy(12.dp),
    ) {
        if (state.step != LoginStep.Profile) Text(if (state.signup == null) "Quazar" else "Новый аккаунт", Modifier.fillMaxWidth(), fontSize = if (state.signup == null) 44.sp else 32.sp, lineHeight = 48.sp, fontWeight = FontWeight.Bold, letterSpacing = (-0.5).sp, textAlign = TextAlign.Center)
        when (val step = state.step) {
            LoginStep.Phone -> state.signup?.let { SignupPhone(state, it, act) } ?: PhoneStep(state, notice, act, passkeys)
            LoginStep.Profile -> state.signup?.let { ProfileStep(state, it, act) }
            is LoginStep.Call -> CallStep(state, step)
            LoginStep.Telegram -> CodeStep(state, act, 6, "Код из Telegram", "Мы отправили код в Telegram аккаунта с номером ${Phone.display(state.e164.orEmpty())}. Код действует 5 минут.")
            is LoginStep.Code -> {
                CodeStep(state, act, 5, "Код из сообщения", "Код пришёл от Quazar_Admin_bot. Откройте Quazar на телефоне или компьютере, где вы уже вошли.")
                val now by rememberNow()
                val wait = step.resendAt.epochSeconds - now.epochSecond
                LinkButton(if (wait > 0) "Новый код через $wait с" else "Отправить код ещё раз", act::codeLogin, Modifier.fillMaxWidth(), enabled = wait <= 0 && !state.busy)
            }
        }
        when {
            state.signup == null -> if (state.step != LoginStep.Phone) LinkButton("Другой номер или способ", act::back, Modifier.fillMaxWidth())
            state.step == LoginStep.Phone -> LinkButton("У меня уже есть аккаунт", act::back, Modifier.fillMaxWidth(), enabled = !state.busy)
            else -> LinkButton("Другой номер", act::back, Modifier.fillMaxWidth(), enabled = !state.busy || state.step != LoginStep.Profile)
        }
    }
}

/** Текущее время раз в секунду — для обратного отсчёта. */
@Composable
private fun rememberNow() = produceState(Instant.now()) { while (true) { value = Instant.now(); delay(1_000) } }

@Composable
fun Lead(text: String) = Text(text, Modifier.fillMaxWidth().padding(bottom = 4.dp), colors.outgoingMuted, lineHeight = 22.sp, textAlign = TextAlign.Center)

@Composable
private fun PhoneField(state: LoginState, act: LoginActions) = Field(
    state.phone, act::phone, "Номер телефона", Modifier.semantics { contentType = ContentType.PhoneNumber }, error = state.error, placeholder = "+7 (999) 000-00-00",
    keyboard = KeyboardOptions(keyboardType = KeyboardType.Phone, imeAction = ImeAction.Done),
    actions = KeyboardActions { if (state.e164 != null && !state.busy) act.verify() }, visual = PhoneMask, style = TextStyle(fontSize = 18.sp, fontWeight = FontWeight.Medium),
)

/** Номер другой страны подтверждают кодом из Telegram. */
private val LoginState.byTelegram get() = providers.telegramCodes && e164?.let(Phone::isForeign) == true

@Composable
private fun PhoneStep(state: LoginState, notice: String?, act: LoginActions, passkeys: Boolean) {
    Lead(notice?.takeIf { state.error == null } ?: "Войдите по номеру телефона")
    val ready = state.e164 != null && !state.busy
    PhoneField(state, act)
    MainButton(if (state.byTelegram) "Войти с кодом из Telegram" else "Войти по звонку", act::verify, enabled = ready || state.busy, busy = state.busy)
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
    LinkButton("Создать аккаунт", act::signup, Modifier.fillMaxWidth(), enabled = !state.busy)
}

/** Новый аккаунт, шаг 1: чей это номер. */
@Composable
private fun SignupPhone(state: LoginState, signup: Signup, act: LoginActions) {
    Lead("Шаг 1 из 2. Подтвердите номер телефона")
    if (signup.phoneTaken) Hint("Номер из вашего профиля ${signup.provider?.title} уже есть в Quazar. Если это ваш аккаунт, войдите по номеру и привяжите ${signup.provider?.title} в настройках на сайте.", Modifier.fillMaxWidth(), center = true)
    PhoneField(state, act)
    MainButton(if (state.byTelegram) "Получить код в Telegram" else "Подтвердить звонком", act::verify, enabled = state.e164 != null || state.busy, busy = state.busy)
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
        "Говорить и вводить код не нужно: робот скажет, что номер подтверждён, и ${if (state.signup != null) "останется заполнить профиль" else "вы войдёте"}. " +
            if (Phone.isForeign(state.e164.orEmpty())) "Проверочный номер российский: оператор может взять плату за международный звонок." else "Звонок из России бесплатный.",
        Modifier.fillMaxWidth(), center = true,
    )
    val now by rememberNow()
    Hint("Ждём звонка, осталось ${Dates.left(step.until.toJavaInstant(), now)}", Modifier.fillMaxWidth(), center = true)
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
    MainButton(if (state.signup != null) "Подтвердить" else "Войти", { act.submitCode(code) }, enabled = code.length == length || state.busy, busy = state.busy)
}
