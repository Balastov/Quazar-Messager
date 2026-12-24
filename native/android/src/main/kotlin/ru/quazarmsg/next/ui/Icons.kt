package ru.quazarmsg.next.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

/** Линейные значки 24×24 в одном стиле с сайтом. */
object Icons {
    val Back = icon("M15 5l-7 7 7 7")
    val Send = icon("M5 12h14M13 6l6 6-6 6")
    val Edit = icon("M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4")
    val Compose = icon("M12 5v14M5 12h14")
    val Close = icon("M6 6l12 12M18 6L6 18")
    val Photo = icon("M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM3 17l5-5 4 4 3-3 6 5M15.5 9h.01")
    val Attach = icon("M20 11.5l-8 8a5 5 0 0 1-7-7l8.5-8.5a3.4 3.4 0 0 1 4.8 4.8L9.8 17.3a1.7 1.7 0 0 1-2.4-2.4L15 7.3")
    val File = icon("M6 3h8l5 5v13H6zM14 3v5h5")
    val Save = icon("M12 4v11M7 10.5l5 5 5-5M5 20h14")
    val Mic = icon("M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM6 11a6 6 0 0 0 12 0M12 17v4")
    val Play = icon("M8 5l11 7-11 7z")
    val Pause = icon("M9 5v14M15 5v14")
    val Reply = icon("M9 7L4 12l5 5M4 12h10a6 6 0 0 1 6 6")
    val Copy = icon("M10 8h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM4 14V6a2 2 0 0 1 2-2h8")
    val Delete = icon("M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5")
    val Hide = icon("M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6zM4 4l16 16")
    val Search = icon("M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l4 4")
    val Lock = icon("M7 11h10a1.5 1.5 0 0 1 1.5 1.5v6A1.5 1.5 0 0 1 17 20H7a1.5 1.5 0 0 1-1.5-1.5v-6A1.5 1.5 0 0 1 7 11zM8.5 11V8a3.5 3.5 0 0 1 7 0v3")
    val Notes = icon("M7 4h10v16l-5-4-5 4z")
    val Check = icon("M5 12.5l4.5 4.5L19 7.5")
    val Sent = icon("M6 12.5l4 4L18.5 8")
    val Read = icon("M2.5 12.5l4 4L15 8M10.5 15.5l1 1L20.5 8")
    val Clock = icon("M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 8v4l2.5 2")
    val Down = icon("M6 9l6 6 6-6")
    val Phone = icon("M6 4h3l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v3a2 2 0 0 1-2 2A14 14 0 0 1 4 6a2 2 0 0 1 2-2z")

    private fun icon(path: String): ImageVector = ImageVector.Builder(defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f)
        .addPath(addPathNodes(path), stroke = SolidColor(Color.Black), strokeLineWidth = 1.9f, strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round)
        .build()
}
