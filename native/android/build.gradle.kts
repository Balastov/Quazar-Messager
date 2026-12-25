plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.compose.compiler)
}

// Номер сборки растёт в CI: новая тестовая сборка встаёт поверх прежней.
val build = System.getenv("QUAZAR_BUILD")?.toInt() ?: 1
val keystore = System.getenv("ANDROID_KEYSTORE_FILE")

android {
    namespace = "ru.quazarmsg.next"
    compileSdk { version = release(37) { minorApiLevel = 2 } }

    defaultConfig {
        // Отдельное приложение рядом с нынешним Quazar, пока не заменит его.
        applicationId = "ru.quazarmsg.app.next"
        minSdk = 26
        targetSdk = 36
        versionCode = build
        // Сервер по номеру решает, что умеет клиент (backend/app/core/fcm.py): у нативного — четвёрка.
        versionName = "4.0.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("String", "SERVER", "\"https://quazar-msg.ru\"")
        androidResources.localeFilters += "ru"
    }

    signingConfigs {
        if (keystore != null) create("release") {
            storeFile = file(keystore)
            storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
            keyAlias = System.getenv("ANDROID_KEY_ALIAS")
            keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
        }
    }

    buildTypes {
        debug {
            // Проверка на своём сервере: QUAZAR_SERVER=http://10.0.2.2:8000 (так эмулятор видит компьютер).
            System.getenv("QUAZAR_SERVER")?.let { buildConfigField("String", "SERVER", "\"$it\"") }
        }
        release {
            // Пока сборка тестовая, раздаём ровно тот код, который проверен на эмуляторе. Сжатие R8 включим
            // вместе с его проверкой, перед заменой нынешнего приложения.
            isMinifyEnabled = false
            // WebRTC — это по 12 МБ на каждый вид процессора. Телефонов на x86 не осталось, для эмулятора есть debug.
            ndk.abiFilters += listOf("arm64-v8a", "armeabi-v7a")
            signingConfig = signingConfigs.findByName("release")
        }
    }

    // Один и тот же сценарий идёт на эмуляторе и, для быстрой отладки, на компьютере (Robolectric).
    sourceSets {
        listOf("test", "androidTest").forEach { getByName(it).resources.directories += "src/sharedTest/resources" }
        getByName("test").kotlin.directories += listOf("src/sharedTest/kotlin", "../core/src/testSupport/kotlin")
        getByName("androidTest").kotlin.directories += listOf("src/sharedTest/kotlin", "../core/src/testSupport/kotlin")
    }

    buildFeatures { compose = true; buildConfig = true }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    packaging.resources.excludes += setOf("META-INF/{AL2.0,LGPL2.1}", "META-INF/INDEX.LIST", "META-INF/versions/9/OSGI-INF/MANIFEST.MF")
    testOptions.unitTests {
        isIncludeAndroidResources = true
        // Снимки экранов пишутся всегда: их смотрят глазами, с образцом не сравниваем.
        all { it.systemProperty("roborazzi.test.record", "true") }
    }
}

dependencies {
    implementation(project(":core"))
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.foundation)
    implementation(libs.compose.material3)
    implementation(libs.androidx.core)
    implementation(libs.androidx.splashscreen)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.process)
    implementation(libs.androidx.lifecycle.compose)
    implementation(libs.androidx.lifecycle.viewmodel)
    implementation(libs.androidx.browser)
    implementation(libs.androidx.exifinterface)
    implementation(libs.androidx.camera.camera2)
    implementation(libs.androidx.camera.lifecycle)
    implementation(libs.androidx.camera.video)
    implementation(libs.androidx.camera.view)
    implementation(libs.zxing)
    implementation(libs.androidx.credentials)
    // До Android 14 ключи доступа хранят сервисы Google.
    implementation(libs.androidx.credentials.play)
    implementation(libs.lottie.compose)
    // Комнаты Звёзд. Внутри — сборка WebRTC, на ней же и личные звонки: вторая прибавила бы к APK 25 МБ.
    // Звуком управляет CallAudio, поэтому audioswitch (он лежит только на JitPack) не нужен.
    implementation(libs.livekit) { exclude(group = "com.github.davidliu", module = "audioswitch") }
    implementation(libs.firebase.messaging)

    testImplementation(platform(libs.compose.bom))
    testImplementation(libs.junit)
    testImplementation(libs.coroutines.test)
    testImplementation(libs.robolectric)
    testImplementation(libs.androidx.test.junit)
    testImplementation(libs.roborazzi)
    testImplementation(libs.compose.ui.test.junit4)
    debugImplementation(libs.compose.ui.test.manifest)

    androidTestImplementation(platform(libs.compose.bom))
    androidTestImplementation(libs.compose.ui.test.junit4)
    androidTestImplementation(libs.androidx.test.junit)
    androidTestImplementation(libs.androidx.test.runner)
}
