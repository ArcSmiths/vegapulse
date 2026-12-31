package com.arcsmiths.vegapulse

import java.io.Closeable
import java.io.IOException
import java.io.InputStream
import java.net.InetAddress
import java.net.Proxy
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.nio.charset.Charset
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.TimeUnit
import okhttp3.Call
import okhttp3.Callback
import okhttp3.CookieJar
import okhttp3.Dns
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request

internal fun publicAddress(ip: InetAddress): Boolean {
    if (ip.isAnyLocalAddress || ip.isLoopbackAddress || ip.isSiteLocalAddress ||
        ip.isLinkLocalAddress || ip.isMulticastAddress) return false
    val bytes = ip.address.map { it.toInt() and 255 }
    val (a, b) = bytes
    val c = bytes[2]
    if (bytes.size == 16) {
        val first = a * 256 + b
        val second = c * 256 + bytes[3]
        return first in 0x2000..0x3fff && first != 0x2002 &&
            !(first == 0x2001 && (second < 0x200 || second == 0xdb8)) &&
            !(first == 0x3fff && second < 0x1000)
    }
    return a in 1..223 && !(a == 100 && b in 64..127) &&
        !(a == 192 && ((b == 0 && c in listOf(0, 2)) || (b == 88 && c == 99))) &&
        !(a == 198 && (b in 18..19 || (b == 51 && c == 100))) &&
        !(a == 203 && b == 0 && c == 113)
}

internal fun publicHttps(value: String?): HttpUrl? {
    if (value == null || !value.startsWith("https://") || ' ' in value || value.toByteArray().size > 2048) return null
    val url = httpUri(value) ?: return null
    if (url.fragment != null) return null
    val host = url.host.removeSuffix(".")
    if (value.startsWith("https://[") && ':' !in host) return null
    if (':' in host || host.all { it.isDigit() || it == '.' }) {
        val literal = runCatching { InetAddress.getByName(host) }.getOrNull()
        if (literal == null || !publicAddress(literal)) return null
    } else if ('.' !in host || host.substringAfterLast('.') in listOf("localhost", "internal", "local", "lan", "home", "arpa", "onion")) return null
    return url
}

internal class PublicDns(private val resolver: Dns) : Dns {
    override fun lookup(hostname: String): List<InetAddress> {
        val ips = resolver.lookup(hostname)
        if (ips.isEmpty() || !ips.all(::publicAddress)) throw UnknownHostException("Non-public address")
        return ips
    }
}

internal class PublicRssFetcher(
    builder: OkHttpClient.Builder = OkHttpClient.Builder(),
    private val nowMs: () -> Long = { TimeUnit.NANOSECONDS.toMillis(System.nanoTime()) }
) : Closeable {
    private val client = builder
        .dns(PublicDns(Dns.SYSTEM))
        .proxy(Proxy.NO_PROXY)
        .cookieJar(CookieJar.NO_COOKIES)
        .followRedirects(false)
        .followSslRedirects(false)
        .retryOnConnectionFailure(false)
        .build()

    private sealed interface Hop {
        data class Redirect(val url: HttpUrl) : Hop
        data class Feed(val body: String) : Hop
    }

    private fun remaining(deadline: Long): Long {
        val ms = deadline - nowMs()
        if (ms <= 0) throw SocketTimeoutException("Feed request timed out")
        return ms
    }

    fun fetch(url: String): String {
        val deadline = nowMs() + 8000
        var current = requireNotNull(publicHttps(url))
        for (hop in 0..3) {
            val ms = remaining(deadline)
            val call = client.newBuilder()
                .connectTimeout(ms, TimeUnit.MILLISECONDS)
                .readTimeout(ms, TimeUnit.MILLISECONDS)
                .callTimeout(ms, TimeUnit.MILLISECONDS)
                .build().newCall(Request.Builder().url(current).build())
            val result = execute(call, deadline)
            remaining(deadline)
            when (result) {
                is Hop.Feed -> return result.body
                is Hop.Redirect -> current = result.url
            }
        }
        error("Redirect limit")
    }

    private fun execute(call: Call, deadline: Long): Hop {
        val results = ArrayBlockingQueue<Result<Hop>>(1)
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                results.add(Result.failure(e))
            }

            override fun onResponse(call: Call, response: okhttp3.Response) {
                results.add(runCatching {
                    response.use {
                        if (it.isRedirect) {
                            Hop.Redirect(redirect(it.request.url, requireNotNull(it.header("Location"))))
                        } else {
                            require(it.isSuccessful)
                            val body = requireNotNull(it.body)
                            Hop.Feed(readBody(body.byteStream(), body.contentType()?.charset(), call::cancel))
                        }
                    }
                })
            }
        })
        try {
            return results.poll(remaining(deadline), TimeUnit.MILLISECONDS)?.getOrThrow()
                ?: throw SocketTimeoutException("Feed request timed out")
        } catch (e: Exception) {
            call.cancel()
            throw e
        }
    }

    override fun close() {
        client.dispatcher.cancelAll()
        client.connectionPool.evictAll()
        client.dispatcher.executorService.shutdown()
    }

    companion object {
        internal const val LIMIT = 3 * 1024 * 1024
        private val xmlEncoding = Regex("""^\s*<\?xml\s+[^?]*?\bencoding\s*=\s*["']([\w.-]+)["']""", RegexOption.IGNORE_CASE)

        internal fun redirect(from: HttpUrl, location: String): HttpUrl {
            require(location.present() && '\\' !in location)
            val destination = when {
                location.startsWith("//") -> "https:$location"
                location.startsWith("https:", ignoreCase = true) -> location
                else -> requireNotNull(from.resolve(location)).toString()
            }
            return requireNotNull(publicHttps(destination))
        }

        internal fun readBody(
            input: InputStream,
            charset: Charset? = null,
            onLimit: () -> Unit = {}
        ): String {
            val bytes = ByteArray(LIMIT)
            var size = 0
            while (size < LIMIT) {
                val n = input.read(bytes, size, LIMIT - size)
                if (n < 0) break
                size += n
            }
            if (size == LIMIT) onLimit()
            val encoding = charset ?: xmlEncoding.find(String(bytes, 0, minOf(size, 512), Charsets.US_ASCII))
                ?.groupValues?.get(1)?.let { runCatching { Charset.forName(it) }.getOrNull() }
                ?: Charsets.UTF_8
            val length = if (size == LIMIT && encoding == Charsets.UTF_8) completeUtf8Length(bytes) else size
            return String(bytes, 0, length, encoding)
        }

        private fun completeUtf8Length(bytes: ByteArray): Int {
            for (index in bytes.lastIndex downTo bytes.size - 3) {
                val width = when (bytes[index].toInt() and 255) {
                    in 0x80..0xbf -> continue
                    in 0xc2..0xdf -> 2
                    in 0xe0..0xef -> 3
                    in 0xf0..0xf4 -> 4
                    else -> 1
                }
                return if (index + width > bytes.size) index else bytes.size
            }
            return bytes.size
        }
    }
}
