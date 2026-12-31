package com.arcsmiths.vegapulse

import com.google.gson.Gson
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class UrlParityTest {
    @get:Rule val temp = TemporaryFolder()

    private val public = listOf(
        "https://e.com/a.png?x=a|b", "https://e.com/a.png?x={1}", "https://e.com/{show}/a|b",
        "https://e.com/a@b?x=@", "https://e.com/a%20b", "https://xn--bcher-kva.example/rss",
        "https://XN--BCHER-KVA.example:443/", "https://xn--ls8h.example/",
        "https://8.8.8.8", "https://[2606:4700:4700::1111]/rss",
        "https://100.63.255.255", "https://100.128.0.1", "https://172.32.0.1"
    )
    private val radioOnly = listOf(
        "HTTP://host/a", "http://host/my stream", "http://host/a|b", "http://host/{mix}", "https://e.com/a b",
        "https://e.com/a#fragment", "http://my_nas-1.lan:65535/a@b", "http://public.test/rss"
    ) + listOf(
        "localhost", "test.internal", "test.local.", "radio.lan", "127.0.0.1", "10.0.0.1",
        "172.16.0.1", "172.31.255.255", "192.168.1.2", "169.254.1.1", "100.64.0.0",
        "100.127.255.255", "[::1]", "[fe80::1]", "[fc00::1]", "[fd12::a]",
        "[::ffff:192.168.1.1]", "[::ffff:7f00:1]", "[::ffff:8.8.8.8]"
    ).map { "https://$it/feed" }
    private val invalid = listOf(
        "file:///tmp", "javascript:alert(1)", "https:/e.com", "https:///e.com", " https://e.com",
        "https://@e.com", "https://user:pw@e.com", "https://e.com\\@public.test",
        "https://e.com/a\\b", "https://e.com/a\r\nb", "https://e.com/\t", "https://e.com/\u007f",
        "https://e.com/\u0000", "https://e.com:0", "https://e.com:", "https://e.com:000080",
        "https://e.com:65536", "https://e.com:+1", "https://bad..host", "https://bad host",
        "https://é.com", "https://%65.com", "https://xn--a.test", "https://xn--abc-.example",
        "https://[:::1]", "https://[fe80::1%25eth0]", "https://127.1", "https://0x7f000001",
        "https://0177.0.0.1", "https://2130706433", "https://127.0.0.256"
    )

    @Test fun validatesRadioAndPublicFeedUrlsBeforeCanonicalization() {
        for (url in public + radioOnly + invalid) {
            assertEquals(url, url !in invalid, httpUri(url) != null)
            assertEquals(url, url in public, publicHttps(url) != null)
        }
        for (url in invalid + listOf("http://nas/a b", "http://nas/?", "http://nas/#", "HTTP://nas")) {
            assertNull(url, httpUri(url, server = true))
        }
        assertNotNull(httpUri("http://my_nas-1.lan:1/a@b", server = true))
    }

    @Test fun savesOriginalUrlsWithoutNormalizingMediaPathsOrQueries() {
        val storage = PrivateStorage(temp.root, true)
        val gson = Gson()
        for (url in public + radioOnly + invalid) {
            val json = gson.toJson(url)
            val radio = """{"favorites":[],"customStations":[{"id":"id","name":"Radio","genre":"","streamUrl":$json,"homepage":$json}]}"""
            val podcast = """{"feeds":[{"id":"id","title":"Feed","url":$json,"artwork":$json}],"progress":{}}"""
            fun check(key: String, value: String, valid: Boolean) {
                if (valid) {
                    storage.save(key, value)
                    assertEquals(url, value, storage.load(key))
                } else {
                    assertThrows(url, IllegalArgumentException::class.java) { storage.save(key, value) }
                }
            }
            check("radio_prefs", radio, url !in invalid)
            check("podcasts_prefs", podcast, url in public)
        }
    }
}
