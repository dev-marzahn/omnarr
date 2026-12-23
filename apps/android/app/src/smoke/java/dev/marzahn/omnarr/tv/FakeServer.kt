package dev.marzahn.omnarr.tv

import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.UnknownHostException

object FakeServer : ServerAccess {
    private const val ADDRESS = "http://omnarr.test"
    private const val OTHER_SERVER_ADDRESS = "http://router.test"

    private val pages = mapOf(
        "$OTHER_SERVER_ADDRESS/watch" to FakePage("text/html", file = "other-server.html"),
        "$ADDRESS/watch" to FakePage("text/html", file = "watch.html"),
        "$ADDRESS/watch/video.webm" to FakePage("video/webm", file = "video.webm"),
        "$ADDRESS/watch/unavailable" to FakePage(
            "text/html",
            file = "error.html",
            status = HttpURLConnection.HTTP_UNAVAILABLE,
            reason = "Service Unavailable",
        ),
    )

    private val notFound = FakePage(
        "text/html",
        file = "error.html",
        status = HttpURLConnection.HTTP_NOT_FOUND,
        reason = "Not Found",
    )

    override fun open(url: URL): HttpURLConnection {
        val page = pages[url.toString()] ?: throw UnknownHostException(url.host)
        return FakeConnection(url, page)
    }

    override fun intercept(request: WebResourceRequest): WebResourceResponse {
        val page = pages[request.url.toString()] ?: notFound
        return WebResourceResponse(page.mimeType, "utf-8", page.status, page.reason, emptyMap(), page.body())
    }
}

private class FakePage(
    val mimeType: String,
    private val file: String,
    val status: Int = HttpURLConnection.HTTP_OK,
    val reason: String = "OK",
) {
    fun body(): InputStream = checkNotNull(FakeServer::class.java.getResourceAsStream("/fake-server/$file"))
}

private class FakeConnection(url: URL, private val page: FakePage) : HttpURLConnection(url) {
    override fun connect() = Unit

    override fun disconnect() = Unit

    override fun usingProxy(): Boolean = false

    override fun getResponseCode(): Int = page.status

    override fun getInputStream(): InputStream = page.body()
}
