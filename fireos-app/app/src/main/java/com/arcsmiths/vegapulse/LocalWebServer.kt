package com.arcsmiths.vegapulse

import android.content.res.AssetManager
import java.io.File
import java.io.IOException
import java.io.InputStream

class LocalWebServer private constructor(
    private val appstoreEdition: Boolean,
    private val port: Int,
    private val open: (String) -> InputStream
) {
    constructor(assets: AssetManager, appstoreEdition: Boolean, port: Int = 18888) :
        this(appstoreEdition, port, { assets.open("web/" + it) })

    constructor(root: File, appstoreEdition: Boolean, port: Int = 18888) :
        this(appstoreEdition, port, { name ->
            val file = File(root.canonicalFile, name)
            require(file.canonicalFile == file)
            file.inputStream()
        })

    private var server: HttpServer? = null

    @Synchronized fun start(): Int {
        server?.let { return it.port }
        return HttpServer("127.0.0.1", port, ::handle).also { server = it }.port
    }

    @Synchronized fun stop() {
        server?.close()
        server = null
    }

    private fun handle(request: Request): Response {
        if (request.method != "GET") return Response(405)
        val path = request.target.substringBefore('?')
        if (!path.matches(Regex("/[a-zA-Z0-9_./-]*")) || "//" in path ||
            path.split('/').any { it == "." || it == ".." }) return Response(400)
        if (path == "/api/health") return Response("""{"ok":true,"app":"vegapulse-fireos"}""")
        if (path.substringAfterLast('/').equals("spotify-embed.html", true) &&
            (appstoreEdition || request.target != "/spotify-embed.html")) return Response(404)
        val name = if ('.' !in path.substringAfterLast('/')) "index.html" else path.drop(1)
        val type = when (name.substringAfterLast('.').lowercase()) {
            "html" -> "text/html"
            "js", "mjs" -> "application/javascript"
            "css" -> "text/css"
            "json" -> "application/json"
            "svg" -> "image/svg+xml"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "webp" -> "image/webp"
            "woff2" -> "font/woff2"
            "wasm" -> "application/wasm"
            else -> return Response(404)
        }
        return try {
            Response(200, open(name).use { it.readBytes() }, type)
        } catch (_: IOException) {
            Response(404)
        }
    }
}
