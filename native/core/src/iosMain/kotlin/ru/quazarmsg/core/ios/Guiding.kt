package ru.quazarmsg.core.ios

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.flow.onStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import platform.Foundation.NSTimeZone
import platform.Foundation.localTimeZone
import ru.quazarmsg.core.chat.Markup
import ru.quazarmsg.core.guide.GuideDevice
import ru.quazarmsg.core.guide.GuidePerson
import ru.quazarmsg.core.guide.GuideRoom
import ru.quazarmsg.core.guide.GuideState
import ru.quazarmsg.core.guide.QueueDecision
import ru.quazarmsg.core.guide.QueueEntry
import ru.quazarmsg.core.guide.sameName
import ru.quazarmsg.core.guide.splitNames
import ru.quazarmsg.core.star.Channel
import ru.quazarmsg.core.star.Rewrite
import ru.quazarmsg.core.star.StargazerExchange
import ru.quazarmsg.core.chat.Block

/** Ученик и его первая Комната. */
data class Pupil(val person: GuidePerson, val room: GuideRoom)

/** «Кабинет» учителя: кто ждёт, ученики, ссылка. */
data class GuideNow(
    val starId: String, val state: GuideState, val link: String?,
    /** Комната этой Звезды, где учитель сейчас. */
    val here: String?,
    val pupils: List<Pupil>,
)

/** «Путеводная» глазами Swift. */
class GuideDesk internal constructor(private val talks: Talks) {
    private val account get() = talks.account
    private val guides get() = account.guides

    /** null — ещё не загрузили. Пока смотрят, следим за Очередью. */
    fun watch(starId: String, onEach: (GuideNow?) -> Unit): Watch {
        val now = combine(guides.all, account.rooms.now) { all, stay ->
            all[starId]?.let { state -> GuideNow(starId, state, state.code.takeIf { it.isNotEmpty() }?.let { guides.link(state) }, stay?.takeIf { it.starId == starId && it.guest == null }?.channelId, state.pupils().map { (who, room) -> Pupil(who, room) }) }
        }
        val shown = with(talks) { now.watch(onEach) }
        val following = Watch(talks.screens.launch { withContext(Dispatchers.Default) { guides.follow(starId) } })
        return Watch(talks.screens.launch { try { kotlinx.coroutines.awaitCancellation() } finally { shown.stop(); following.stop() } })
    }

    /** Кто-то новый встал в Очередь. */
    fun watchArrived(onEach: (String) -> Unit): Watch = Watch(talks.screens.launch { guides.arrived.collect { onEach(it.name) } })

    fun asking(state: GuideState, roomId: String): List<QueueEntry> = state.asking(roomId)
    fun names(text: String): List<String> = splitNames(text)
    fun alike(a: String, b: String): Boolean = sameName(a, b)

    /** done(Комната, в которую учителю пора перейти, или пусто; почему не вышло). */
    fun decide(starId: String, entry: QueueEntry, decision: QueueDecision, done: (String?, String?) -> Unit) = talks.ask(done) { guides.decide(starId, entry, decision).orEmpty() }
    fun dismissal(): QueueDecision = QueueDecision.No
    fun newcomer(): QueueDecision = QueueDecision.Pupil
    fun add(starId: String, names: List<String>, done: (GuideRoom?, String?) -> Unit) = talks.ask(done) { guides.add(starId, names) }
    fun addPerson(starId: String, roomId: String, name: String, history: Boolean, done: (Unit?, String?) -> Unit) = talks.ask(done) { guides.addPerson(starId, roomId, name, history) }
    fun rename(starId: String, person: GuidePerson, name: String, done: (Unit?, String?) -> Unit) = talks.ask(done) { guides.rename(starId, person, name) }
    fun remove(starId: String, roomId: String, person: GuidePerson, done: (Unit?, String?) -> Unit) = talks.ask(done) { guides.remove(starId, roomId, person) }
    fun unlink(starId: String, device: GuideDevice, done: (Unit?, String?) -> Unit) = talks.ask(done) { guides.unlink(starId, device) }
    fun replaceLink(starId: String, done: (Unit?, String?) -> Unit) = talks.ask(done) { guides.replaceLink(starId) }
    fun renameRoom(room: Channel, starId: String, name: String, done: (Unit?, String?) -> Unit) = talks.ask(done) { account.stars.rename(starId, room.id, name); Unit }
    fun deleteRoom(room: Channel, starId: String, done: (Unit?, String?) -> Unit) = talks.ask(done) { account.stars.delete(starId, room.id) }
}

/** Вопрос Звездочёту и ответ, размеченный для экрана. */
data class Insight(val exchange: StargazerExchange, val answer: List<Block>, val decisions: Map<Int, List<Block>>)

/** Звездочёт глазами Swift. */
class GazerDesk internal constructor(private val talks: Talks) {
    private val stars get() = talks.account.stars
    private val zone get() = NSTimeZone.localTimeZone.name

    private fun shown(all: List<StargazerExchange>) = all.map { one ->
        Insight(one, Markup.parse(one.result.answer), one.result.cards.withIndex().mapNotNull { (at, card) -> card.recap?.decisions?.takeIf { it.isNotEmpty() }?.let { at to Markup.parse(it) } }.toMap())
    }

    /** Пора перечитать историю: сразу, после новостей с других устройств и когда вернулась связь. */
    fun watch(starId: String, onEach: () -> Unit): Watch =
        Watch(talks.screens.launch { merge(stars.stargazerChanged.filter { it == starId }.map { }, talks.account.connected.filter { it }.map { }).onStart { emit(Unit) }.collect { onEach() } })
    fun history(starId: String, done: (List<Insight>?, String?) -> Unit) = talks.ask(done) { shown(stars.stargazerHistory(starId)) }
    fun ask(starId: String, question: String, done: (List<Insight>?, String?) -> Unit) = talks.ask(done) { stars.askStargazer(starId, question, zone); shown(stars.stargazerHistory(starId)) }
    fun rewrite(starId: String, id: String, how: Rewrite, done: (List<Insight>?, String?) -> Unit) = talks.ask(done) { stars.rewriteStargazer(starId, id, how, zone); shown(stars.stargazerHistory(starId)) }
    fun clear(starId: String, done: (Unit?, String?) -> Unit) = talks.ask(done) { stars.clearStargazer(starId) }
}
