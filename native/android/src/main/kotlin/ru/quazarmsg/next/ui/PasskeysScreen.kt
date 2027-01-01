package ru.quazarmsg.next.ui

import android.app.Activity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.api.Passkey
import ru.quazarmsg.core.login.Phone
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.KeyStatus
import ru.quazarmsg.core.chat.PasskeyCancelled
import ru.quazarmsg.core.chat.PasskeyDevice
import ru.quazarmsg.core.chat.PasskeyException
import ru.quazarmsg.next.QuazarApp
import ru.quazarmsg.next.deviceName

/** Вошли давно — сервер просит подтвердить, что это владелец. */
sealed interface PasskeyProof {
    data class Call(val from: String, val to: String) : PasskeyProof
    data object Done : PasskeyProof
}

/** passkeys — null, пока не загрузились. */
data class PasskeysState(
    val passkeys: List<Passkey>? = null, val busy: Boolean = false, val proof: PasskeyProof? = null, val done: String? = null, val error: String? = null,
)

private const val SIGN_IN_AGAIN = "Вы вошли давно. Выйдите и войдите снова: сразу после входа ключ добавляется без подтверждения"

class PasskeysModel(private val account: Account) : ViewModel() {
    private val _state = MutableStateFlow(PasskeysState())
    val state: StateFlow<PasskeysState> = _state
    private var token: String? = null
    private var call: Job? = null

    init { load() }

    fun load() = act { val list = account.passkeys(); _state.update { it.copy(passkeys = list) } }

    fun add(device: PasskeyDevice) = act {
        val added = try { account.addPasskey(device, deviceName(), token) } catch (e: ApiException) {
            token = null
            // Номер не подтверждён звонком: сервер ждёт пароль, а его в приложении нет.
            if (e.status == 400 && e.message == "Неверное подтверждение аккаунта") throw PasskeyException(SIGN_IN_AGAIN)
            if (e.status != 403) throw e
            return@act prove()
        }
        token = null
        _state.update {
            it.copy(passkeys = it.passkeys.orEmpty() + added, proof = null, done = if (added.keyBackup != null) "Готово. На новом телефоне войдёте одним касанием, и переписка откроется сама."
                else "Готово. Входить можно по отпечатку или лицу. Переписку этот ключ не хранит.")
        }
    }

    private suspend fun prove() {
        // 403 — в аккаунте нет подтверждённого номера (вход только через Яндекс или Битрикс24): звонить не с чего.
        val start = try { account.startProof() } catch (e: ApiException) { throw if (e.status == 403) PasskeyException(SIGN_IN_AGAIN) else e }
        val to = start.callPhone
        val proof = start.token
        if (to == null || proof == null) throw PasskeyException(SIGN_IN_AGAIN)
        _state.update { it.copy(proof = PasskeyProof.Call(start.phone, to)) }
        call?.cancel()
        call = viewModelScope.launch {
            try {
                while (true) {
                    delay(3_000)
                    val check = try { account.proofStatus(proof) } catch (e: ApiException) { if (e.isTemporary) continue else throw e }
                    when (check.state) {
                        "verified" -> { token = proof; _state.update { it.copy(proof = PasskeyProof.Done) }; return@launch }
                        "pending" -> {}
                        else -> { _state.update { it.copy(proof = null, error = "Звонка не дождались. Попробуйте ещё раз") }; return@launch }
                    }
                }
            } catch (e: CancellationException) { throw e } catch (e: Exception) { _state.update { it.copy(proof = null, error = e.message ?: "Не удалось проверить звонок") } }
        }
    }

    fun saveChats(device: PasskeyDevice, passkey: Passkey) = act {
        val saved = account.saveChatKey(device, passkey)
        _state.update { s -> s.copy(passkeys = s.passkeys?.map { if (it.id == saved.id) saved else it }, done = "Переписка сохранена в ключ доступа") }
    }

    fun remove(passkey: Passkey) = act {
        account.removePasskey(passkey)
        _state.update { s -> s.copy(passkeys = s.passkeys?.filter { it.id != passkey.id }, done = "Входить этим ключом больше нельзя. Удалите его и из менеджера паролей телефона") }
    }

    private fun act(block: suspend () -> Unit) {
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, done = null, error = null) }
        viewModelScope.launch {
            try { block() } catch (e: CancellationException) { throw e } catch (_: PasskeyCancelled) {}
            catch (e: Exception) { _state.update { it.copy(error = e.message ?: "Не получилось. Попробуйте ещё раз") } }
            finally { _state.update { it.copy(busy = false) } }
        }
    }
}

@Composable
fun PasskeysRoute(app: QuazarApp, account: Account, model: PasskeysModel, onClose: () -> Unit) {
    val state by model.state.collectAsStateWithLifecycle()
    val keys by account.keys.collectAsStateWithLifecycle()
    val ask = rememberPasskeys(app)
    PasskeysScreen(state, keys == KeyStatus.Ready, ask?.let { { it(model::add) } }, { passkey -> ask?.invoke { model.saveChats(it, passkey) } }, model::remove, model::load, onClose)
}

/** Отдаёт окно отпечатка этого экрана; null — телефон ключей доступа не умеет. */
@Composable
fun rememberPasskeys(app: QuazarApp): (((PasskeyDevice) -> Unit) -> Unit)? {
    val activity: Activity = LocalContext.current.findActivity() ?: return null
    val open = app.passkeys ?: return null
    return { use -> use(open(activity)) }
}

/** onAdd — null, если на этом телефоне ключ не создать. */
@Composable
fun PasskeysScreen(
    state: PasskeysState, chatsOpen: Boolean, onAdd: (() -> Unit)?, onSaveChats: (Passkey) -> Unit, onRemove: (Passkey) -> Unit, onRetry: () -> Unit, onClose: () -> Unit,
) = Column(Modifier.fillMaxSize()) {
    var removing by remember { mutableStateOf<Passkey?>(null) }
    TopBar(onClose, { Title("Вход по отпечатку или лицу") })
    Column(Modifier.fillMaxSize().navigationBarsPadding().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 12.dp), Arrangement.spacedBy(14.dp)) {
        Hint("Ключ доступа заменяет звонки и коды. Он хранится в менеджере паролей телефона и переходит на ваш новый телефон. Если телефон умеет, в ключе лежит и ключ переписки: сервер прочитать его не может.")
        state.passkeys?.forEach { passkey ->
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(colors.surface).padding(start = 16.dp, top = 14.dp, end = 8.dp, bottom = 4.dp)) {
                Text(passkey.name, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                Hint(listOfNotNull(day(passkey.createdAt)?.let { "Добавлен $it" }, passkey.lastUsedAt?.let(::day)?.let { "вход $it" }, if (passkey.keyBackup != null) "хранит переписку" else null).joinToString(" · "))
                Row(Modifier.fillMaxWidth(), Arrangement.End, Alignment.CenterVertically) {
                    if (passkey.keyBackup == null && chatsOpen && onAdd != null) LinkButton("Сохранить переписку", { onSaveChats(passkey) }, enabled = !state.busy)
                    LinkButton("Удалить", { removing = passkey }, enabled = !state.busy)
                }
            }
        }
        if (state.passkeys?.isEmpty() == true) Hint("Ключей доступа пока нет.")
        (state.error ?: state.done)?.let { Hint(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = if (state.error != null) colors.danger else colors.accentText) }
        when (val proof = state.proof) {
            is PasskeyProof.Call -> {
                Text("Вы вошли давно, поэтому подтвердите, что это вы. Позвоните с номера ${Phone.display(proof.from)} на проверочный номер:", lineHeight = 22.sp)
                CallButton(proof.to)
                Hint("Говорить не нужно: робот ответит, и мы увидим звонок. Ждём…", Modifier.fillMaxWidth(), center = true)
            }
            else -> {
                if (proof == PasskeyProof.Done) Text("Подтверждено. Осталось добавить ключ.", Modifier.fillMaxWidth(), textAlign = TextAlign.Center)
                when {
                    state.passkeys == null -> if (!state.busy) SecondButton("Загрузить ещё раз", onRetry)
                    onAdd == null -> Hint("На этом телефоне ключ доступа не создать: нужен Android 9 или новее.")
                    else -> MainButton("Добавить ключ доступа", onAdd, busy = state.busy)
                }
            }
        }
    }
    removing?.let { passkey ->
        AlertDialog(
            onDismissRequest = { removing = null },
            title = { Text("Удалить ключ доступа?") },
            text = { Text("Войти с ним в Quazar больше не получится. Останутся вход по звонку и другие ваши способы.") },
            confirmButton = { TextButton({ removing = null; onRemove(passkey) }) { Text("Удалить", color = colors.danger) } },
            dismissButton = { TextButton({ removing = null }) { Text("Отмена", color = colors.accentText) } },
        )
    }
}

private val DAY = DateTimeFormatter.ofPattern("d MMMM", Locale.forLanguageTag("ru"))
private val DAY_YEAR = DateTimeFormatter.ofPattern("d MMMM yyyy", Locale.forLanguageTag("ru"))
private fun day(value: String): String? = runCatching {
    val date = OffsetDateTime.parse(value).atZoneSameInstant(ZoneId.systemDefault()).toLocalDate()
    date.format(if (date.year == LocalDate.now().year) DAY else DAY_YEAR)
}.getOrNull()
