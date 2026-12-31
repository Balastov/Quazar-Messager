package ru.quazarmsg.next.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import ru.quazarmsg.core.api.ApiException
import ru.quazarmsg.core.chat.Account
import ru.quazarmsg.core.star.Channel
import ru.quazarmsg.core.star.Floor
import ru.quazarmsg.core.guide.Visits
import ru.quazarmsg.core.star.InvitePreview
import ru.quazarmsg.core.star.RoomKind
import ru.quazarmsg.core.star.Star
import ru.quazarmsg.core.star.StarInvite
import ru.quazarmsg.core.star.StarKind
import ru.quazarmsg.core.star.StarLimits

/** Одно дело за раз. Запрос доводим до конца, даже если экран закрыли; then зовём, только если человек ещё здесь. */
internal class Doing(private val app: CoroutineScope, private val screen: CoroutineScope) {
    var busy by mutableStateOf(false); private set
    var error by mutableStateOf<String?>(null)

    fun <T> run(ask: suspend () -> T, then: (T) -> Unit) {
        if (busy) return
        busy = true
        error = null
        // Неудачу отдаём значением: брошенная в app, она попала бы ещё и в отчёт о сбоях.
        val work = app.async { try { Result.success(ask()) } catch (e: ApiException) { Result.failure(e) } }
        screen.launch {
            val done = work.await()
            busy = false
            done.onSuccess(then).onFailure { error = it.message }
        }
    }
}

@Composable
internal fun rememberDoing(app: CoroutineScope): Doing { val screen = rememberCoroutineScope(); return remember { Doing(app, screen) } }

@Composable
fun NewStarRoute(account: Account, app: CoroutineScope, onBack: () -> Unit, onDone: () -> Unit) {
    val doing = rememberDoing(app)
    var limits by remember { mutableStateOf<StarLimits?>(null) }
    var name by rememberSaveable { mutableStateOf("") }
    var kind by rememberSaveable { mutableStateOf<StarKind?>(null) }
    // Не узнали пределы — не беда: их всё равно проверит сервер.
    // Premium выдали, пока экран открыт, или связь вернулась (сходили за ним на сайт) — спрашиваем заново.
    val premium by account.premium.collectAsStateWithLifecycle()
    val connected by account.connected.collectAsStateWithLifecycle()
    LaunchedEffect(premium, connected) { try { limits = account.stars.limits() } catch (_: ApiException) {} }
    NewStarScreen(name, kind, limits, doing.busy, doing.error, { name = it }, { kind = it; doing.error = null }, onBack) { kind?.let { chosen -> doing.run({ account.stars.create(name, chosen) }) { onDone() } } }
}

@Composable
fun NewStarScreen(
    name: String, kind: StarKind?, limits: StarLimits?, busy: Boolean, error: String?,
    onName: (String) -> Unit, onKind: (StarKind) -> Unit, onBack: () -> Unit, onCreate: () -> Unit,
) {
    val full = limits?.reached == true
    val locked = kind == StarKind.Work && limits?.work == false || kind == StarKind.Guide && limits?.guide == false
    FormScreen("Новая Звезда", onBack, "Создать Звезду", name.isNotBlank() && kind != null && !locked && !full, busy, error, onCreate) {
        if (full) {
            Hint("У вас уже ${limits!!.owned} ${plural(limits.owned, "своя Звезда", "свои Звезды", "своих Звёзд")}, больше пока нельзя. Удалите одну, передайте её другому участнику или подключите Quazar Premium: всё это есть на сайте quazar-msg.ru.")
            return@FormScreen
        }
        Field(name, { onName(it.take(64)) }, "Название", keyboard = SENTENCES)
        Text("Для чего вам Звезда?", fontSize = 17.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold)
        Hint("Переписка, голос, камера, показ экрана и файлы есть в любой. Разница в том, как всё устроено:")
        val most = limits ?: StarLimits()
        Column(Modifier.selectableGroup(), Arrangement.spacedBy(10.dp)) {
            Kind("Игры", listOf(
                "Для друзей и сообществ", "Голосовые Планеты простым списком", "Временные Планеты на один вечер",
                if (most.satellites > 0 && most.planets > 0) "До ${most.satellites} Спутников и ${most.planets} Планет" else "Спутников и Планет без ограничений",
            ), kind == StarKind.Gaming) { onKind(StarKind.Gaming) }
            Kind("Работа", listOfNotNull(
                "Для команды и компании", "Карта офиса: этажи и Комнаты", "Брони, запись встреч, задачи", "Спутников и Комнат без ограничений",
                "Нужен Quazar Premium".takeIf { limits?.work == false },
            ), kind == StarKind.Work) { onKind(StarKind.Work) }
            // Прежний сервер о «Путеводной» не знает.
            if (limits?.guide != null) Kind("Путеводная", listOfNotNull(
                "Для репетитора или врача", "У каждого ученика своя Комната, а ссылка одна на всех", "Следующий не видит предыдущего", "Очередь, расписание, «Следующий»",
                "Нужна подписка «Бизнес»".takeIf { limits.guide == false },
            ), kind == StarKind.Guide) { onKind(StarKind.Guide) }
        }
        if (locked && kind == StarKind.Guide) Hint("«Путеводную» можно создать только с подпиской «Бизнес». Подробнее о ней на сайте quazar-msg.ru.")
        else if (locked) Hint("Звёзды «Работа» создаются с Quazar Premium, в пробном месяце тоже. Подключить его можно на сайте quazar-msg.ru.")
        else Hint("Выбирайте сразу: сменить тип потом нельзя.")
        if (limits != null) Hint("${limits.most?.let { "Создано ${limits.owned} из $it. " }.orEmpty()}В одной Звезде до ${limits.members} ${plural(limits.members, "участника", "участников", "участников")}.")
    }
}

@Composable
private fun Kind(title: String, points: List<String>, chosen: Boolean, onClick: () -> Unit) {
    val shape = RoundedCornerShape(20.dp)
    Column(
        Modifier.fillMaxWidth().clip(shape).background(if (chosen) colors.selected else colors.surface).border(1.dp, if (chosen) colors.accent else colors.line, shape)
            .selectable(chosen, role = Role.RadioButton, onClick = onClick).padding(16.dp), Arrangement.spacedBy(4.dp),
    ) {
        Text(title, color = if (chosen) colors.onSelected else colors.text, fontSize = 17.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold)
        points.forEach { Text("•  $it", color = if (chosen) colors.onSelected else colors.muted, fontSize = 14.sp, lineHeight = 19.sp) }
    }
}

/** code — из ссылки, на которую нажали; null — ссылку вставят сами. */
@Composable
fun JoinStarRoute(account: Account, code: String?, app: CoroutineScope, onBack: () -> Unit, onVisit: (code: String) -> Unit, onDone: () -> Unit) {
    val doing = rememberDoing(app)
    var link by rememberSaveable { mutableStateOf(code.orEmpty()) }
    var preview by remember { mutableStateOf<InvitePreview?>(null) }
    fun check() {
        // Ссылка учителя: участником «Путеводной» не становятся, там своя страница.
        Visits.code(link)?.let { return onVisit(it) }
        StarInvite.code(link)?.let { doing.run({ account.stars.preview(it) }) { found -> preview = found } } ?: run { doing.error = "Вставьте ссылку-приглашение целиком" }
    }
    LaunchedEffect(Unit) { if (link.isNotEmpty()) check() }
    JoinStarScreen(link, preview, code == null, doing.busy, doing.error, { link = it.trim(); preview = null; doing.error = null }, onBack) {
        val found = preview
        when {
            found == null -> check()
            found.member -> { account.stars.choose(found.starId); onDone() }
            else -> doing.run({ account.stars.join(found.code) }) { onDone() }
        }
    }
}

@Composable
fun JoinStarScreen(link: String, preview: InvitePreview?, editable: Boolean, busy: Boolean, error: String?, onLink: (String) -> Unit, onBack: () -> Unit, onNext: () -> Unit) =
    FormScreen("Вступить в Звезду", onBack, if (preview == null) "Проверить" else if (preview.member) "Открыть Звезду" else "Вступить", link.isNotBlank(), busy, error, onNext) {
        if (editable) Field(link, onLink, "Ссылка-приглашение или ссылка учителя", keyboard = KeyboardOptions(keyboardType = KeyboardType.Uri))
        if (preview != null) {
            Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(colors.surface).padding(16.dp), Arrangement.spacedBy(14.dp), Alignment.CenterVertically) {
                StarFace(preview.name, preview.starId, preview.avatarUrl, 56.dp)
                Column(Modifier.weight(1f)) {
                    Text(preview.name, fontSize = 18.sp, lineHeight = 24.sp, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Text("${if (preview.kind == "work") "Работа" else "Игры"}, ${preview.members} ${plural(preview.members, "участник", "участника", "участников")}", color = colors.muted, fontSize = 14.sp, lineHeight = 19.sp)
                }
            }
            Hint("Переписка в Звёздах не защищена сквозным шифрованием, в отличие от личных чатов.")
        }
    }

private val TERMS = listOf("Без срока" to null, "1 день" to 24, "7 дней" to 24 * 7)
private val USES = listOf("Без ограничений" to null, "1 человек" to 1, "10 человек" to 10)

@Composable
fun InviteRoute(account: Account, starId: String, app: CoroutineScope, onBack: () -> Unit, onShare: (String) -> Unit) {
    val doing = rememberDoing(app)
    val all by account.stars.stars.collectAsStateWithLifecycle()
    val star = all[starId]
    var invites by remember { mutableStateOf<List<StarInvite>?>(null) }
    LaunchedEffect(Unit) { doing.run({ account.stars.invites(starId) }) { invites = it } }
    if (star == null || !star.canInvite) return LaunchedEffect(Unit) { onBack() }
    InviteScreen(
        star, invites, account.myId, doing.busy, doing.error, onBack,
        { hours, uses -> doing.run({ account.stars.invite(starId, hours, uses) }) { invites = listOf(it) + invites.orEmpty(); onShare(account.stars.link(it)) } },
        { onShare(account.stars.link(it)) }, { gone -> doing.run({ account.stars.revoke(starId, gone) }) { invites = invites?.minus(gone) } },
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun InviteScreen(
    star: Star, invites: List<StarInvite>?, myId: String, busy: Boolean, error: String?, onBack: () -> Unit,
    onCreate: (hours: Int?, uses: Int?) -> Unit, onShare: (StarInvite) -> Unit, onRevoke: (StarInvite) -> Unit,
) {
    var hours by rememberSaveable { mutableStateOf<Int?>(null) }
    var uses by rememberSaveable { mutableStateOf<Int?>(null) }
    FormScreen("Пригласить в Звезду", onBack, "Создать ссылку", true, busy, error, { onCreate(hours, uses) }) {
        Hint("По ссылке человек вступит в Звезду «${star.name}». Отправить её можно в любом приложении.")
        Label("Сколько действует")
        FlowRow(Modifier.selectableGroup(), Arrangement.spacedBy(8.dp)) { TERMS.forEach { (title, value) -> Chip(title, hours == value) { hours = value } } }
        Label("Сколько человек могут вступить")
        FlowRow(Modifier.selectableGroup(), Arrangement.spacedBy(8.dp)) { USES.forEach { (title, value) -> Chip(title, uses == value) { uses = value } } }
        if (!invites.isNullOrEmpty()) {
            Label("Действующие ссылки")
            invites.forEach { invite ->
                Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(colors.surface).padding(start = 16.dp, top = 12.dp, end = 8.dp, bottom = 2.dp)) {
                    Text("…/invite/${invite.code}", Modifier.padding(end = 8.dp), fontSize = 15.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Hint("${invite.expiresAt?.let { "До ${Dates.ahead(it)}" } ?: "Без срока"}, ${if (invite.maxUses != null) "вступили ${invite.uses} из ${invite.maxUses}" else "вступили: ${invite.uses}"}")
                    Row {
                        LinkButton("Отправить", { onShare(invite) })
                        if (star.isAdmin || invite.createdBy == myId) LinkButton("Отозвать", { onRevoke(invite) }, enabled = !busy)
                    }
                }
            }
        }
    }
}

/** Что строим. */
data class NewPlace(val name: String = "", val announcement: Boolean = false, val kind: RoomKind = RoomKind.Meeting, val byInvite: Boolean = false, val floor: String? = null)

@Composable
fun NewPlaceRoute(account: Account, starId: String, room: Boolean, app: CoroutineScope, onBack: () -> Unit, onDone: (Channel) -> Unit) {
    val doing = rememberDoing(app)
    val stars = account.stars
    val all by stars.stars.collectAsStateWithLifecycle()
    val place by stars.place.collectAsStateWithLifecycle()
    val star = all[starId]
    var name by rememberSaveable { mutableStateOf("") }
    var announcement by rememberSaveable { mutableStateOf(false) }
    var kind by rememberSaveable { mutableStateOf(RoomKind.Meeting) }
    var byInvite by rememberSaveable { mutableStateOf(false) }
    var floor by rememberSaveable { mutableStateOf<String?>(null) }
    if (star == null || !star.canBuild) return LaunchedEffect(Unit) { onBack() }
    // Строим там, где стоим.
    val chosen = star.floors.firstOrNull { it.id == (floor ?: place.floors[starId]) } ?: star.floors.firstOrNull()
    val new = NewPlace(name, announcement, kind, byInvite, chosen?.id)
    NewPlaceScreen(star, room, new, doing.busy, doing.error, { name = it.name; announcement = it.announcement; kind = it.kind; byInvite = it.byInvite; floor = it.floor }, onBack) {
        doing.run({
            if (!room) stars.createSatellite(starId, name, announcement)
            else stars.createRoom(starId, name, kind.takeIf { star.isWork }, byInvite, chosen?.id?.takeIf { star.isWork })
        }) { made -> made.floorId?.let { stars.chooseFloor(starId, it) }; onDone(made) }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun NewPlaceScreen(star: Star, room: Boolean, new: NewPlace, busy: Boolean, error: String?, onChange: (NewPlace) -> Unit, onBack: () -> Unit, onCreate: () -> Unit) =
    FormScreen(if (!room) "Новый Спутник" else if (star.isWork) "Новая Комната" else "Новая Планета", onBack, "Создать", new.name.isNotBlank(), busy, error, onCreate) {
        Field(new.name, { onChange(new.copy(name = it.take(48))) }, "Название", keyboard = SENTENCES)
        if (!room) {
            Row(Modifier.fillMaxWidth().toggleable(new.announcement, role = Role.Switch) { onChange(new.copy(announcement = it)) }.heightIn(min = 56.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) { Text("Объявления", fontSize = 16.sp); Hint("Пишут только владелец и админы, остальные читают") }
                Switch(new.announcement, null)
            }
            return@FormScreen
        }
        if (star.isWork) {
            Label("Какая Комната")
            FlowRow(Modifier.selectableGroup(), Arrangement.spacedBy(8.dp)) { RoomKind.entries.forEach { Chip(it.label, new.kind == it) { onChange(new.copy(kind = it)) } } }
            if (star.floors.size > 1) {
                Label("Этаж")
                FlowRow(Modifier.selectableGroup(), Arrangement.spacedBy(8.dp)) { star.floors.forEach { f: Floor -> Chip(f.name, new.floor == f.id) { onChange(new.copy(floor = f.id)) } } }
            }
        }
        Label("Вход")
        FlowRow(Modifier.selectableGroup(), Arrangement.spacedBy(8.dp)) {
            Chip("Свободный", !new.byInvite) { onChange(new.copy(byInvite = false)) }
            Chip("По приглашениям", new.byInvite) { onChange(new.copy(byInvite = true)) }
        }
        Hint(if (!new.byInvite) "Заходит любой участник Звезды." else "${if (star.isWork) "В пустую Комнату" else "На пустую Планету"} заходит кто угодно и становится главным. Пока внутри кто-то есть, остальные стучатся.")
        Hint("Число мест и другие настройки можно поменять на сайте quazar-msg.ru.")
    }

private val RoomKind.label get() = when (this) {
    RoomKind.Coworking -> "Коворкинг"
    RoomKind.Meeting -> "Переговорная"
    RoomKind.Smoking -> "Курилка"
    RoomKind.Kitchen -> "Кухня"
    RoomKind.Custom -> "Другое"
}

internal val SENTENCES = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences)

@Composable
internal fun Label(text: String) = Text(text, Modifier.padding(top = 6.dp), colors.muted, fontSize = 14.sp, fontWeight = FontWeight.Medium)

/** Поля сверху, кнопка внизу над клавиатурой. */
@Composable
internal fun FormScreen(title: String, onBack: () -> Unit, button: String, ready: Boolean, busy: Boolean, error: String?, onDone: () -> Unit, content: @Composable ColumnScope.() -> Unit) = Column(Modifier.fillMaxSize().imePadding()) {
    TopBar(onBack, { Title(title) })
    Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 8.dp), Arrangement.spacedBy(12.dp), content = content)
    Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 20.dp, vertical = 12.dp), Arrangement.spacedBy(8.dp)) {
        if (error != null) Hint(error, color = colors.danger)
        MainButton(button, onDone, Modifier.fillMaxWidth(), enabled = ready, busy = busy)
    }
}
