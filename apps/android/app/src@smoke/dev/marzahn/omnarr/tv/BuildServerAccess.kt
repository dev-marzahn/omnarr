package dev.marzahn.omnarr.tv

import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import dev.marzahn.omnarr.tv.fakeserver.FakeServer
import java.net.HttpURLConnection
import java.net.URL

val serverAccess: ServerAccess = object : ServerAccess {
    override fun open(url: URL): HttpURLConnection = FakeServer.open(url)

    override fun intercept(request: WebResourceRequest): WebResourceResponse = FakeServer.intercept(request)
}
