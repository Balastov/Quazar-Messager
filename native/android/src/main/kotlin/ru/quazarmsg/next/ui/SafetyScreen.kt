package ru.quazarmsg.next.ui

import android.Manifest
import android.content.pm.PackageManager
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.view.PreviewView
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.chat.KeyStatus
import ru.quazarmsg.core.chat.PeerKey
import ru.quazarmsg.core.crypto.KeyException
import ru.quazarmsg.core.crypto.SafetyCode
import ru.quazarmsg.next.QrCode
import ru.quazarmsg.next.QrScanner

/** Сверка кода безопасности с одним собеседником. */
@Composable
fun SafetyRoute(account: Account, userId: String, onBack: () -> Unit) {
    val peers by account.peers.collectAsStateWithLifecycle()
    val keys by account.keys.collectAsStateWithLifecycle()
    val connected by account.connected.collectAsStateWithLifecycle()
    val chats by account.chats.collectAsStateWithLifecycle()
    val name = remember(chats) { chats.firstNotNullOfOrNull { chat -> chat.members.firstOrNull { it.user.id == userId } }?.user?.title ?: "Собеседник" }
    val peer = peers[userId]
    val code = remember(peer, keys) { peer?.let(account::safetyCode) }
    LaunchedEffect(connected) { if (connected) account.checkPeer(userId) }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    // Ключ сменился прямо сейчас — прежний ответ сканера уже ни о чём не говорит.
    var match by rememberSaveable(code?.digits) { mutableStateOf<Boolean?>(null) }
    var scanning by rememberSaveable { mutableStateOf(false) }
    fun verify() {
        val key = peer?.publicKey ?: return
        scope.launch { try { account.verifyPeer(userId, key) } catch (e: KeyException) { Toast.makeText(context, e.message, Toast.LENGTH_LONG).show() } }
    }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) scanning = true else Toast.makeText(context, "Без камеры код не отсканировать. Сверьте цифры или разрешите камеру в настройках Android", Toast.LENGTH_LONG).show()
    }
    val missing = when {
        keys != KeyStatus.Ready -> "Сначала откройте переписку на этом телефоне."
        !connected -> "Код появится, когда будет связь."
        else -> "Собеседник ещё не настроил шифрование. Код появится, когда он откроет личные чаты."
    }
    SafetyScreen(name, peer?.state, code, match, missing, ::verify, {
        match = null
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) scanning = true else camera.launch(Manifest.permission.CAMERA)
    }, onBack)
    if (scanning && code != null) ScanScreen(name, { found ->
        scanning = false
        match = found == code
        // О смене сверенного ключа решает человек: ему мало одного совпадения, надо прочитать, что случилось.
        if (found == code && peer?.state != PeerKey.State.Changed && peer?.state != PeerKey.State.Verified) verify()
    }) { scanning = false }
}

/** match — что показал сканер; missing — почему кода нет. */
@Composable
fun SafetyScreen(name: String, state: PeerKey.State?, code: SafetyCode?, match: Boolean?, missing: String, onVerify: () -> Unit, onScan: () -> Unit, onBack: () -> Unit) = Column(Modifier.fillMaxSize()) {
    TopBar(onBack, { Title("Проверка шифрования") })
    Column(Modifier.fillMaxSize().navigationBarsPadding().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp, vertical = 12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Column(Modifier.widthIn(max = 420.dp).fillMaxWidth(), Arrangement.spacedBy(14.dp), Alignment.CenterHorizontally) {
            if (code == null || state == null) { Hint(missing, Modifier.padding(top = 24.dp), center = true); return@Column }
            val (status, color) = when (state) {
                PeerKey.State.Verified -> "Ключ проверен" to colors.online
                PeerKey.State.Unverified -> "Шифрование работает, код вы ещё не сверяли" to colors.text
                PeerKey.State.Rekeyed -> "Собеседник сменил ключ, новый код вы ещё не сверяли" to colors.text
                PeerKey.State.Changed -> "Изменился ключ, который вы проверяли" to colors.danger
            }
            Text(status, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color, fontSize = 18.sp, lineHeight = 24.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center)
            Hint(when (state) {
                PeerKey.State.Verified -> "Сообщения читаете только вы и $name. Если ключ сменится, Quazar остановит отправку и спросит вас."
                PeerKey.State.Unverified -> "Сверьте код с собеседником лично или голосом: у вас обоих он должен быть одинаковым. Тогда вы точно знаете, что посередине никого нет."
                PeerKey.State.Rekeyed -> "Так бывает, когда человек потерял телефон или переустановил приложение. Сообщения отправляются как обычно. Если переписка важная, сверьте новый код лично или голосом."
                PeerKey.State.Changed -> "Чаще всего это безопасно: собеседник потерял все устройства и создал новые ключи. Реже так выглядит попытка подменить ключ, чтобы читать вашу переписку.\n\n" +
                    "Спросите собеседника лично или голосом, менял ли он ключи, и сверьте код. Совпал — доверяйте новому ключу. Не совпал — не пишите ничего важного.\n\n" +
                    "Пока вы не подтвердите новый ключ, личные сообщения ему не отправляются. Его сообщения приходят, прежняя переписка читается."
            }, center = true)
            Column(
                Modifier.fillMaxWidth().background(colors.surface, RoundedCornerShape(28.dp)).border(1.dp, colors.line, RoundedCornerShape(28.dp)).padding(20.dp),
                Arrangement.spacedBy(16.dp), Alignment.CenterHorizontally,
            ) {
                Qr(code)
                Column(Modifier.semantics(mergeDescendants = true) {}, Arrangement.spacedBy(6.dp)) {
                    // Четыре строки по три числа: так удобнее читать вслух.
                    for (line in code.groups.chunked(3)) Row(Modifier.fillMaxWidth(), Arrangement.SpaceEvenly) {
                        for (group in line) Text(group, fontSize = 20.sp, fontWeight = FontWeight.Medium, letterSpacing = 1.sp, style = LocalTextStyle.current.copy(fontFeatureSettings = "tnum"))
                    }
                }
            }
            when (match) {
                true -> Text("Коды совпали: ключ настоящий", Modifier.semantics { liveRegion = LiveRegionMode.Polite }, colors.online, fontSize = 16.sp, fontWeight = FontWeight.Medium, textAlign = TextAlign.Center)
                false -> Text("Коды не совпадают. Возможно, ключ подменили: не пишите ничего важного и сверьтесь лично.", Modifier.semantics { liveRegion = LiveRegionMode.Polite }, colors.danger, fontSize = 16.sp, lineHeight = 22.sp, textAlign = TextAlign.Center)
                null -> Hint("$name увидит такой же код, если откроет проверку шифрования в чате с вами.", center = true)
            }
            when (state) {
                PeerKey.State.Verified -> SecondButton("Отсканировать код собеседника", onScan)
                PeerKey.State.Changed -> { SecondButton("Отсканировать код собеседника", onScan); MainButton("Доверяю новому ключу", onVerify, enabled = match != false) }
                else -> { MainButton("Отсканировать код собеседника", onScan); SecondButton("Я проверил код", onVerify, enabled = match != false) }
            }
        }
    }
}

/** Чёрное на белом при любой теме: иначе часть камер код не прочитает. */
@Composable
private fun Qr(code: SafetyCode) {
    val cells = remember(code) { QrCode.draw(code.qr) }
    Canvas(Modifier.widthIn(max = 240.dp).fillMaxWidth().aspectRatio(1f).background(Color.White, RoundedCornerShape(16.dp)).padding(20.dp).semantics { contentDescription = "QR-код для сверки"; role = Role.Image }) {
        // Целые точки: между квадратиками не остаётся светлых щелей.
        val cell = (size.width / cells.width).toInt().toFloat()
        val edge = ((size.width - cell * cells.width) / 2).toInt().toFloat()
        for (y in 0 until cells.height) for (x in 0 until cells.width) if (cells[x, y]) drawRect(Color.Black, Offset(edge + x * cell, edge + y * cell), Size(cell, cell))
    }
}

@Composable
private fun ScanScreen(name: String, onFound: (SafetyCode) -> Unit, onClose: () -> Unit) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val view = remember { PreviewView(context).apply { implementationMode = PreviewView.ImplementationMode.COMPATIBLE; scaleType = PreviewView.ScaleType.FILL_CENTER } }
    var ready by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    var done by remember { mutableStateOf(false) }
    val scanner = remember {
        QrScanner(context.applicationContext) { text ->
            val code = SafetyCode.parse(text)
            if (code == null) problem = "Это не код Quazar" else if (!done) { done = true; onFound(code) }
        }
    }
    DisposableEffect(Unit) { onDispose { scanner.close() } }
    LaunchedEffect(Unit) { problem = scanner.show(owner, view); ready = problem == null }
    Dialog(onClose, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) { ScanPanel(name, ready, problem, onClose) { AndroidView({ view }, Modifier.fillMaxSize()) } }
}

@Composable
fun ScanPanel(name: String, ready: Boolean, problem: String?, onClose: () -> Unit, preview: @Composable () -> Unit) = Column(
    Modifier.fillMaxSize().background(Color.Black).safeDrawingPadding().padding(24.dp), Arrangement.SpaceEvenly, Alignment.CenterHorizontally,
) {
    Box(Modifier.weight(1f, fill = false).widthIn(max = 420.dp).fillMaxWidth().aspectRatio(1f).clip(RoundedCornerShape(28.dp)).background(Color(0xFF1B1826)), Alignment.Center) {
        preview()
        if (!ready && problem == null) CircularProgressIndicator(color = Color.White, strokeWidth = 3.dp)
    }
    Text(problem ?: "Наведите камеру на QR, который показывает $name в проверке шифрования", color = Color.White, fontSize = 16.sp, lineHeight = 22.sp, textAlign = TextAlign.Center)
    IconAction(Icons.Close, "Закрыть", onClose, tint = Color.White)
}
