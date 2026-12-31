package com.arcsmiths.vegapulse

import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.InputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.nio.ByteBuffer
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.ScheduledThreadPoolExecutor
import kotlin.concurrent.thread

internal data class Request(val method: String, val target: String, val headers: Map<String, String>, val body: String)
internal data class Response(
    val status: Int,
    val bytes: ByteArray = byteArrayOf(),
    val type: String = "application/json",
    val policy: String? = null
) {
    constructor(json: String) : this(200, json.toByteArray())
}

internal fun ByteArray.utf8(): String = Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(this)).toString()

private fun InputStream.request(): Request {
    var budget = 16384
    fun line(): String {
        val data = ByteArrayOutputStream()
        while (--budget > 0) {
            val byte = read()
            if (byte == 13) {
                require(read() == 10)
                return data.toString("US-ASCII")
            }
            require(byte in 32..126)
            data.write(byte)
        }
        error("Headers too large")
    }
    val parts = line().split(' ')
    require(parts.size == 3 && parts[2] in listOf("HTTP/1.0", "HTTP/1.1"))
    val headers = mutableMapOf<String, String>()
    while (true) {
        val header = line()
        if (header.isEmpty()) break
        val key = header.substringBefore(':').lowercase()
        require(':' in header && key.matches(Regex("[a-z0-9_-]+")))
        require(headers.put(key, header.substringAfter(':').trim()) == null)
    }
    require("transfer-encoding" !in headers && "expect" !in headers)
    val length = headers["content-length"] ?: "0"
    require(length.matches(Regex("[0-9]{1,5}")) && length.toInt() <= 8192)
    val body = ByteArray(length.toInt())
    var offset = 0
    while (offset < body.size) {
        val count = read(body, offset, body.size - offset)
        require(count > 0)
        offset += count
    }
    return Request(parts[0], parts[1], headers, body.utf8())
}

internal class HttpServer(host: String, port: Int, private val route: (Request) -> Response) : Closeable {
    private val clients = mutableSetOf<Socket>()
    private val workers = ThreadPoolExecutor(4, 4, 30, TimeUnit.SECONDS, ArrayBlockingQueue(16))
    private val socket = ServerSocket().apply {
        reuseAddress = port != 0
        try {
            bind(InetSocketAddress(host, port), 16)
        } catch (e: Exception) {
            close()
            throw e
        }
    }
    private val deadlines = ScheduledThreadPoolExecutor(1).apply { removeOnCancelPolicy = true }
    val port = socket.localPort
    private val listener = thread(name = "VegaPulse-$port", isDaemon = true) {
        while (!socket.isClosed) {
            val peer = try { socket.accept() } catch (_: SocketException) { continue }
            synchronized(clients) {
                if (socket.isClosed) return@synchronized peer.close()
                val deadline = deadlines.schedule({ peer.close() }, 8, TimeUnit.SECONDS)
                clients.add(peer)
                try {
                    workers.execute {
                        try {
                            peer.use { serve(it) }
                        } catch (_: java.io.IOException) {
                            peer.close()
                        } finally {
                            deadline.cancel(false)
                            synchronized(clients) { clients.remove(peer) }
                        }
                    }
                } catch (_: RejectedExecutionException) {
                    deadline.cancel(false)
                    clients.remove(peer)
                    peer.close()
                }
            }
        }
    }

    private fun serve(peer: Socket) {
        peer.soTimeout = 4000
        val response = try {
            route(peer.getInputStream().buffered().request())
        } catch (_: Exception) {
            Response(400)
        }
        val status = when (response.status) {
            200 -> "OK"
            401 -> "Unauthorized"
            403 -> "Forbidden"
            404 -> "Not Found"
            405 -> "Method Not Allowed"
            429 -> "Too Many Requests"
            else -> "Bad Request"
        }
        val headers = buildString {
            append("HTTP/1.1 " + response.status + " " + status + "\r\n")
            append("Connection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n")
            append("Referrer-Policy: no-referrer\r\nX-Frame-Options: SAMEORIGIN\r\n")
            response.policy?.let { append("Content-Security-Policy: " + it + "\r\n") }
            append("Content-Type: " + response.type + "\r\nContent-Length: " + response.bytes.size + "\r\n\r\n")
        }
        peer.getOutputStream().buffered().apply {
            write(headers.toByteArray())
            write(response.bytes)
            flush()
        }
    }

    override fun close() {
        socket.close()
        synchronized(clients) {
            deadlines.shutdownNow()
            workers.shutdownNow()
            clients.forEach { it.close() }
            clients.clear()
        }
        listener.join(500)
    }
}
