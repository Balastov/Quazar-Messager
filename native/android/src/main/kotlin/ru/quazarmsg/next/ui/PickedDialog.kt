package ru.quazarmsg.next.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import ru.quazarmsg.core.chat.PhotoFile
import ru.quazarmsg.next.Pictures

/** Последний взгляд перед отправкой: что выбрано и подпись к фото. */
@Composable
fun PickedDialog(picked: List<Outgoing>, caption: String, onCaption: (String) -> Unit, onSend: () -> Unit, onDrop: () -> Unit) = AlertDialog(
    onDismissRequest = onDrop,
    title = { Text(pickedTitle(picked)) },
    text = { PickedBody(picked, caption, onCaption) },
    confirmButton = { TextButton(onSend) { Text("Отправить", color = colors.accentText) } },
    dismissButton = { TextButton(onDrop) { Text("Отмена", color = colors.accentText) } },
)

fun pickedTitle(picked: List<Outgoing>): String {
    val photos = picked.sumOf { (it as? Outgoing.Photos)?.photos?.size ?: 0 }
    val videos = picked.count { it is Outgoing.Video }
    val files = picked.count { it is Outgoing.File }
    return when {
        files > 0 && photos + videos > 0 || files > 1 -> "Отправить файлы: ${photos + videos + files}?"
        photos > 0 && videos > 0 -> "Отправить фото и видео?"
        photos > 0 -> if (photos == 1) "Отправить фото?" else "Отправить $photos фото?"
        videos > 0 -> if (videos == 1) "Отправить видео?" else "Отправить $videos видео?"
        else -> "Отправить файл?"
    }
}

private class Tile(val picture: PhotoFile?, val seconds: Double?)

@Composable
fun PickedBody(picked: List<Outgoing>, caption: String, onCaption: (String) -> Unit) = Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(12.dp)) {
    val tiles = remember(picked) {
        picked.flatMap { when (it) { is Outgoing.Photos -> it.photos.map { p -> Tile(p, null) }; is Outgoing.Video -> listOf(Tile(it.cover, it.meta.dur)); else -> emptyList() } }
    }
    if (tiles.size == 1) TileView(tiles[0], Modifier.fillMaxWidth().then(if (tiles[0].picture == null) Modifier.aspectRatio(16 / 9f) else Modifier.heightIn(max = 340.dp)), ContentScale.Fit)
    else tiles.chunked(3).forEach { row ->
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            row.forEach { TileView(it, Modifier.weight(1f).aspectRatio(1f), ContentScale.Crop) }
            repeat(3 - row.size) { Box(Modifier.weight(1f)) }
        }
    }
    picked.forEach { val file = (it as? Outgoing.File)?.file ?: (it as? Outgoing.Video)?.file; if (file != null) Text(listOfNotNull(file.name, file.size?.let(::fileSize)).joinToString(", ")) }
    if (picked.any { it is Outgoing.Photos }) OutlinedTextField(
        caption, onCaption, Modifier.fillMaxWidth(), label = { Text("Подпись") }, maxLines = 4, shape = RoundedCornerShape(18.dp),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
    )
}

@Composable
private fun TileView(tile: Tile, modifier: Modifier, scale: ContentScale) = Box(modifier.clip(RoundedCornerShape(14.dp)).background(colors.surfaceHigh), Alignment.Center) {
    val image = remember(tile) { tile.picture?.let(Pictures::thumbnail) }
    if (image != null) Image(image, if (tile.seconds == null) "Выбранное фото" else "Выбранное видео", if (scale == ContentScale.Crop) Modifier.fillMaxSize() else Modifier, contentScale = scale)
    if (tile.seconds != null) PlayMark(tile.seconds, null)
}
