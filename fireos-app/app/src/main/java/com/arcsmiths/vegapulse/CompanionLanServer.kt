package com.arcsmiths.vegapulse

import com.google.gson.JsonObject
import java.net.Inet4Address
import java.net.NetworkInterface
import java.util.Timer
import kotlin.concurrent.scheduleAtFixedRate

class CompanionLanServer(
    private val appstoreEdition: Boolean,
    private val port: Int = 18889,
    private val now: () -> Long = System::currentTimeMillis,
    private val onIdle: () -> Unit = {},
    private val onCommand: (JsonObject) -> Unit = {}
) {
    data class Pairing(val port: Int, val lanIp: String?, val pin: String, val expiresAtMs: Long)
    private var server: HttpServer? = null
    private var timer: Timer? = null
    private val sessions = ArrayDeque<String>()
    private var attempts = 0
    private var lastActive = 0L
    private var state = "{}"
    @Volatile var pairing: Pairing? = null
        private set

    @Synchronized fun start(): Pairing {
        pairing?.let { return it }
        val ip = lanAddress()
        val pin = random.nextInt(1000000).toString().padStart(6, '0')
        val started = now()
        val listener = HttpServer(if (port == 0) "127.0.0.1" else "0.0.0.0", port, ::handle)
        server = listener
        attempts = 0
        lastActive = started
        val info = Pairing(listener.port, ip, pin, started + 600000L)
        pairing = info
        timer = Timer("VegaPulse-idle", true).apply {
            scheduleAtFixedRate(10000L, 10000L) { checkIdle() }
        }
        return info
    }

    @Synchronized internal fun checkIdle() {
        if (server != null && now() - lastActive >= 1800000L) {
            stop()
            onIdle()
        }
    }

    @Synchronized fun stop() {
        pairing = null
        timer?.cancel()
        timer = null
        server?.close()
        server = null
        sessions.clear()
    }

    @Synchronized fun updateState(snapshot: JsonObject) {
        val clean = JsonObject()
        for (key in listOf("title", "artist", "album", "trackTitle", "trackArtist", "providerName", "deviceName",
            "ambientTheme", "eqPreset", "sleepTimer", "sleepTimerMode")) {
            val value = snapshot.text(key) ?: continue
            if (value.printable() && value.length <= 512 && "://" !in value) clean.addProperty(key, value)
        }
        for (key in listOf("provider", "activeProvider")) {
            snapshot.text(key)?.takeIf { available(it, appstoreEdition) }?.let { clean.addProperty(key, it) }
        }
        for (key in listOf("playing", "isPlaying", "paused", "isLive", "canSeek")) {
            snapshot.flag(key)?.let { clean.addProperty(key, it) }
        }
        for (key in listOf("volume", "positionMs", "durationMs", "progressMs", "sleepRemainingMs", "playbackRate")) {
            snapshot.number(key)?.takeIf { it.isFinite() }?.let { clean.addProperty(key, it) }
        }
        val json = clean.toString()
        require(json.toByteArray().size <= 32768)
        state = json
    }

    @Synchronized private fun handle(req: Request): Response {
        val info = pairing ?: return Response(403)
        val host = req.headers["host"]
        if (host != "127.0.0.1:" + info.port && host != "localhost:" + info.port &&
            (info.lanIp == null || host != info.lanIp + ":" + info.port)) return Response(403)
        if (req.headers["origin"]?.let { it != "http://" + host } == true) return Response(403)
        if (req.method == "GET" && req.target == "/") return remotePage(appstoreEdition)
        if (req.method == "POST" && req.target == "/api/companion/auth") {
            if (attempts >= 5) return Response(429)
            if (now() >= info.expiresAtMs) return Response(401)
            val auth = parseObject(req.body)
            if (!auth.only("pin") || !matchesSecret(info.pin, auth.text("pin"))) {
                attempts++
                return Response(if (attempts >= 5) 429 else 401)
            }
            val token = secret()
            if (sessions.size == 4) sessions.removeFirst()
            sessions.addLast(token)
            lastActive = now()
            return Response(JsonObject().apply { addProperty("token", token) }.toString())
        }
        val auth = req.headers["authorization"]
        if (sessions.none { matchesSecret("Bearer " + it, auth) }) return Response(401)
        if (req.method == "GET" && req.target == "/api/companion/state") {
            lastActive = now()
            return Response(state)
        }
        if (req.method == "POST" && req.target == "/api/companion/command") {
            val command = parseObject(req.body)
            if (!validCommand(command)) return Response(400)
            onCommand(command)
            lastActive = now()
            return Response("""{"ok":true}""")
        }
        return Response(404)
    }

    private fun validCommand(c: JsonObject): Boolean = when (c.text("type")) {
        "toggle_play", "next", "prev" -> c.only("type")
        "seek" -> c.only("type", "positionMs") && c.number("positionMs")?.let {
            it in 0.0..9007199254740991.0 && it % 1.0 == 0.0
        } == true
        "volume" -> c.only("type", "volume") && c.number("volume")?.let { it in 0.0..1.0 } == true
        "switch_provider" -> c.only("type", "provider") && available(c.text("provider"), appstoreEdition)
        "ambient_theme" -> c.only("type", "theme") && c.text("theme") in themes
        "sleep_timer" -> c.only("type", "mode") && c.text("mode") in listOf("off", "15", "30", "45", "60", "end_of_track")
        "eq_preset" -> c.only("type", "preset") && c.text("preset") in presets
        "play_radio_url" -> c.only("type", "url", "name") && httpUri(c.text("url")) != null &&
            (!c.has("name") || c.text("name")?.let { it.printable() && it.length <= 200 } == true)
        "play_podcast_rss" -> c.only("type", "url") && publicHttps(c.text("url")) != null
        "setup_server_url" -> c.only("type", "serverUrl", "provider") && c.text("provider") in servers &&
            httpUri(c.text("serverUrl"), server = true) != null
        else -> false
    }

    private fun lanAddress(): String? = runCatching {
        NetworkInterface.getNetworkInterfaces().toList().filter { it.isUp && !it.isLoopback }
            .flatMap { it.inetAddresses.toList() }.filterIsInstance<Inet4Address>()
            .filterNot { it.isLoopbackAddress || it.isLinkLocalAddress || it.isAnyLocalAddress }
            .sortedByDescending { it.isSiteLocalAddress }.firstOrNull()?.hostAddress
    }.getOrNull()
}
