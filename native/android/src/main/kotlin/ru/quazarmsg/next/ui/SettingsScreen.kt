package ru.quazarmsg.next.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Icon
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ru.quazarmsg.core.login.Phone
import ru.quazarmsg.next.BuildConfig
import ru.quazarmsg.core.api.User
import ru.quazarmsg.next.ThemeChoice

/** Что спрашиваем перед выходом. */
enum class Leaving { SignOut, Eject }

@Composable
fun SettingsScreen(
    me: User, theme: ThemeChoice, version: String, unread: Int, busy: Boolean, notices: NoticeSetting, hasBackup: Boolean?,
    onTheme: (ThemeChoice) -> Unit, onReport: () -> Unit, onSignOut: (forgetKeys: Boolean) -> Unit, onEject: () -> Unit, onTab: (Tab) -> Unit,
    onPasskeys: () -> Unit = {}, onSite: () -> Unit = {}, update: NoticeSetting? = null, background: BackgroundSetting? = null,
) = Column(Modifier.fillMaxSize()) {
    var asking by rememberSaveable { mutableStateOf<Leaving?>(null) }
    val scroll = rememberScrollState()
    Box(Modifier.weight(1f)) {
        Column(Modifier.fillMaxSize().verticalScroll(scroll).statusBarsPadding().padding(horizontal = 16.dp)) {
            Text("Настройки", Modifier.padding(top = 14.dp, bottom = 14.dp), fontSize = 28.sp, fontWeight = FontWeight.SemiBold)
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Leave(Icons.Exit, "Выйти", colors.surfaceHigh, colors.text, !busy, Modifier.weight(2f)) { asking = Leaving.SignOut }
                Leave(Icons.Alert, "Катапультирование", EjectYellow, OnEjectYellow, !busy, Modifier.weight(3f)) { asking = Leaving.Eject }
            }
            Section("Я")
            Group {
                Row(Modifier.padding(horizontal = 14.dp, vertical = 12.dp), Arrangement.spacedBy(14.dp), Alignment.CenterVertically) {
                    Avatar(me.title, me.id, me.avatarUrl, 56.dp, behind = colors.surface)
                    Column {
                        Text(me.title, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
                        Text("@${me.username}", color = colors.muted, fontSize = 14.sp)
                        me.phone?.let { Text(Phone.display(it), color = colors.muted, fontSize = 14.sp) }
                    }
                }
            }
            Section("Вход")
            Group { Item(Icons.Fingerprint, "Вход по отпечатку или лицу", "Без звонков и кодов. На новом телефоне переписка откроется сама.", onPasskeys) }
            Section("Общение")
            Group {
                Item(Icons.Bell, notices.button, notices.hint, notices.onClick)
                if (background != null) Row(
                    Modifier.fillMaxWidth().toggleable(background.on, role = Role.Switch, onValueChange = background.onTurn).heightIn(min = 64.dp).padding(horizontal = 14.dp, vertical = 12.dp),
                    Arrangement.spacedBy(14.dp), Alignment.CenterVertically,
                ) {
                    Label(Icons.PhoneIn, "Связь в фоне", if (background.on) "Звонки и сообщения приходят, даже когда Quazar свёрнут. Немного расходует батарею." else "Звонки и сообщения приходят, только пока Quazar открыт.", Modifier.weight(1f))
                    Switch(background.on, null)
                }
                background?.fix?.let { Item(Icons.Alert, it.button, it.hint, it.onClick) }
            }
            Section("Вид")
            Group(Modifier.selectableGroup()) {
                ThemeChoice.entries.forEach { choice ->
                    Row(
                        Modifier.fillMaxWidth().selectable(choice == theme, role = Role.RadioButton) { onTheme(choice) }.heightIn(min = 52.dp).padding(horizontal = 20.dp),
                        Arrangement.spacedBy(20.dp), Alignment.CenterVertically,
                    ) { RadioButton(choice == theme, null); Text(choice.title, fontWeight = FontWeight.Medium) }
                }
            }
            Section("Помощь")
            Group {
                if (update != null) Item(Icons.Save, update.button, update.hint, update.onClick)
                Item(Icons.Globe, "Quazar на сайте", "Телескоп, напоминания, итоги встреч, Premium и другое, чего в приложении пока нет.", onSite)
                Item(Icons.Bug, "Отправить отчёт об ошибке", "Модель телефона, версия и место сбоя. Сообщений, номеров и ключей в отчёте нет.", onReport)
            }
            Hint("${BuildConfig.TITLE} $version", Modifier.padding(horizontal = 16.dp, vertical = 20.dp))
        }
        TopFade { scroll.value }
    }
    BottomMenu(Tab.Settings, unread, onTab)
    when (asking) {
        Leaving.SignOut -> SignOutDialog({ asking = null }) { forget -> asking = null; onSignOut(forget) }
        Leaving.Eject -> EjectDialog(hasBackup, { asking = null }) { asking = null; onEject() }
        null -> {}
    }
}

@Composable
private fun SignOutDialog(onClose: () -> Unit, onYes: (forgetKeys: Boolean) -> Unit) {
    var forget by rememberSaveable { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text("Выйти из аккаунта?") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(12.dp)) {
                Text("Чаты с этого телефона уберутся, неотправленные сообщения пропадут.")
                Row(
                    Modifier.fillMaxWidth().toggleable(forget, role = Role.Checkbox) { forget = it }.heightIn(min = 48.dp),
                    Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
                ) { Checkbox(forget, null); Text("Стереть и ключи переписки") }
                Text(
                    if (forget) "Прочитать личные сообщения получится только с другого своего устройства или из резервной копии. Если их нет, переписка потеряется навсегда."
                    else "Ключи останутся здесь в зашифрованном виде и пригодятся, когда вы войдёте снова.",
                    color = if (forget) colors.danger else colors.muted,
                )
            }
        },
        confirmButton = { TextButton({ onYes(forget) }) { Text(if (forget) "Стереть и выйти" else "Выйти", color = if (forget) colors.danger else colors.accentText) } },
        dismissButton = { TextButton(onClose) { Text("Отмена", color = colors.accentText) } },
    )
}

/** Слова — как на сайте (web/src/components/exit/ExitButtons.tsx). */
@Composable
private fun EjectDialog(hasBackup: Boolean?, onClose: () -> Unit, onYes: () -> Unit) = AlertDialog(
    onDismissRequest = onClose, modifier = Modifier.border(2.dp, EjectYellow, RoundedCornerShape(28.dp)),
    icon = { Icon(Icons.Alert, null, tint = if (colors.dark) EjectYellow else colors.text) },
    title = { Text("Катапультирование") },
    text = {
        Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(12.dp)) {
            Text("Вы действительно хотите выйти на всех устройствах и удалить ключи шифрования на них? Повторный вход будет возможен только через доверенный номер.")
            if (hasBackup == false) Text("Копии ключа на сервере нет: после удаления старую переписку будет не прочитать ни на одном устройстве.", color = colors.danger)
        }
    },
    confirmButton = { TextButton(onYes) { Text("Да", color = colors.danger) } },
    dismissButton = { TextButton(onClose) { Text("Нет", color = colors.accentText) } },
)

@Composable
private fun Leave(icon: ImageVector, text: String, background: Color, tint: Color, enabled: Boolean, modifier: Modifier, onClick: () -> Unit) = Row(
    modifier.alpha(if (enabled) 1f else 0.45f).clip(CircleShape).background(background).clickable(enabled, role = Role.Button, onClick = onClick).heightIn(min = 48.dp).padding(horizontal = 10.dp),
    Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally), Alignment.CenterVertically,
) {
    Icon(icon, null, Modifier.size(19.dp), tint)
    Text(text, color = tint, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
}

@Composable
private fun Section(text: String) = Text(text, Modifier.padding(start = 16.dp, top = 14.dp, bottom = 8.dp), color = colors.muted, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)

@Composable
private fun Group(modifier: Modifier = Modifier, content: @Composable () -> Unit) =
    Column(modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(colors.surface)) { content() }

@Composable
private fun Item(icon: ImageVector, title: String, hint: String, onClick: () -> Unit) = Row(
    Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).heightIn(min = 64.dp).padding(horizontal = 14.dp, vertical = 12.dp),
    Arrangement.spacedBy(14.dp), Alignment.CenterVertically,
) { Label(icon, title, hint) }

@Composable
private fun RowScope.Label(icon: ImageVector, title: String, hint: String, modifier: Modifier = Modifier) {
    Box(Modifier.size(40.dp).background(colors.selected, CircleShape), Alignment.Center) { Icon(icon, null, Modifier.size(20.dp), colors.onSelected) }
    Column(modifier) {
        Text(title, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold)
        Text(hint, color = colors.muted, fontSize = 13.sp, lineHeight = 18.sp)
    }
}
