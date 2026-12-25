package ru.quazarmsg.next.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import ru.quazarmsg.core.chat.Content
import ru.quazarmsg.core.chat.Payloads

/** Выбор вложений и сохранение файлов через системные окна — одинаково в чатах и Спутниках. */
class Attaching(val photo: () -> Unit, val file: () -> Unit, /** Сообщение с файлом — сохранить, куда скажет человек. */ val save: (payload: String) -> Unit)

@Composable
fun rememberAttaching(model: ChatModel, chatId: String): Attaching {
    val context = LocalContext.current
    val media = LocalMedia.current
    val picker = rememberLauncherForActivityResult(remember { PickMultipleVisualMedia(Payloads.ALBUM) }) { uris -> if (uris.isNotEmpty()) model.pick(context.contentResolver, uris) }
    val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri -> if (uri != null) model.pickFile(context.contentResolver, uri) }
    // Что сохраняем, пока открыт системный выбор места: сообщение целиком, чтобы пережить выгрузку из памяти.
    var saving by rememberSaveable { mutableStateOf<String?>(null) }
    val saver = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { target ->
        val file = saving?.let { Payloads.open(it).content as? Content.File }
        saving = null
        if (target != null && file != null) media.save(chatId, file.ref, target)
    }
    return Attaching(
        { picker.launch(PickVisualMediaRequest(PickVisualMedia.ImageAndVideo)) }, { filePicker.launch("*/*") },
        { payload -> (Payloads.open(payload).content as? Content.File)?.let { saving = payload; saver.launch(it.ref.name) } },
    )
}

/** Поверх переписки: последний взгляд перед отправкой, фото и видео на весь экран. */
@Composable
fun Opened(model: ChatModel, chatId: String, attaching: Attaching) {
    val media = LocalMedia.current
    if (model.picked.isNotEmpty()) PickedDialog(model.picked, model.caption, { model.caption = it }, model::sendPicked, model::dropPicked)
    model.viewing?.let { PhotoViewer(chatId, it) { model.viewing = null } }
    model.watching?.takeIf { it.file.video?.round != true }?.let { movie ->
        MovieViewer(movie, onSave = { attaching.save(Payloads.encodeFile(movie.file)) }, onOpenElsewhere = { model.closeMovie(); media.open(chatId, movie.file) }, onClose = model::closeMovie)
    }
}
