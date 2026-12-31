package com.arcsmiths.vegapulse

import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonNull
import com.google.gson.JsonObject
import com.google.gson.JsonPrimitive
import com.google.gson.Strictness
import com.google.gson.stream.JsonReader
import com.google.gson.stream.JsonToken
import java.net.IDN
import java.security.MessageDigest
import java.security.SecureRandom
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

internal val random = SecureRandom()
internal fun secret() = ByteArray(16).also(random::nextBytes).joinToString("") {
    (it.toInt() and 255).toString(16).padStart(2, '0')
}

internal fun matchesSecret(expected: String, actual: String?) =
    actual != null && MessageDigest.isEqual(expected.toByteArray(), actual.toByteArray())

internal fun parseObject(text: String): JsonObject {
    require(text.length <= 524288 && text.toByteArray().size <= 524288)
    return JsonReader(text.reader()).use {
        it.strictness = Strictness.STRICT
        val result = it.element(0)
        require(result.isJsonObject && it.peek() == JsonToken.END_DOCUMENT)
        result.asJsonObject
    }
}

private fun JsonReader.element(depth: Int): JsonElement {
    require(depth <= 12)
    return when (peek()) {
        JsonToken.BEGIN_OBJECT -> {
            beginObject()
            val obj = JsonObject()
            while (hasNext()) {
                val name = nextName()
                require(!obj.has(name))
                obj.add(name, element(depth + 1))
            }
            endObject()
            obj
        }
        JsonToken.BEGIN_ARRAY -> {
            beginArray()
            val array = JsonArray()
            while (hasNext()) array.add(element(depth + 1))
            endArray()
            array
        }
        JsonToken.STRING -> JsonPrimitive(nextString())
        JsonToken.NUMBER -> {
            val number = nextString()
            require(number.toDouble().isFinite())
            JsonPrimitive(number.toLongOrNull() ?: number.toDouble())
        }
        JsonToken.BOOLEAN -> JsonPrimitive(nextBoolean())
        JsonToken.NULL -> { nextNull(); JsonNull.INSTANCE }
        else -> error("Invalid JSON")
    }
}

internal fun JsonElement?.stringOrNull() =
    this?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

internal fun JsonObject.text(key: String) = get(key).stringOrNull()
internal fun JsonObject.number(key: String) =
    get(key)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asDouble
internal fun JsonObject.flag(key: String) =
    get(key)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isBoolean }?.asBoolean
internal fun String.printable() = none { it < ' ' || it == '\u007f' }
internal fun String?.present() = !isNullOrBlank() && printable()
internal fun JsonObject.only(vararg keys: String) = keySet().all { it in keys }

private val httpAuthority = Regex("""^(?i:https?)://(\[[a-fA-F0-9:.]+]|[a-zA-Z0-9_.-]+)(?::[0-9]{1,5})?(?=[/?#]|$)""")
private val numericLabel = Regex("[0-9]+|0x[0-9a-f]*")

internal fun httpUri(value: String?, server: Boolean = false): HttpUrl? {
    if (value.isNullOrBlank() || value.length > 8192 || !value.printable() || '\\' in value) return null
    if (!httpAuthority.containsMatchIn(value)) return null
    val url = value.toHttpUrlOrNull() ?: return null
    if (server && (!value.startsWith(url.scheme) || ' ' in value || url.query != null || url.fragment != null)) return null
    val host = url.host
    if (':' in host) return url
    if (host.length > 254) return null
    val labels = host.removeSuffix(".").split('.')
    if (numericLabel.matches(labels.last())) {
        if (labels.size != 4 || host.endsWith('.') || labels.any {
                it.toIntOrNull() !in 0..255 || it.toInt().toString() != it
            }) return null
    }
    if (labels.any { it.length !in 1..63 || (it.startsWith("xn--") && IDN.toUnicode(it, IDN.ALLOW_UNASSIGNED) == it) }) return null
    return url
}
