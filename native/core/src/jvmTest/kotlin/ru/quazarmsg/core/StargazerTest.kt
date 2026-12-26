package ru.quazarmsg.core

import ru.quazarmsg.core.api.QuazarJson
import ru.quazarmsg.core.star.StargazerExchange
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class StargazerTest {
    /** Ответы так отдаёт сервер (backend/app/core/stargazer_facts.py): у карточек разных видов свои поля. */
    @Test fun history() {
        val items = QuazarJson.decodeFromString<List<StargazerExchange>>("""[{"id":"q","question":"Что решили?","created_at":"2026-12-26T10:00:00+00:00","result":{"answer":"Начинаем [1]",
            "sources":[{"number":1,"kind":"recap","channel_id":"r","title":"Переговорная","source_id":"b","message_id":null,"thread_id":null,"date":"2026-12-25T10:00:00+00:00"}],
            "cards":[
                {"type":"meeting","title":"Планёрка","room":"Переговорная","channel_id":"r","message_id":null,"recording_id":null,"room_recap_id":"b","started_at":"2026-12-25T10:00:00+00:00","minutes":null,
                 "participants":["Вера"],"participants_source":"booking","recap":{"title":"Планёрка","decisions":"Начинаем","actions":[{"title":"Отчёт","assignee":null,"due_on":null}]},"transcript":false,"others":[]},
                {"type":"visits","room":"Все комнаты","since":"2026-12-25","until":"2026-12-25","people":[{"name":"Пётр (гость)","guest":true,"visits":1,"minutes":5,"first_at":"2026-12-25T10:00:00+00:00","last_at":null,"now":true,"rooms":[]}]},
                {"type":"recordings","since":null,"until":null,"more":false,"items":[{"id":"x","title":"Запись","room":"Кухня","channel_id":"k","message_id":"m","started_at":"2026-12-25T10:00:00+00:00","minutes":50,"participants":[],"recap":true,"transcript":true,"files_deleted":false}]},
                {"type":"members","since":null,"until":null,"count":1,"total":5,"items":[{"name":"Вера","joined_at":"2026-12-25T10:00:00+00:00","role":"member"}]},
                {"type":"notice","text":"Нет доступа"},{"type":"новая карточка"}]}}]""")
        val (meeting, visits, recordings, members, notice) = items.single().result.cards
        assertNull(items.single().result.sources.single().messageId)
        assertEquals("Отчёт", meeting.recap!!.actions.single().title)
        assertTrue(visits.people.single().now)
        assertEquals("m" to 50, recordings.items.single().run { messageId to minutes })
        assertEquals(Triple(1, 5, "Вера"), Triple(members.count, members.total, members.items.single().name))
        assertEquals("Нет доступа", notice.text)
    }
}
