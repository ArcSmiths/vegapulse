package com.arcsmiths.vegapulse

import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.LinkedBlockingQueue

class CompanionLanServerTest {
    private var time = 1000L
    private val commands = LinkedBlockingQueue<String>()
    private val server = CompanionLanServer(true, 0, { time }) { commands.add(it.toString()) }
    private val info by lazy { server.start() }
    private val auth = "/api/companion/auth"
    private val command = "/api/companion/command"
    private val state = "/api/companion/state"
    private fun login(pin: String = info.pin) = request(info.port, auth, """{"pin":"$pin"}""")
    private fun token() = requireNotNull(parseObject(login().body).text("token"))
    @After fun close() = server.stop()

    @Test fun pageAndLifecycle() {
        assertNull(server.pairing)
        val page = request(info.port, "/")
        assertEquals(200, page.code)
        assertTrue(page.headers.contains("Content-Security-Policy: default-src 'none'"))
        assertTrue(page.headers.contains("frame-ancestors 'none'"))
        assertFalse(page.body.contains("innerHTML"))
        assertFalse(page.body.contains("password"))
        assertFalse(page.body.contains("spotify"))
        assertEquals(403, request(info.port, "/", extra = "Origin: https://bad.test\r\n").code)
        val first = token()
        time += 600000L
        assertEquals(401, login().code)
        assertEquals(200, request(info.port, state, token = first).code)
        time += 1799999L
        server.checkIdle()
        assertNotNull(server.pairing)
        time++
        server.checkIdle()
        assertNull(server.pairing)
        val fresh = server.start()
        assertEquals(401, request(fresh.port, state, token = first).code)
    }

    @Test fun rotatingPinPreservesOnlySanitizedPlaybackAndRevokesSessions() {
        val previous = token()
        server.updateState(parseObject("""{"title":"Current","paused":true,"bridgeToken":"secret"}"""))
        server.stop()
        val fresh = server.start()
        assertEquals(401, request(fresh.port, state, token = previous).code)
        val login = request(fresh.port, auth, """{"pin":"${fresh.pin}"}""")
        val current = requireNotNull(parseObject(login.body).text("token"))
        val snapshot = request(fresh.port, state, token = current)
        assertEquals(200, snapshot.code)
        assertEquals(parseObject("""{"title":"Current","paused":true}"""), parseObject(snapshot.body))
    }

    @Test fun remoteProviderOptionsMatchBuildFlavor() {
        val html = remotePage(false).bytes.decodeToString()
        for (name in listOf("Spotify", "Apple Music")) {
            assertEquals(!BuildConfig.APPSTORE_EDITION, html.contains(name))
            assertFalse(remotePage(true).bytes.decodeToString().contains(name))
        }
    }

    @Test fun lockout() {
        assertTrue(info.pin.matches(Regex("[0-9]{6}")))
        val wrong = if (info.pin == "000000") "111111" else "000000"
        repeat(4) { assertEquals(401, login(wrong).code) }
        assertEquals(429, login(wrong).code)
        assertEquals(429, login().code)
    }

    @Test fun bearerAndSanitizedState() {
        val tokens = List(5) { token() }
        assertEquals(5, tokens.toSet().size)
        assertTrue(tokens.all { it.matches(Regex("[0-9a-f]{32}")) })
        assertEquals(401, request(info.port, state).code)
        assertEquals(401, request(info.port, state, token = tokens.first()).code)
        assertEquals(401, request(info.port, command, "{}", "fake").code)
        server.updateState(parseObject("""{"title":"Current","artist":"Band","bridgeToken":"secret","auth":{"password":"secret"},"album":"https://bad.test/?token=secret"}"""))
        for (valid in tokens.drop(1)) {
            val response = request(info.port, state, token = valid)
            assertEquals(200, response.code)
            assertFalse(response.body.contains("secret"))
            assertEquals("Current", parseObject(response.body).text("title"))
            assertTrue(response.body.toByteArray().size <= 32768)
        }
    }

    @Test fun commandsAndEdition() {
        val valid = token()
        val accepted = listOf(
            """{"type":"toggle_play"}""", """{"type":"next"}""", """{"type":"prev"}""",
            """{"type":"seek","positionMs":123}""", """{"type":"volume","volume":0.5}""",
            """{"type":"switch_provider","provider":"radio"}""", """{"type":"ambient_theme","theme":"vinyl"}""",
            """{"type":"sleep_timer","mode":"end_of_track"}""", """{"type":"eq_preset","preset":"tv"}""",
            """{"type":"play_radio_url","url":"http://example.com/a"}""",
            """{"type":"play_podcast_rss","url":"https://example.com/rss"}""",
            """{"type":"setup_server_url","provider":"jellyfin","serverUrl":"http://192.168.1.2"}"""
        )
        for (raw in accepted) {
            assertEquals(raw, 200, request(info.port, command, raw, valid).code)
            assertEquals(parseObject(raw), parseObject(commands.remove()))
        }
        val full = CompanionLanServer(false, 0)
        try {
            val pair = full.start()
            val fullToken = parseObject(request(pair.port, auth, """{"pin":"${pair.pin}"}""").body).text("token")
            for (id in listOf("spotify", "apple")) {
                val raw = """{"type":"switch_provider","provider":"$id"}"""
                assertEquals(400, request(info.port, command, raw, valid).code)
                assertEquals(200, request(pair.port, command, raw, fullToken).code)
            }
        } finally { full.stop() }
    }

    @Test fun invalidAndAmbiguousInput() {
        val valid = token()
        val forbidden = listOf("password", "\\u0070assword", "token", "accessToken", "authToken").map {
            """{"type":"setup_server_url","provider":"plex","serverUrl":"http://nas","$it":"secret"}"""
        }
        for (raw in forbidden + listOf(
            """{"type":"danger"}""", """{"type":"next","\u0074ype":"prev"}""",
            """{"type":"seek","positionMs":0.4}""", """{"type":"volume","volume":1.1}""",
            """{"type":"play_podcast_rss","url":"https://127.0.0.1"}""",
            """{"type":"next","payload":{"token":"bad"}}""", """{"type":"prev"}{}""",
            """{"type":"prev",}""", """{"type":"next","nested":""" + "[".repeat(2000) + "]".repeat(2000) + "}"
        )) assertEquals(raw, 400, request(info.port, command, raw, valid).code)
        val invalid = """{"type":"play_radio_url","url":"https://example.com","name":"""".toByteArray() +
            byteArrayOf(0xc0.toByte(), 0x80.toByte()) + "\"}".toByteArray()
        assertEquals(400, request(info.port, command, token = valid, bytes = invalid).code)
        assertTrue(commands.isEmpty())
    }
}
