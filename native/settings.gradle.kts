pluginManagement {
    repositories {
        // Только своё: остальное сразу ищем в Maven Central, без лишнего запроса.
        google { content { includeGroupByRegex("androidx.*|com\\.android.*|com\\.google\\.(android|firebase|gms|testing).*") } }
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositories {
        // Только своё: остальное сразу ищем в Maven Central, без лишнего запроса.
        google { content { includeGroupByRegex("androidx.*|com\\.android.*|com\\.google\\.(android|firebase|gms|testing).*") } }
        mavenCentral()
    }
}

rootProject.name = "quazar-native"
include(":core")
include(":android")
