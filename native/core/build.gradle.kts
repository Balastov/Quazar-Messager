import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.kotlin.multiplatform)
    alias(libs.plugins.kotlin.serialization)
}

// Общее ядро клиентов Quazar: шифрование, API, события, состояние переписки. Без Android и без интерфейса.
// Android берёт вариант jvm, iPhone и iPad — библиотеку QuazarCore (её собирает Xcode, см. native/ios). Код в commonMain
// от системы не зависит, платформенное (случайность, AES, хранилище) передаётся через интерфейсы.
kotlin {
    jvm {
        compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
    }
    // Телефон и симулятор на Mac с Apple silicon. Собрать библиотеку можно только на Mac.
    listOf(iosArm64(), iosSimulatorArm64()).forEach {
        it.binaries.framework { baseName = "QuazarCore"; isStatic = true; binaryOption("bundleId", "ru.quazarmsg.core") }
    }
    sourceSets {
        commonMain.dependencies {
            api(libs.coroutines.core)
            api(libs.serialization.json)
            api(libs.ktor.client.core)
            implementation(libs.ktor.client.websockets)
        }
        jvmMain.dependencies { implementation(libs.ktor.client.okhttp) }
        iosMain.dependencies { implementation(libs.ktor.client.darwin) }
        jvmTest { kotlin.srcDir("src/testSupport/kotlin") }
        commonTest.dependencies {
            implementation(kotlin("test"))
            implementation(libs.coroutines.test)
        }
    }
}

tasks.withType<Test>().configureEach {
    // Проверка на живом сервере (LiveServerTest) идёт, только если задан его адрес.
    System.getenv("QUAZAR_TEST_SERVER")?.let { environment("QUAZAR_TEST_SERVER", it) }
    testLogging { events("failed", "skipped"); exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
}
