package ru.quazarmsg.next.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ru.quazarmsg.core.api.OAuthProvider

/** Свободен ли никнейм. */
sealed interface NameCheck {
    data object Idle : NameCheck
    data object Checking : NameCheck
    data object Free : NameCheck
    /** Сервер не ответил. */
    data object Failed : NameCheck
    data class Bad(val why: String) : NameCheck
}

/** Анкета нового аккаунта. Шаги и правила — как на сайте (web/src/pages/AuthPage.tsx и YandexAuthPage.tsx). */
data class Signup(
    /** Без @. */
    val nickname: String = "", val check: NameCheck = NameCheck.Idle,
    val firstName: String = "", val lastName: String = "", val email: String = "",
    /** Можно ли найти по номеру; null — ещё не выбрано, готового ответа не подставляем. */
    val discoverable: Boolean? = null,
    /** Через кого пришёл новичок; null — по номеру. */
    val provider: OAuthProvider? = null,
    /** Номер, который уже подтвердил Яндекс. */
    val confirmedPhone: String? = null,
    val phoneTaken: Boolean = false,
)

val OAuthProvider.title get() = if (this == OAuthProvider.Yandex) "Яндекс ID" else "Битрикс24"

/** Новый аккаунт, шаг 2. */
@Composable
fun ProfileStep(state: LoginState, form: Signup, act: LoginActions) {
    Text("Новый аккаунт", Modifier.fillMaxWidth(), fontSize = 28.sp, lineHeight = 34.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
    Lead("Шаг 2 из 2. Настройте профиль")
    val byYandex = form.confirmedPhone != null && form.confirmedPhone == state.e164
    Hint("Номер ${Phone.display(state.e164.orEmpty())} подтверждён${if (byYandex) " в Яндекс ID" else ""}", Modifier.fillMaxWidth(), center = true, color = colors.online)

    val free = !state.busy
    Field(
        form.nickname, { value -> act.profile(form.copy(nickname = value.filterNot { it.isWhitespace() || it == '@' }.take(32))) }, "Никнейм, обязательно",
        Modifier.semantics { contentType = ContentType.NewUsername }, enabled = free, error = (form.check as? NameCheck.Bad)?.why, placeholder = "anna_ivanova",
        // Ascii: клавиатура сразу латинская и без подсказок слов.
        keyboard = KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Ascii, imeAction = ImeAction.Next),
    )
    val live = Modifier.semantics { liveRegion = LiveRegionMode.Polite }
    when (form.check) {
        NameCheck.Idle -> Hint("Латиницей. По никнейму вас смогут найти и упомянуть.")
        NameCheck.Checking -> Hint("Проверяем никнейм…", live)
        NameCheck.Free -> Hint("Никнейм свободен", live, color = colors.online)
        NameCheck.Failed -> { Hint("Не удалось проверить никнейм.", live, color = colors.danger); LinkButton("Повторить проверку", act::recheck) }
        is NameCheck.Bad -> {}
    }

    val words = KeyboardOptions(KeyboardCapitalization.Words, imeAction = ImeAction.Next)
    Field(form.firstName, { act.profile(form.copy(firstName = it.take(64))) }, "Имя", Modifier.semantics { contentType = ContentType.PersonFirstName }, enabled = free, keyboard = words)
    Field(form.lastName, { act.profile(form.copy(lastName = it.take(64))) }, "Фамилия", Modifier.semantics { contentType = ContentType.PersonLastName }, enabled = free, keyboard = words)
    if (form.provider == null) Field(
        form.email, { act.profile(form.copy(email = it.trim().take(254))) }, "Почта", Modifier.semantics { contentType = ContentType.EmailAddress }, enabled = free,
        keyboard = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Done),
    )
    Hint(if (form.provider == null) "Имя, фамилию и почту можно не указывать." else "Имя и фамилию можно не указывать.${if (form.email.isEmpty()) "" else " К аккаунту привяжется почта ${form.email} из ${form.provider.title}."}")

    Text("Разрешить искать меня в Quazar по моему номеру?", Modifier.padding(top = 4.dp), fontSize = 17.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold)
    Column(Modifier.selectableGroup(), Arrangement.spacedBy(10.dp)) {
        Answer("Да", "Вас можно найти по номеру, и другие пользователи увидят его в вашем профиле.", form.discoverable == true, free) { act.profile(form.copy(discoverable = true)) }
        Answer("Нет", "По номеру вас не найдут, и в вашем профиле он будет скрыт.", form.discoverable == false, free) { act.profile(form.copy(discoverable = false)) }
    }
    Hint("Потом выбор можно изменить в настройках на сайте.")

    // Чего ещё не хватает: иначе непонятно, почему кнопка не нажимается.
    val missing = listOfNotNull(
        when (form.check) { NameCheck.Idle -> "Введите никнейм."; is NameCheck.Bad -> "Исправьте никнейм."; else -> null },
        "Выберите, можно ли найти вас по номеру.".takeIf { form.discoverable == null },
    )
    if (state.error != null) Hint(state.error, live.fillMaxWidth(), center = true, color = colors.danger)
    else if (missing.isNotEmpty()) Hint(missing.joinToString(" "), Modifier.fillMaxWidth(), center = true)
    MainButton("Создать аккаунт", act::create, enabled = (form.check == NameCheck.Free && form.discoverable != null) || state.busy, busy = state.busy)
}

@Composable
private fun Answer(title: String, text: String, chosen: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val shape = RoundedCornerShape(20.dp)
    Column(
        Modifier.fillMaxWidth().clip(shape).background(if (chosen) colors.selected else colors.surface).border(1.dp, if (chosen) colors.accent else colors.line, shape)
            .selectable(chosen, enabled, role = Role.RadioButton, onClick = onClick).padding(16.dp), Arrangement.spacedBy(2.dp),
    ) {
        Text(title, color = if (chosen) colors.onSelected else colors.text, fontSize = 17.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold)
        Text(text, color = if (chosen) colors.onSelected else colors.muted, fontSize = 14.sp, lineHeight = 19.sp)
    }
}
