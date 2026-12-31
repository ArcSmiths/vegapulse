package com.arcsmiths.vegapulse

import java.net.InetAddress
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import okhttp3.Dns
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test

class PublicRssFetcherTest {
    @Test fun rejectsPrivateAndUnsafeUrls() {
        for (host in listOf("localhost", "localhost.", "test.local", "test.internal", "test.localhost", "nas",
            "127.0.0.1", "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.2", "169.254.1.1",
            "0.0.0.0", "100.64.0.1", "100.127.255.255", "224.1.1.1", "255.255.255.255", "[::1]", "[::]",
            "[fc00::1]", "[fd00::1]", "[fe80::1]", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "user@feeds.test",
            "127.1", "2130706433", "0x7f000001", "foo.local.")) {
            assertNull(host, publicHttps("https://$host/feed"))
        }
        assertNull(publicHttps("http://feeds.test/rss"))
        assertNotNull(publicHttps("https://feeds.test/rss?query=1"))
        assertNotNull(publicHttps("https://[2606:4700:4700::1111]/feed"))
    }

    @Test fun redirectsRevalidateAndDnsRejectsMixedAnswers() {
        val base = "https://feeds.test/rss".toHttpUrl()
        assertEquals("https://feeds.test/show".toHttpUrl(), PublicRssFetcher.redirect(base, "/show"))
        for (dest in listOf("//127.0.0.1/secret", "http://public.example", "https://host.local", "//user@test.example/")) {
            assertThrows(Exception::class.java) { PublicRssFetcher.redirect(base, dest) }
        }
        val dns = PublicDns(object : Dns {
            override fun lookup(hostname: String) = listOf(InetAddress.getByName("8.8.8.8"), InetAddress.getByName("10.2.3.4"))
        })
        assertThrows(UnknownHostException::class.java) { dns.lookup("feeds.test") }
    }

    @Test fun stopsAtThreeMiBWithoutReadingPastThePrefix() {
        val prefix = "a".repeat(3 * 1024 * 1024)
        val input = (prefix + "tail").byteInputStream()
        assertEquals(prefix, PublicRssFetcher.readBody(input))
        assertEquals("tail", input.reader().readText())
    }

    @Test fun dropsOnlyIncompleteUtf8AtTheLimit() {
        val prefix = "a".repeat(PublicRssFetcher.LIMIT - 2)
        assertEquals(prefix, PublicRssFetcher.readBody((prefix + "🎧").byteInputStream()))
        assertEquals(prefix + "é", PublicRssFetcher.readBody((prefix + "éx").byteInputStream()))
    }

    @Test fun decodesXmlCharsetAndReplacesInvalidUtf8() {
        for (charset in listOf("ISO-8859-1", "latin1")) {
            val xml = """<?xml version="1.0" encoding='$charset'?><title>Café</title>"""
            assertEquals(xml, PublicRssFetcher.readBody(xml.byteInputStream(Charsets.ISO_8859_1)))
        }
        assertEquals("Caf\ufffd", PublicRssFetcher.readBody("Café".byteInputStream(Charsets.ISO_8859_1)))
    }

    @Test fun respectsHttpCharsetAndTruncatesOversizedDeclaredBody() {
        val prefix = "<?xml version='1.0' encoding='utf-8'?><title>Café</title>".padEnd(PublicRssFetcher.LIMIT)
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val data = (prefix + "tail").toByteArray(Charsets.ISO_8859_1)
            okhttp3.Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                .code(200).message("OK")
                .body(data.toResponseBody("application/rss+xml; charset=latin1".toMediaType())).build()
        }
        PublicRssFetcher(client).use { assertEquals(prefix, it.fetch("https://feeds.test/rss")) }
    }

    @Test(timeout = 3000) fun cancelsStalledHopWhenRemainingBudgetExpires() {
        val elapsed = AtomicLong()
        val release = CountDownLatch(1)
        val cancelled = CountDownLatch(1)
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            if (chain.request().url.encodedPath == "/slow") {
                release.await(2, TimeUnit.SECONDS)
                if (chain.call().isCanceled()) cancelled.countDown()
            }
            elapsed.set(7800)
            okhttp3.Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                .code(302).message("Found").header("Location", "/slow")
                .body("".toResponseBody()).build()
        }
        PublicRssFetcher(client, elapsed::get).use { fetcher ->
            try {
                assertThrows(SocketTimeoutException::class.java) { fetcher.fetch("https://feeds.test/rss") }
            } finally {
                release.countDown()
            }
            assertTrue(cancelled.await(1, TimeUnit.SECONDS))
        }
    }

    @Test fun allRedirectsShareOneEightSecondDeadline() {
        val elapsed = AtomicLong()
        val budgets = mutableListOf<Pair<Int, Int>>()
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            budgets.add(chain.connectTimeoutMillis() to chain.readTimeoutMillis())
            val elapsedMs = elapsed.addAndGet(3000)
            okhttp3.Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                .code(if (elapsedMs < 8000) 302 else 200).message("Test")
                .header("Location", "/next").body("<rss/>".toResponseBody()).build()
        }
        PublicRssFetcher(client, elapsed::get).use { fetcher ->
            assertThrows(SocketTimeoutException::class.java) { fetcher.fetch("https://feeds.test/rss") }
        }
        assertEquals(listOf(8000 to 8000, 5000 to 5000, 2000 to 2000), budgets)
    }
}
