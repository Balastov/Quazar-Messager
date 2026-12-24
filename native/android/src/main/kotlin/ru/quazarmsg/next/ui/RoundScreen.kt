package ru.quazarmsg.next.ui

import android.content.pm.ActivityInfo
import androidx.camera.view.PreviewView
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ru.quazarmsg.core.chat.Content
import ru.quazarmsg.next.RoundRecorder
import ru.quazarmsg.next.RoundState
import java.io.File

/** Запись «кружка» на весь экран. */
@Composable
fun RoundScreen(onSend: (File) -> Unit, onClose: () -> Unit) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val recorder = remember { RoundRecorder(context.applicationContext) }
    val view = remember { PreviewView(context).apply { implementationMode = PreviewView.ImplementationMode.COMPATIBLE; scaleType = PreviewView.ScaleType.FILL_CENTER } }
    val state by recorder.state.collectAsStateWithLifecycle()
    DisposableEffect(Unit) {
        // Поворот пересоздал бы экран и оборвал запись.
        val activity = context.findActivity()
        val before = activity?.requestedOrientation ?: ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        activity?.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_LOCKED
        onDispose { recorder.close(); activity?.requestedOrientation = before }
    }
    LaunchedEffect(state.front) { if (!state.ready) recorder.show(owner, view) }
    Dialog(onClose, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        RoundPanel(state, recorder::start, { recorder.send { onSend(it); onClose() } }, recorder::flip, onClose) { AndroidView({ view }, Modifier.fillMaxSize()) }
    }
}

@Composable
fun RoundPanel(state: RoundState, onStart: () -> Unit, onSend: () -> Unit, onFlip: () -> Unit, onClose: () -> Unit, preview: @Composable () -> Unit) = Column(
    Modifier.fillMaxSize().background(Color.Black).safeDrawingPadding().padding(24.dp), Arrangement.SpaceEvenly, Alignment.CenterHorizontally,
) {
    Box(Modifier.weight(1f, fill = false).widthIn(max = 360.dp).fillMaxWidth().aspectRatio(1f), Alignment.Center) {
        Box(Modifier.fillMaxSize().padding(10.dp).clip(CircleShape).background(Color(0xFF1B1826)), Alignment.Center) {
            preview()
            if (!state.ready && state.error == null) CircularProgressIndicator(Modifier.size(36.dp), Color.White, 3.dp)
        }
        Ring((state.seconds / RoundRecorder.LIMIT).toFloat(), Modifier.fillMaxSize())
    }
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (state.recording || state.done) Text(Content.duration(state.seconds), color = Color.White, fontSize = 22.sp)
        val hint = state.error ?: if (state.recording) "Идёт запись" else if (state.done) "Готово, можно отправлять" else "Кружок длится до минуты"
        Text(hint, color = Color.White.copy(alpha = 0.75f), fontSize = 15.sp, textAlign = TextAlign.Center)
    }
    Row(Modifier.widthIn(max = 360.dp).fillMaxWidth(), Arrangement.SpaceBetween, Alignment.CenterVertically) {
        val started = state.recording || state.done
        IconAction(if (started) Icons.Delete else Icons.Close, if (started) "Удалить кружок" else "Закрыть", onClose, tint = Color.White)
        if (started) Box(
            Modifier.size(76.dp).clip(CircleShape).background(colors.button).clickable(role = Role.Button, onClick = onSend), Alignment.Center,
        ) { Icon(Icons.Send, "Отправить кружок", Modifier.size(30.dp), colors.buttonText) }
        else Box(
            Modifier.size(76.dp).alpha(if (state.ready) 1f else 0.4f).clip(CircleShape).background(Color.White).clickable(state.ready, onClickLabel = "Записать кружок", role = Role.Button, onClick = onStart),
            Alignment.Center,
        ) { Icon(Icons.Round, if (state.ready) "Записать кружок" else "Камера включается", Modifier.size(44.dp), colors.danger) }
        if (state.canFlip && !started) IconAction(Icons.Flip, "Другая камера", onFlip, tint = Color.White) else Box(Modifier.size(48.dp))
    }
}

/** Сколько уже прошло, по краю кружка. */
@Composable
fun Ring(share: Float, modifier: Modifier) {
    val color = colors.accent
    Canvas(modifier) {
        val width = 4.dp.toPx()
        drawArc(color, -90f, 360f * share.coerceIn(0f, 1f), false, Offset(width / 2, width / 2), Size(size.width - width, size.height - width), style = Stroke(width, cap = StrokeCap.Round))
    }
}
