package dev.marzahn.omnarr.tv

import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import java.net.HttpURLConnection
import java.net.URL

interface ServerAccess {
    fun open(url: URL): HttpURLConnection

    fun intercept(request: WebResourceRequest): WebResourceResponse?
}

object NetworkAccess : ServerAccess {
    override fun open(url: URL): HttpURLConnection = url.openConnection() as HttpURLConnection

    override fun intercept(request: WebResourceRequest): WebResourceResponse? = null
}
