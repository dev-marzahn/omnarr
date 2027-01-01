package dev.marzahn.omnarr.tv

import android.graphics.Bitmap
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import java.net.HttpURLConnection

class ServerWebViewClient(
    private val baseUrl: () -> String?,
    private val isShown: () -> Boolean,
    private val onLoadStarted: () -> Unit,
    private val onMainFrameError: (detail: String) -> Unit,
) : WebViewClient() {
    private var mainFrameFailed = false

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val leavesServer = !ServerAddress.isSameOrigin(request.url.toString(), baseUrl())
        if (leavesServer && request.isForMainFrame) {
            val host = request.url.host?.takeIf { it.isNotBlank() } ?: "another host"
            onMainFrameError("Blocked redirect to $host.")
        }
        return leavesServer
    }

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
        serverAccess.intercept(request)

    override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
        mainFrameFailed = false
        onLoadStarted()
    }

    override fun onPageFinished(view: WebView, url: String?) {
        if (!mainFrameFailed && isShown()) {
            view.evaluateJavascript(OmnarrTvBridge.PLAYBACK_SYNC_SCRIPT, null)
            view.requestFocus()
        }
    }

    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (request.isForMainFrame) {
            val detail = error.description?.toString()?.takeIf { it.isNotBlank() } ?: "Connection failed."
            failMainFrame(detail)
        }
    }

    override fun onReceivedHttpError(
        view: WebView,
        request: WebResourceRequest,
        errorResponse: WebResourceResponse,
    ) {
        if (request.isForMainFrame && errorResponse.statusCode >= HttpURLConnection.HTTP_INTERNAL_ERROR) {
            failMainFrame("Server returned HTTP ${errorResponse.statusCode}.")
        }
    }

    private fun failMainFrame(detail: String) {
        mainFrameFailed = true
        onMainFrameError(detail)
    }
}
