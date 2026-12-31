package com.arcsmiths.vegapulse

import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.net.Socket
import java.nio.file.Files

internal data class Reply(val code: Int, val headers: String, val body: String)

internal fun request(port: Int, target: String, data: String? = null, token: String? = null,
                     bytes: ByteArray? = data?.toByteArray(), extra: String = ""): Reply {
    return Socket("127.0.0.1", port).use { socket ->
        socket.soTimeout = 5000
        val headers = buildString {
            append(if (bytes == null) "GET " else "POST ")
            append(target + " HTTP/1.1\r\nHost: 127.0.0.1:" + port + "\r\n" + extra)
            if (token != null) append("Authorization: Bearer " + token + "\r\n")
            if (bytes != null) append("Content-Type: application/json\r\nContent-Length: " + bytes.size + "\r\n")
            append("\r\n")
        }
        socket.getOutputStream().buffered().apply {
            write(headers.toByteArray())
            if (bytes != null) write(bytes)
            flush()
        }
        val input = socket.getInputStream().buffered()
        val head = buildString {
            while (!endsWith("\r\n\r\n")) {
                val byte = input.read()
                check(byte != -1 && length < 16384) { "Incomplete HTTP response for $target" }
                append(byte.toChar())
            }
        }
        val size = head.substringAfter("Content-Length: ").substringBefore("\r\n").toInt()
        val body = input.readNBytes(size)
        assertEquals(size, body.size)
        Reply(head.split(" ")[1].toInt(), head, body.utf8())
    }
}

class LocalWebServerTest {
    @get:Rule val temp = TemporaryFolder()
    private lateinit var root: File
    private lateinit var server: LocalWebServer
    private var port = 0

    @Before fun start() {
        root = temp.newFolder()
        File(root, "index.html").writeText("VegaPulse")
        File(root, "spotify-embed.html").writeText("embed")
        server = LocalWebServer(root, true, 0)
        port = server.start()
    }
    @After fun stop() = server.stop()

    @Test fun traversalAndAliases() {
        val outside = temp.newFile("secret.js").apply { writeText("outside") }
        Files.createSymbolicLink(File(root, "alias.js").toPath(), outside.toPath())
        for (path in listOf("/../secret.js", "/%2e%2e/secret.js", "/%252e%252e/secret.js", "//index.html",
            "/a//b", "/./index.html", "/%00", "/a%2fb", "/\\secret", "/alias.js", "/a\u0000b")) {
            assertTrue(path, request(port, path).code in 400..499)
        }
    }

    @Test fun exactEmbedPathAndEdition() {
        assertEquals(404, request(port, "/spotify-embed.html").code)
        server.stop()
        server = LocalWebServer(root, false, 0)
        port = server.start()
        assertEquals("embed", request(port, "/spotify-embed.html").body)
        for (path in listOf("/spotify-embed.html?v=1", "/assets/spotify-embed.html", "/%73potify-embed.html")) {
            assertTrue(request(port, path).code in 400..499)
        }
    }

    @Test fun routingAndMime() {
        assertEquals(port, server.start())
        for (route in listOf("/", "/library/playlists", "/queue?track=abc")) {
            assertEquals("VegaPulse", request(port, route).body)
        }
        val health = parseObject(request(port, "/api/health").body)
        assertEquals(true, health.flag("ok"))
        assertEquals("vegapulse-fireos", health.text("app"))
        assertEquals(405, request(port, "/", "{}").code)
        assertEquals(404, request(port, "/missing.js").code)
        for ((ext, type) in mapOf("html" to "text/html", "js" to "application/javascript", "css" to "text/css",
            "json" to "application/json", "png" to "image/png", "svg" to "image/svg+xml", "webp" to "image/webp",
            "jpg" to "image/jpeg", "jpeg" to "image/jpeg", "woff2" to "font/woff2", "wasm" to "application/wasm")) {
            File(root, "test.$ext").writeText("ok")
            val result = request(port, "/test.$ext")
            assertEquals(200, result.code)
            assertTrue(result.headers.contains("Content-Type: $type\r\n"))
        }
    }

    @Test fun stopClosesPendingConnections() {
        Socket("127.0.0.1", port).use {
            it.soTimeout = 2000
            server.stop()
            assertTrue(runCatching { it.getInputStream().read() }.getOrDefault(-1) == -1)
        }
        assertThrows(java.io.IOException::class.java) { Socket("127.0.0.1", port).close() }
    }
}
