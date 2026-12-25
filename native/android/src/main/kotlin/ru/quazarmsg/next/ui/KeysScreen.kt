package ru.quazarmsg.next.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import ru.quazarmsg.core.api.Passkey
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.KeyRequestState
import ru.quazarmsg.core.chat.KeyStatus
import ru.quazarmsg.core.chat.PasskeyCancelled
import ru.quazarmsg.core.chat.PasskeyDevice
import ru.quazarmsg.next.QuazarApp
import ru.quazarmsg.next.deviceName

/** request — идёт запрос на другое устройство; null — человек ещё выбирает способ. */
data class KeysState(val request: KeyRequestState? = null, val busy: Boolean = false, val error: String? = null)

/** Живёт дольше поворота экрана: запрос на другое устройство не обрывается. */
class KeysModel(private val account: Account) : ViewModel() {
    private val _state = MutableStateFlow(KeysState())
    val state: StateFlow<KeysState> = _state
    private var request: Job? = null

    fun ask() {
        request?.cancel()
        request = viewModelScope.launch {
            account.requestKeys(deviceName()).collect { step ->
                _state.value = if (step is KeyRequestState.Failed) KeysState(error = step.message) else KeysState(request = step)
            }
        }
    }

    /** Ключи доступа, которые хранят переписку. */
    private val _passkeys = MutableStateFlow<List<Passkey>>(emptyList())
    val passkeys: StateFlow<List<Passkey>> = _passkeys

    init {
        // Не узнали — остаются другие способы.
        viewModelScope.launch { try { _passkeys.value = account.passkeys().filter { it.keyBackup != null } } catch (e: CancellationException) { throw e } catch (_: Exception) {} }
    }

    fun open(device: PasskeyDevice) {
        if (_state.value.busy) return
        _state.value = KeysState(busy = true)
        viewModelScope.launch {
            _state.value = try { account.openWithPasskey(device, _passkeys.value); KeysState() }
                catch (e: CancellationException) { throw e } catch (_: PasskeyCancelled) { KeysState() }
                catch (e: Exception) { KeysState(error = e.message ?: "Не удалось открыть переписку") }
        }
    }

    fun cancel() { request?.cancel(); _state.value = KeysState() }

    fun restore(password: String) {
        if (_state.value.busy) return
        _state.value = KeysState(busy = true)
        viewModelScope.launch {
            try { withContext(Dispatchers.Default) { account.restoreFromBackup(password) }; _state.value = KeysState() }
            catch (e: CancellationException) { throw e }
            catch (e: Exception) { _state.value = KeysState(error = e.message ?: "Не удалось открыть копию") }
        }
    }

    fun retry() { viewModelScope.launch { _state.update { it.copy(busy = true) }; account.syncKeys(); _state.value = KeysState() } }
}

@Composable
fun KeysRoute(app: QuazarApp, account: Account, model: KeysModel, onClose: () -> Unit) {
    val keys by account.keys.collectAsStateWithLifecycle()
    val state by model.state.collectAsStateWithLifecycle()
    val passkeys by model.passkeys.collectAsStateWithLifecycle()
    val finger = rememberPasskeys(app)
    KeysScreen(keys, state, model::ask, model::cancel, model::restore, model::retry, onClose, if (finger != null && passkeys.isNotEmpty()) ({ finger(model::open) }) else null)
}

@Composable
fun KeysScreen(
    keys: KeyStatus, state: KeysState, onAsk: () -> Unit, onCancel: () -> Unit, onRestore: (String) -> Unit, onRetry: () -> Unit, onClose: () -> Unit,
    onPasskey: (() -> Unit)? = null,
) = Column(Modifier.fillMaxSize()) {
    TopBar(onClose, { Title("Личная переписка") })
    Column(
        Modifier.fillMaxSize().imePadding().navigationBarsPadding().verticalScroll(rememberScrollState()).padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(Modifier.widthIn(max = 420.dp).fillMaxWidth(), Arrangement.spacedBy(14.dp), Alignment.CenterHorizontally) {
            when {
                keys == KeyStatus.Ready -> {
                    Headline("Переписка открыта")
                    Hint("Личные сообщения на этом телефоне читаются.", center = true)
                    MainButton("К чатам", onClose)
                }
                keys is KeyStatus.Failed -> {
                    Headline("Не получилось проверить ключи")
                    Hint(keys.message, center = true)
                    MainButton("Проверить ещё раз", onRetry, busy = state.busy)
                }
                state.request is KeyRequestState.Number -> {
                    Hint("Нажмите это число на другом устройстве", center = true)
                    Text(state.request.value.toString(), Modifier.semantics { liveRegion = LiveRegionMode.Polite }, fontSize = 84.sp, fontWeight = FontWeight.Bold, color = colors.accentText)
                    Hint("Если там другое число, нажмите «Это не я».", center = true)
                    LinkButton("Отменить", onCancel)
                }
                state.request != null -> {
                    CircularProgressIndicator(Modifier.size(36.dp), colors.accent, 3.dp)
                    Headline(if (state.request == KeyRequestState.Sending) "Отправляем запрос" else "Ждём ответа")
                    Hint("Откройте Quazar на другом своём устройстве, где переписка читается, и подтвердите, что это вы.", center = true)
                    LinkButton("Отменить", onCancel)
                }
                else -> Choice(keys, state, onAsk, onRestore, onPasskey)
            }
        }
    }
}

@Composable
private fun Choice(keys: KeyStatus, state: KeysState, onAsk: () -> Unit, onRestore: (String) -> Unit, onPasskey: (() -> Unit)?) {
    Headline("Откройте переписку на этом телефоне")
    Hint("Личные чаты зашифрованы, ключ хранится только на ваших устройствах. Передайте его сюда с телефона или компьютера, где Quazar уже открыт.", center = true)
    if (state.error != null) Hint(state.error, center = true, color = colors.danger)
    if (onPasskey == null) MainButton("Запросить с другого устройства", onAsk, enabled = !state.busy)
    else {
        MainButton("Открыть по отпечатку или лицу", onPasskey, enabled = !state.busy)
        SecondButton("Запросить с другого устройства", onAsk, enabled = !state.busy)
    }
    if ((keys as? KeyStatus.NeedsKeys)?.hasBackup == true) {
        var password by remember { mutableStateOf("") }
        Hint("Или откройте резервную копию паролем, который вы для неё придумали:", Modifier.padding(top = 12.dp), center = true)
        Field(
            password, { password = it }, "Пароль резервной копии", visual = PasswordVisualTransformation(),
            keyboard = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
            actions = KeyboardActions { if (password.isNotEmpty()) onRestore(password) },
        )
        SecondButton(if (state.busy) "Открываем копию…" else "Открыть копию", { onRestore(password) }, enabled = password.isNotEmpty() && !state.busy)
    }
}

@Composable
private fun Headline(text: String) = Text(text, fontSize = 22.sp, lineHeight = 28.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center)
