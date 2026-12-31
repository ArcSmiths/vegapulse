package com.arcsmiths.vegapulse

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermissions

class PrivateStorageTest {
    @get:Rule val temp = TemporaryFolder()
    private val store by lazy { PrivateStorage(temp.root, true) }
    private val jelly = """{"serverUrl":"http://192.168.1.1:8096","accessToken":"test","userId":"u","deviceId":"d"}"""
    private val plex = """{"serverUrl":"https://xn--bcher-kva.example:443/path","authToken":"test","clientId":"c"}"""
    private val books = """{"serverUrl":"http://[::1]:8080","token":"test"}"""

    @Test fun roundTrip() {
        store.save("jellyfin_auth", jelly)
        val file = File(temp.root, "vegapulse/jellyfin_auth")
        assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(file.toPath())))
        val updated = jelly.replace("test", "new")
        store.save("jellyfin_auth", updated)
        assertThrows(Exception::class.java) { store.save("jellyfin_auth", "{}") }
        assertEquals(updated, PrivateStorage(temp.root, true).load("jellyfin_auth"))
        assertEquals(1, requireNotNull(file.parentFile?.listFiles()).size)
        file.writeText("bad")
        assertNull(store.load("jellyfin_auth"))
        store.clear("jellyfin_auth")
        assertFalse(file.exists())
        assertThrows(Exception::class.java) { store.clear("../secret") }
    }

    @Test fun rejectedPasswordsAndDuplicateKeys() {
        for ((key, json) in mapOf("jellyfin_auth" to jelly, "plex_auth" to plex, "audiobookshelf_auth" to books)) {
            store.save(key, json)
            for (field in listOf("password", "\\u0070assword", "server\\u0055rl")) {
                assertThrows(Exception::class.java) { store.save(key, json.dropLast(1) + ""","$field":"bad"}""") }
            }
            assertEquals(json, store.load(key))
        }
        store.save("subsonic_auth", """{"serverUrl":"http://nas","password":"ok","username":"me"}""")
    }

    @Test fun invalidUrls() {
        for (url in listOf("file:///tmp", "http://", "http://user@host", "https://host?key", "https://host#x",
            "https://host:0", "https://host:65536", "https://host:", "https://bad..host", "http://xn--a.test",
            "https://é.com", "http://0x7f000001", "http://127.1", "http://010.0.0.1", "http://[:::1]")) {
            assertThrows(url, Exception::class.java) { store.save("jellyfin_auth", jelly.replace("http://192.168.1.1:8096", url)) }
        }
    }

    @Test fun preferencesAndEdition() {
        val full = PrivateStorage(temp.root, false)
        for ((key, raw) in mapOf("spotify_auth" to """{"accessToken":"a","refreshToken":"r","clientId":"c","expiresAt":10}""",
            "apple_auth" to """{"developerToken":"d","musicUserToken":"m"}""", "active_provider" to "apple")) {
            full.save(key, raw)
            assertEquals(raw, full.load(key))
            assertThrows(Exception::class.java) { store.save(key, raw) }
        }
        assertNull(store.load("active_provider"))
        assertThrows(Exception::class.java) { store.load("spotify_auth") }
        store.save("active_provider", "radio")
        store.save("radio_prefs", """{"favorites":["abc"],"customStations":[]}""")
        val prefs = """{"ambientTheme":"vinyl","eqPreset":"flat","crossfadeSeconds":3,"replayGainEnabled":true,"oledDimOnSleep":false,"playbackRate":1.25}"""
        store.save("ui_prefs", prefs)
        assertThrows(Exception::class.java) { store.save("ui_prefs", prefs.replace("vinyl", "bad")) }
        val podcasts = """{"feeds":[{"id":"id","url":"https://foo.test/rss","title":"Show"}],"progress":{"ep":{"positionMs":4,"durationMs":10,"updatedAt":1000}}}"""
        store.save("podcasts_prefs", podcasts)
        assertThrows(Exception::class.java) { store.save("podcasts_prefs", podcasts.replace("https:", "file:")) }
    }
}
