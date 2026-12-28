package ru.quazarmsg.next.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.sp
import ru.quazarmsg.next.R

/** Рисунки Noto Emoji (Apache 2.0, assets/licenses/NotoEmoji.txt), те же, что на сайте. */
private val PICTURES = mapOf(
    "👍" to R.drawable.reaction_1f44d,
    "❤️" to R.drawable.reaction_2764_fe0f,
    "🔥" to R.drawable.reaction_1f525,
    "😂" to R.drawable.reaction_1f602,
    "😮" to R.drawable.reaction_1f62e,
    "😢" to R.drawable.reaction_1f622,
    "🎉" to R.drawable.reaction_1f389,
    "👎" to R.drawable.reaction_1f44e,
    "🙏" to R.drawable.reaction_1f64f,
    "👏" to R.drawable.reaction_1f44f,
    "🤝" to R.drawable.reaction_1f91d,
    "💪" to R.drawable.reaction_1f4aa,
    "💯" to R.drawable.reaction_1f4af,
    "🚀" to R.drawable.reaction_1f680,
    "✅" to R.drawable.reaction_2705,
    "👀" to R.drawable.reaction_1f440,
    "😍" to R.drawable.reaction_1f60d,
    "🥰" to R.drawable.reaction_1f970,
    "😎" to R.drawable.reaction_1f60e,
    "🤔" to R.drawable.reaction_1f914,
    "🤯" to R.drawable.reaction_1f92f,
    "😱" to R.drawable.reaction_1f631,
    "😡" to R.drawable.reaction_1f621,
    "😴" to R.drawable.reaction_1f634,
)

/** Реакция картинкой; незнакомая (из более новой версии) — системным эмодзи. */
@Composable
fun ReactionIcon(emoji: String, size: Dp) {
    val picture = PICTURES[emoji]
    if (picture == null) Text(emoji, fontSize = (size.value * 0.8f).sp)
    else Image(painterResource(picture), null, Modifier.size(size).semantics { text = AnnotatedString(emoji) })
}
