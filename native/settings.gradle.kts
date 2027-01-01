pluginManagement {
    repositories {
        // Только своё: остальное сразу ищем в Maven Central, без лишнего запроса.
        google { content { includeGroupByRegex("androidx.*|com\\.android.*|com\\.google\\.(android|firebase|gms|testing).*") } }
        // Зеркало Maven Central от Google: сам Central общим машинам GitHub порой отвечает 429.
        maven("https://maven-central.storage-download.googleapis.com/maven2/")
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositories {
        // Только своё: остальное сразу ищем в Maven Central, без лишнего запроса.
        google { content { includeGroupByRegex("androidx.*|com\\.android.*|com\\.google\\.(android|firebase|gms|testing).*") } }
        // Зеркало Maven Central от Google: сам Central общим машинам GitHub порой отвечает 429.
        maven("https://maven-central.storage-download.googleapis.com/maven2/")
        mavenCentral()
    }
}

rootProject.name = "quazar-native"
include(":core")
// Xcode собирает только ядро: Android SDK на таком Mac может не быть.
if (System.getenv("QUAZAR_APPLE") == null) include(":android")
