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

    /** Тема из прежнего приложения, если здесь ещё не выбирали. Там их больше, поэтому берём только светлую или тёмную. */
    fun inherit(mode: String?) {
        if (prefs.contains("theme")) return
        when (mode) { "dark" -> choose(ThemeChoice.Dark); "light" -> choose(ThemeChoice.Light) }
    }

    fun choose(choice: ThemeChoice) {
        prefs.edit().putString("theme", choice.name).apply()
        _theme.value = choice
    }
}
