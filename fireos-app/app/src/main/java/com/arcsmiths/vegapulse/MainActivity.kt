package com.arcsmiths.vegapulse

import android.app.Activity
import android.graphics.Color
import android.os.Bundle
import android.view.Gravity
import android.view.KeyEvent
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.TextView
import com.google.gson.Gson
import com.google.gson.JsonObject
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

private const val ORIGIN = "http://127.0.0.1:18888"
private const val HOME = "$ORIGIN/"
private const val GUARD = "window === window.top && location.origin === '$ORIGIN' && location.pathname === '/'"
private val gson = Gson()

private fun guarded(js: String) = "if ($GUARD) { $js } true;"
private fun event(type: String) = JsonObject().apply { addProperty("type", type) }

class MainActivity : Activity() {
    private val appstore = BuildConfig.APPSTORE_EDITION
    private val token = secret()
    private val fetcher = PublicRssFetcher()
    private val downloads = ThreadPoolExecutor(2, 2, 10, TimeUnit.SECONDS, ArrayBlockingQueue(6))
    private val writes = ThreadPoolExecutor(1, 1, 10, TimeUnit.SECONDS, ArrayBlockingQueue(64))
    private val companionServer = CompanionLanServer(appstore,
        onIdle = { runOnUiThread { sendStatus() } },
        onCommand = { command ->
            runOnUiThread { send(event("COMPANION_COMMAND").apply { add("payload", command) }) }
        })
    private lateinit var storage: PrivateStorage
    private lateinit var local: LocalWebServer
    private var media: MediaControls? = null
    private var web: WebView? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        storage = PrivateStorage(filesDir, appstore)
        local = LocalWebServer(assets, appstore)
        if (runCatching { local.start() }.isFailure) {
            setContentView(TextView(this).apply {
                gravity = Gravity.CENTER
                text = "VegaPulse could not start. Close other instances and try again."
            })
            return
        }
        media = MediaControls(this, ::nativeKey)
        val view = WebView(this)
        web = view
        view.setBackgroundColor(Color.rgb(8, 10, 12))
        with(view.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            allowFileAccess = false
            allowContentAccess = false
            useWideViewPort = false
            loadWithOverviewMode = false
        }
        view.addJavascriptInterface(Bridge(), "ReactNativeWebView")
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, url: String) = url != HOME

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
                request.isForMainFrame && request.url.toString() != HOME

            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                if (!request.isForMainFrame) return null
                if (request.url.toString() != HOME || request.method != "GET") {
                    return WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", emptyMap(), null)
                }
                val html = assets.open("web/index.html").bufferedReader().use { it.readText() }
                val script = guarded("window.__VEGA_BRIDGE__ = " + gson.toJson(initialBridge()) + ";")
                val layout = resources.openRawResource(R.raw.compact_landscape).bufferedReader().use { it.readText() }
                val page = html.replaceFirst("</head>", "<style>$layout</style><script>$script</script></head>")
                return WebResourceResponse("text/html", "UTF-8", 200, "OK",
                    mapOf("Cache-Control" to "no-store", "Referrer-Policy" to "no-referrer"),
                    page.byteInputStream())
            }
        }
        setContentView(view, ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ))
        view.requestFocus()
        view.loadUrl(HOME)
    }

    private fun sendStatus(info: JsonObject = status()) {
        send(event("COMPANION_STATUS").apply { add("payload", info) })
    }

    private fun status(): JsonObject = JsonObject().apply {
        val info = companionServer.pairing
        addProperty("active", info != null)
        if (info != null) {
            addProperty("ok", true)
            addProperty("lanIp", info.lanIp)
            addProperty("port", info.port)
            addProperty("url", info.lanIp?.let { "http://$it:" + info.port + "/" })
            addProperty("pin", info.pin)
            addProperty("expiresAtMs", info.expiresAtMs)
        }
    }

    private fun initialBridge() = JsonObject().apply {
        addProperty("platform", "fireos")
        addProperty("supportsPublicRssFetch", true)
        addProperty("bridgeToken", token)
        addProperty("activeProvider", storage.load("active_provider") ?: "radio")
        add("uiPrefs", storage.load("ui_prefs")?.let(::parseObject))
        if (!appstore) add("auth", storage.load("spotify_auth")?.let(::parseObject))
        add("providers", JsonObject().apply {
            providerKeys.forEach { (id, key) ->
                if (available(id, appstore)) add(id, storage.load(key)?.let(::parseObject))
            }
        })
        add("companionStatus", status())
        add("pairing", JsonObject().apply {
            addProperty("isNativeHost", true)
            addProperty("serverUrl", ORIGIN)
            addProperty("port", 18888)
        })
    }

    private inner class Bridge {
        @JavascriptInterface fun postMessage(json: String?) {
            val message = runCatching { parseObject(json ?: return) }.getOrNull() ?: return
            if (!matchesSecret(token, message.text("bridgeToken"))) return
            runOnUiThread {
                if (web?.url == HOME) {
                    runCatching { handle(message) }.onFailure { hostError() }
                }
            }
        }
    }

    private fun handle(message: JsonObject) {
        val payload = message.get("payload")?.takeIf { it.isJsonObject }?.asJsonObject ?: JsonObject()
        when (val type = message.text("type")) {
            "BRIDGE_READY", "READY" -> sendStatus()
            "COMPANION_START" -> {
                try {
                    companionServer.start()
                    sendStatus()
                } catch (_: Exception) {
                    sendStatus(status().apply { addProperty("error", "Phone Remote could not start.") })
                }
            }
            "COMPANION_STOP" -> {
                companionServer.stop()
                sendStatus()
            }
            "COMPANION_STATE_UPDATE", "DIAG_UPDATE", "DIAGNOSTICS" -> {
                if (appstore && type != "COMPANION_STATE_UPDATE") return
                val snapshot = payload.getAsJsonObject("state") ?: payload
                if (type == "COMPANION_STATE_UPDATE") {
                    val json = snapshot.toString()
                    require(token !in json && json.toByteArray().size <= 32768)
                    companionServer.updateState(snapshot)
                }
                media?.update(snapshot)
            }
            "FETCH_PUBLIC_RSS" -> fetch(payload)
            "AUTH_SAVE", "AUTH_CLEAR", "PROVIDER_SAVE", "PROVIDER_CLEAR",
            "ACTIVE_PROVIDER_SAVE", "UI_PREFS_SAVE" -> {
                if (appstore && type.startsWith("AUTH_")) return
                writes.execute {
                    try {
                        when (type) {
                            "AUTH_SAVE" -> storage.save("spotify_auth", payload.toString())
                            "AUTH_CLEAR" -> storage.clear("spotify_auth")
                            "ACTIVE_PROVIDER_SAVE" -> storage.save("active_provider", requireNotNull(payload.text("provider")))
                            "UI_PREFS_SAVE" -> storage.save("ui_prefs", (payload["prefs"] ?: payload).toString())
                            else -> {
                                val key = providerKeys.getValue(requireNotNull(payload.text("provider")))
                                if (type == "PROVIDER_SAVE") storage.save(key, payload.getAsJsonObject("config").toString())
                                else storage.clear(key)
                            }
                        }
                    } catch (_: Exception) {
                        runOnUiThread { hostError() }
                    }
                }
            }
        }
    }

    private fun fetch(payload: JsonObject) {
        val result = event("FETCH_PUBLIC_RSS_RESULT")
        val requestId = requireNotNull(payload.text("requestId"))
        require(requestId.length in 1..256)
        result.addProperty("requestId", requestId)
        result.addProperty("ok", false)
        try {
            downloads.execute {
                try {
                    val body = fetcher.fetch(requireNotNull(payload.text("url")))
                    result.addProperty("ok", true)
                    result.addProperty("status", 200)
                    result.addProperty("body", body)
                } catch (_: Exception) {
                    result.addProperty("error", "Unable to fetch that public HTTPS feed.")
                }
                runOnUiThread { send(result) }
            }
        } catch (_: RejectedExecutionException) {
            result.addProperty("error", "Too many feed requests.")
            send(result)
        }
    }

    private fun evaluate(script: String) {
        web?.takeIf { it.url == HOME }?.evaluateJavascript(guarded(script), null)
    }

    private fun hostError() = evaluate("if(window.__onVegaHostError)window.__onVegaHostError('VegaPulse could not complete that request.');")

    private fun send(message: JsonObject) {
        evaluate("""
            const event = ${gson.toJson(message)};
            if(event.type==='COMPANION_STATUS')window.__VEGA_BRIDGE__.companionStatus=event.payload;
            if(window.__onVegaHostEvent)window.__onVegaHostEvent(event);
            else window.dispatchEvent(new CustomEvent('vega-host',{detail:event}));
        """.trimIndent())
    }

    private fun nativeKey(key: String) {
        if (key == "back") {
            val view = web?.takeIf { it.url == HOME } ?: run { finish(); return }
            val expr = "(() => { if (!($GUARD)) return true; const b = window.__VEGA_BRIDGE__; if (b && b.onBackPress) return b.onBackPress() !== false; if (window.__onVegaMediaKey) return window.__onVegaMediaKey('back') !== false; return false; })()"
            view.evaluateJavascript(expr) { result ->
                if (result == "false") runOnUiThread { finish() }
            }
            return
        }
        val legacy = when (key) {
            "play", "pause" -> "playpause"
            "fast_forward" -> "skip_forward"
            "rewind" -> "skip_backward"
            else -> key
        }
        evaluate("""
            const b=window.__VEGA_BRIDGE__;
            if(b.onNativeKey)b.onNativeKey('$key');
            else if(window.__onVegaMediaKey)window.__onVegaMediaKey('$legacy');
        """.trimIndent())
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val key = when (event.keyCode) {
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> "playpause"
            KeyEvent.KEYCODE_MEDIA_PLAY -> "play"
            KeyEvent.KEYCODE_MEDIA_PAUSE -> "pause"
            KeyEvent.KEYCODE_MEDIA_NEXT -> "skip_forward"
            KeyEvent.KEYCODE_MEDIA_PREVIOUS -> "skip_backward"
            KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> "fast_forward"
            KeyEvent.KEYCODE_MEDIA_REWIND -> "rewind"
            KeyEvent.KEYCODE_BACK -> "back"
            else -> return super.dispatchKeyEvent(event)
        }
        if (web == null) return super.dispatchKeyEvent(event)
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) nativeKey(key)
        return true
    }

    override fun onDestroy() {
        val view = web
        web = null
        companionServer.stop()
        local.stop()
        downloads.shutdownNow()
        fetcher.close()
        writes.shutdown()
        media?.close()
        view?.apply {
            stopLoading()
            removeJavascriptInterface("ReactNativeWebView")
            (parent as? ViewGroup)?.removeView(this)
            destroy()
        }
        super.onDestroy()
    }
}
