package com.arcsmiths.vegapulse

import com.google.gson.JsonElement
import com.google.gson.JsonObject
import java.io.File
import java.io.FileOutputStream

internal val themes = setOf("classic", "kinetic", "vinyl", "hifi")
internal val presets = setOf("flat", "tv", "bass", "vocal", "night")
internal val servers = setOf("jellyfin", "subsonic", "plex", "audiobookshelf")
internal val providerKeys = mapOf(
    "jellyfin" to "jellyfin_auth", "subsonic" to "subsonic_auth",
    "apple" to "apple_auth", "radio" to "radio_prefs", "plex" to "plex_auth",
    "audiobookshelf" to "audiobookshelf_auth", "podcasts" to "podcasts_prefs"
)
internal fun available(id: String?, appstore: Boolean) =
    (id == "spotify" || id in providerKeys) && (!appstore || id !in listOf("spotify", "apple"))

class PrivateStorage(filesDir: File, private val appstoreEdition: Boolean) {
    private val dir = File(filesDir, "vegapulse")
    private fun file(key: String): File {
        require(key in providerKeys.values || key in listOf("active_provider", "ui_prefs", "spotify_auth"))
        require(!appstoreEdition || key !in listOf("apple_auth", "spotify_auth"))
        return File(dir, key)
    }

    @Synchronized fun save(key: String, raw: String) {
        val target = file(key)
        validate(key, raw)
        check(dir.isDirectory || dir.mkdirs())
        val temp = File.createTempFile("save-", ".tmp", dir)
        try {
            check(temp.setReadable(false, false) && temp.setWritable(false, false) &&
                temp.setReadable(true, true) && temp.setWritable(true, true))
            FileOutputStream(temp).use {
                it.write(raw.toByteArray())
                it.fd.sync()
            }
            check(temp.renameTo(target))
        } finally {
            temp.delete()
        }
    }

    @Synchronized fun load(key: String): String? {
        val target = file(key)
        if (!target.isFile || target.length() > 524288) return null
        return runCatching { target.readBytes().utf8().also { validate(key, it) } }.getOrNull()
    }

    @Synchronized fun clear(key: String) {
        val target = file(key)
        check(!target.exists() || target.delete())
    }

    private fun validate(key: String, raw: String) {
        if (key == "active_provider") return require(available(raw, appstoreEdition))
        val v = parseObject(raw)
        if (key != "subsonic_auth") require(!v.has("password"))
        if (key.removeSuffix("_auth") in servers) {
            require(httpUri(v.text("serverUrl"), server = true) != null)
            v.optional("username", "serverName")
        }
        when (key) {
            "jellyfin_auth" -> v.fields("accessToken", "userId", "deviceId")
            "subsonic_auth" -> v.fields("username", "password")
            "plex_auth" -> {
                v.fields("authToken", "clientId")
                v.optional("machineIdentifier")
            }
            "audiobookshelf_auth" -> {
                v.fields("token")
                v.optional("userId")
            }
            "spotify_auth" -> {
                v.fields("clientId", "accessToken", "refreshToken")
                require((v.number("expiresAt") ?: 0.0) > 0)
            }
            "apple_auth" -> {
                v.fields("developerToken", "musicUserToken")
                v.optional("storefront")
                require(!v.has("expiresAt") || (v.number("expiresAt") ?: 0.0) > 0)
            }
            "ui_prefs" -> {
                require(v.text("ambientTheme") in themes && v.text("eqPreset") in presets)
                require(v.number("crossfadeSeconds") in listOf(0.0, 3.0, 6.0))
                require(v.flag("replayGainEnabled") != null && v.flag("oledDimOnSleep") != null)
                require(v.number("playbackRate") in listOf(0.75, 1.0, 1.25, 1.5, 1.75, 2.0))
            }
            "radio_prefs" -> {
                v.favorites()
                v.entries("customStations").forEach {
                    val s = it.asJsonObject
                    s.fields("id", "name", "streamUrl")
                    require(httpUri(s.text("streamUrl")) != null && s.text("genre") != null)
                    s.optional("genre", "codec", "country", "favicon", "homepage")
                    require(!s.has("favicon") || publicHttps(s.text("favicon")) != null)
                    require(!s.has("homepage") || httpUri(s.text("homepage")) != null)
                    require(!s.has("bitrateKbps") || s.number("bitrateKbps") != null)
                    require(!s.has("isCustom") || s.flag("isCustom") != null)
                }
            }
            "podcasts_prefs" -> {
                if (v.has("favorites")) v.favorites()
                v.entries("feeds").forEach {
                    val feed = it.asJsonObject
                    feed.fields("id", "title", "url")
                    feed.optional("author", "artwork")
                    require(!feed.has("author") || feed.text("author").present())
                    require(publicHttps(feed.text("url")) != null)
                    require(!feed.has("artwork") || publicHttps(feed.text("artwork")) != null)
                }
                val progress = requireNotNull(v.getAsJsonObject("progress"))
                require(progress.size() <= 500)
                progress.entrySet().forEach { (id, item) ->
                    require(id.present() && id.length <= 2048)
                    for (field in listOf("positionMs", "durationMs", "updatedAt")) {
                        require((item.asJsonObject.number(field) ?: -1.0) >= 0)
                    }
                }
            }
            else -> error("Unknown key")
        }
    }
}

private fun JsonObject.fields(vararg names: String) {
    names.forEach {
        val value = requireNotNull(text(it))
        require(value.present() && value.length <= if (it.endsWith("Token")) 65536 else 2048)
    }
}

private fun JsonObject.optional(vararg names: String) {
    names.filter(::has).forEach {
        val value = requireNotNull(text(it))
        require(value.printable() && value.length <= 2048)
    }
}

private fun JsonObject.entries(name: String): Iterable<JsonElement> {
    val array = requireNotNull(getAsJsonArray(name))
    require(array.size() <= 200)
    return array
}

private fun JsonObject.favorites() {
    entries("favorites").forEach {
        val value = requireNotNull(it.stringOrNull())
        require(value.present() && value.length <= 2048)
    }
}
