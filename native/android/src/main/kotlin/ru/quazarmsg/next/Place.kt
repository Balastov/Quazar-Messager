package ru.quazarmsg.next

/** Где пришло сообщение. Одно место — одна карточка в шторке; key — её метка и адрес для нажатия. */
sealed interface Place {
    val key: String

    data class Chat(val id: String) : Place { override val key get() = CHAT + id }

    /** Спутник или чат Комнаты, а с root — ветка в нём. */
    data class Star(val starId: String, val channelId: String, val root: String? = null) : Place {
        override val key get() = STAR + listOfNotNull(starId, channelId, root).joinToString("/")
    }

    /** «Кабинет» «Путеводной»: кто-то ждёт в Очереди. */
    data class Cabinet(val starId: String) : Place { override val key get() = CABINET + starId }

    companion object {
        private const val CHAT = "chat:"
        private const val STAR = "star:"
        private const val CABINET = "cabinet:"

        fun of(key: String?): Place? = when {
            key == null -> null
            key.startsWith(CHAT) -> Chat(key.removePrefix(CHAT))
            key.startsWith(CABINET) -> Cabinet(key.removePrefix(CABINET))
            key.startsWith(STAR) -> key.removePrefix(STAR).split('/').let { if (it.size < 2) null else Star(it[0], it[1], it.getOrNull(2)) }
            else -> null
        }

        /** Из данных уведомления (backend/app/core/fcm.py). Стук и приглашения в Комнату ведут просто в приложение. */
        fun of(data: (String) -> String?): Place? = if (data("queue") != null) data("starId")?.let(::Cabinet) else when (data("kind")) {
            "message" -> data("chatId")?.let(::Chat)
            "star", "inbox" -> data("starId")?.let { star -> data("channelId")?.let { Star(star, it, data("threadId")) } }
            else -> null
        }
    }
}
