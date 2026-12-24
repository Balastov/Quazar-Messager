package ru.quazarmsg.next.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ru.quazarmsg.core.api.User
import ru.quazarmsg.next.ThemeChoice

@Composable
fun SettingsScreen(
    me: User, theme: ThemeChoice, version: String, leaving: Boolean, notices: NoticeSetting,
    onTheme: (ThemeChoice) -> Unit, onReport: () -> Unit, onSignOut: (forgetKeys: Boolean) -> Unit, onBack: () -> Unit,
) = Column(Modifier.fillMaxSize()) {
    // null — не спрашиваем; иначе — стирать ли ключи.
    var confirm by rememberSaveable { mutableStateOf<Boolean?>(null) }
    TopBar(onBack, { Title("Настройки") })
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).navigationBarsPadding().padding(16.dp), Arrangement.spacedBy(12.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = Alignment.CenterVertically) {
            Avatar(me.title, me.id, me.avatarUrl, 68.dp)
            Column {
                Text(me.title, fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
                Text("@${me.username}", color = colors.muted, fontSize = 15.sp)
                me.phone?.let { Text(Phone.display(it), color = colors.muted, fontSize = 15.sp) }
            }
        }
        Section("Оформление")
        Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(colors.surface).selectableGroup()) {
            ThemeChoice.entries.forEach { choice ->
                Row(
                    Modifier.fillMaxWidth().selectable(choice == theme, role = Role.RadioButton) { onTheme(choice) }.heightIn(min = 52.dp).padding(horizontal = 16.dp),
                    Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
                ) { RadioButton(choice == theme, null); Text(choice.title, fontSize = 16.sp) }
            }
        }
        Section("Уведомления")
        SecondButton(notices.button, notices.onClick)
        Hint(notices.hint)
        Section("Помощь")
        SecondButton("Отправить отчёт об ошибке", onReport)
        Hint("В отчёте модель телефона, версия и место сбоя. Сообщений, номеров и ключей в нём нет.")
        Section("Аккаунт")
        SecondButton(if (leaving) "Выходим…" else "Выйти", { confirm = false }, enabled = !leaving)
        SecondButton("Выйти и стереть ключи", { confirm = true }, enabled = !leaving, danger = true)
        Hint("Quazar Next $version", Modifier.padding(top = 8.dp), color = colors.dim)
    }
    confirm?.let { forget ->
        AlertDialog(
            onDismissRequest = { confirm = null },
            title = { Text(if (forget) "Стереть ключи переписки?" else "Выйти из аккаунта?") },
            text = {
                Text(
                    if (forget) "Прочитать личные сообщения получится только с другого своего устройства или из резервной копии. Если их нет, переписка потеряется навсегда."
                    else "Чаты с этого телефона уберутся, ключи переписки останутся здесь в зашифрованном виде. Неотправленные сообщения пропадут.",
                )
            },
            confirmButton = { TextButton({ confirm = null; onSignOut(forget) }) { Text(if (forget) "Стереть и выйти" else "Выйти", color = if (forget) colors.danger else colors.accentText) } },
            dismissButton = { TextButton({ confirm = null }) { Text("Отмена", color = colors.accentText) } },
        )
    }
}

@Composable
private fun Section(text: String) = Text(text, Modifier.padding(top = 12.dp), color = colors.muted, fontSize = 14.sp, fontWeight = FontWeight.Medium)
