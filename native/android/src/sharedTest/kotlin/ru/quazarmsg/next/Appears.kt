package ru.quazarmsg.next

import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.junit4.ComposeTestRule

/**
 * Дождаться появления на экране. waitUntilAtLeastOneExists падает, если окна нет вовсе, а между двумя окнами так и бывает:
 * звонок уже закрылся, чаты ещё не открылись. Это не ошибка, а повод подождать ещё.
 */
fun ComposeTestRule.appears(what: SemanticsMatcher, limit: Long) = waitUntil("на экране: ${what.description}", limit) {
    try { onAllNodes(what).fetchSemanticsNodes().isNotEmpty() } catch (_: IllegalStateException) { false }
}

/** Дождаться, пока исчезнет: то есть окно есть, а этого в нём уже нет. */
fun ComposeTestRule.vanishes(what: SemanticsMatcher, limit: Long) = waitUntil("исчезло: ${what.description}", limit) {
    try { onAllNodes(what).fetchSemanticsNodes().isEmpty() } catch (_: IllegalStateException) { false }
}
