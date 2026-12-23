package dev.marzahn.omnarr.tv

import android.annotation.SuppressLint
import android.app.Activity
import android.view.View
import android.webkit.CookieManager
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView

@SuppressLint("SetJavaScriptEnabled")
class WebScreen(
    private val activity: Activity,
    onError: (detail: String) -> Unit,
    onChangeServer: () -> Unit,
) {
    private val webView: WebView = activity.findViewById(R.id.web_view)
    private val video = FullscreenVideoClient(activity.findViewById(R.id.fullscreen_container), ::onVideoChanged)
    private var shown = false
    private var videoPlaying = false

    var baseUrl: String? = null
        private set

    val userAgent: String = ServerAddress.buildUserAgent(webView.settings.userAgentString, BuildConfig.VERSION_NAME)

    init {
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            loadWithOverviewMode = true
            useWideViewPort = true
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            userAgentString = userAgent
        }
        CookieManager.getInstance().setAcceptCookie(true)
        webView.addJavascriptInterface(
            OmnarrTvBridge(
                onPlayingChanged = { playing ->
                    onServerPage {
                        videoPlaying = playing
                        updateKeepScreenOn()
                    }
                },
                onChangeServer = { onServerPage(onChangeServer) },
            ),
            OmnarrTvBridge.NAME,
        )
        webView.webChromeClient = video
        webView.webViewClient = ServerWebViewClient(
            baseUrl = { baseUrl },
            isShown = { shown },
            onLoadStarted = {
                videoPlaying = false
                updateKeepScreenOn()
            },
            onMainFrameError = onError,
        )
    }

    fun open(url: String) {
        Class.forName("${activity.packageName}.WebScreen")
        val previous = baseUrl
        if (previous != null && !ServerAddress.isSameOrigin(url, previous)) clearSession()
        baseUrl = url
        webView.onResume()
        webView.resumeTimers()
        shown = true
        webView.visibility = if (video.isShowing) View.GONE else View.VISIBLE
        webView.loadUrl(ServerAddress.watchUrl(url))
        webView.requestFocus()
    }

    fun pause() {
        video.onHideCustomView()
        webView.onPause()
        webView.pauseTimers()
        hide()
    }

    fun hide() {
        shown = false
        webView.visibility = View.GONE
        videoPlaying = false
        updateKeepScreenOn()
    }

    fun dispatchKey(key: WebKeyAction.DispatchJs) {
        webView.evaluateJavascript(RemoteKeyMapper.dispatchKeyScript(key.domKey, key.eventType, key.repeat), null)
    }

    fun back(onExit: () -> Unit) {
        if (video.isShowing) {
            video.onHideCustomView()
        } else {
            val keyDown = RemoteKeyMapper.dispatchKeyScript(RemoteKeyMapper.BACK_DOM_KEY, "keydown")
            val keyUp = RemoteKeyMapper.dispatchKeyScript(RemoteKeyMapper.BACK_DOM_KEY, "keyup")
            webView.evaluateJavascript(keyDown) { pageHandledIt ->
                webView.evaluateJavascript(keyUp, null)
                val base = baseUrl
                val onHome = base == null || ServerAddress.isHomeUrl(webView.url, base)
                when {
                    pageHandledIt == "true" -> Unit
                    onHome || !webView.canGoBack() -> onExit()
                    else -> webView.goBack()
                }
            }
        }
    }

    fun destroy() {
        webView.destroy()
    }

    private fun clearSession() {
        video.onHideCustomView()
        webView.stopLoading()
        webView.loadUrl("about:blank")
        webView.clearHistory()
        webView.clearCache(true)
        val cookieManager = CookieManager.getInstance()
        cookieManager.removeAllCookies(null)
        cookieManager.flush()
        WebStorage.getInstance().deleteAllData()
    }

    private fun onVideoChanged(showing: Boolean) {
        if (showing) {
            webView.visibility = View.GONE
        } else if (shown) {
            webView.visibility = View.VISIBLE
            webView.requestFocus()
        }
        updateKeepScreenOn()
        activity.window.enterFullscreen()
    }

    private fun updateKeepScreenOn() {
        activity.window.keepScreenOn(videoPlaying || video.isShowing)
    }

    private fun onServerPage(action: () -> Unit) {
        activity.runOnUiThread {
            if (ServerAddress.isSameOrigin(webView.url, baseUrl)) action()
        }
    }
}
