package ru.quazarmsg.next

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

enum class ThemeChoice(val title: String) { System("Как в системе"), Dark("Квазар, тёмная"), Light("Пульсар, светлая") }

/** Тема — своя на каждом устройстве. */
class Appearance(context: Context) {
    private val prefs = context.getSharedPreferences("appearance", Context.MODE_PRIVATE)
    private val _theme = MutableStateFlow(ThemeChoice.entries.firstOrNull { it.name == prefs.getString("theme", null) } ?: ThemeChoice.System)
    val theme: StateFlow<ThemeChoice> = _theme

    fun choose(choice: ThemeChoice) {
        prefs.edit().putString("theme", choice.name).apply()
        _theme.value = choice
    }
}
