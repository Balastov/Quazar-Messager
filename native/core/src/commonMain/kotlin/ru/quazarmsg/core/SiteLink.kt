package ru.quazarmsg.core

/** Ссылка на сайт Quazar, которую приложение открывает само. */
sealed interface SiteLink {
    /** Приглашение в Звезду. */
    data class Invite(val code: String) : SiteLink

    /** Ссылка учителя «Путеводной». */
    data class Visit(val code: String) : SiteLink

    companion object {
        private val PATH = Regex("/(invite|visit)/([A-Za-z0-9_-]{1,64})/?(?:[?#].*)?")

        /** null — ссылка чужая или экрана для неё нет: такие открывает браузер. */
        fun of(server: String, url: String): SiteLink? {
            if (!url.startsWith("$server/")) return null
            val (kind, code) = PATH.matchEntire(url.removePrefix(server))?.destructured ?: return null
            return if (kind == "invite") Invite(code) else Visit(code)
        }
    }
}
