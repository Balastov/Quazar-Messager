package ru.quazarmsg.core

import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.engine.okhttp.OkHttp

/** Сеть на JVM и Android — OkHttp. */
fun okHttpEngine(): HttpClientEngine = OkHttp.create()
