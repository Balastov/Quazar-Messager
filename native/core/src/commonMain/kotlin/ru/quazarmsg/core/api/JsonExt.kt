package ru.quazarmsg.core.api

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

internal fun JsonObject.string(name: String): String? = (get(name) as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content
internal fun JsonObject.strings(name: String): List<String> = (get(name) as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content } ?: emptyList()
