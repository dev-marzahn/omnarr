package dev.marzahn.omnarr.tv

import android.annotation.SuppressLint
import android.app.Activity
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import java.util.concurrent.Executors

class MainActivity : Activity() {
    private enum class Screen {
        ADDRESS,
        WEB,
        ERROR,
    }

    private lateinit var preferences: ServerPreferences
    private lateinit var webView: WebView
    private lateinit var fullscreenContainer: FrameLayout
    private lateinit var addressContainer: LinearLayout
    private lateinit var addressInput: EditText
    private lateinit var addressStatus: TextView
    private lateinit var addressConnect: Button
    private lateinit var errorContainer: LinearLayout
    private lateinit var errorDetail: TextView
    private lateinit var errorRetry: Button

    private val probeExecutor = Executors.newSingleThreadExecutor()
    private var currentScreen = Screen.ADDRESS
    private var currentBaseUrl: String? = null
    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null
    private var videoPlaying = false
    private var mainFrameFailed = false
    private var userAgent = ""

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        enterFullscreen()

        preferences = ServerPreferences(this)
        webView = findViewById(R.id.web_view)
        fullscreenContainer = findViewById(R.id.fullscreen_container)
        addressContainer = findViewById(R.id.address_container)
        addressInput = findViewById(R.id.address_input)
        addressStatus = findViewById(R.id.address_status)
        addressConnect = findViewById(R.id.address_connect)
        errorContainer = findViewById(R.id.error_container)
        errorDetail = findViewById(R.id.error_detail)
        errorRetry = findViewById(R.id.error_retry)

        configureWebView()
        bindControls()

        val saved = preferences.load()
        if (saved != null) {
            currentBaseUrl = saved
            loadSavedServer(saved)
        } else {
            showAddressScreen("")
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) enterFullscreen()
    }

    override fun onDestroy() {
        probeExecutor.shutdownNow()
        webView.destroy()
        super.onDestroy()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (currentScreen == Screen.WEB) {
            when (val action = RemoteKeyMapper.handleWebKey(event.keyCode, event.action, event.repeatCount)) {
                is WebKeyAction.DispatchJs -> {
                    webView.evaluateJavascript(
                        RemoteKeyMapper.dispatchKeyScript(action.domKey, action.eventType, action.repeat),
                        null,
                    )
                    return true
                }
                WebKeyAction.TriggerBack -> {
                    handleWebBack()
                    return true
                }
                WebKeyAction.Consume -> return true
                WebKeyAction.PassThrough -> Unit
            }
        }
        return super.dispatchKeyEvent(event)
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode == KeyEvent.KEYCODE_BACK && currentScreen == Screen.ERROR) {
            event.startTracking()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onKeyLongPress(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode == KeyEvent.KEYCODE_BACK && currentScreen == Screen.ERROR) {
            showAddressScreen(currentBaseUrl.orEmpty())
            return true
        }
        return super.onKeyLongPress(keyCode, event)
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode == KeyEvent.KEYCODE_BACK && currentScreen == Screen.ERROR && event.isTracking && !event.isCanceled) {
            finish()
            return true
        }
        return super.onKeyUp(keyCode, event)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.loadWithOverviewMode = true
        settings.useWideViewPort = true
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        userAgent = ServerAddress.buildUserAgent(settings.userAgentString, BuildConfig.VERSION_NAME)
        settings.userAgentString = userAgent

        CookieManager.getInstance().setAcceptCookie(true)

        webView.addJavascriptInterface(
            OmnarrTvBridge(
                onPlayingChanged = { playing ->
                    runOnUiThread {
                        if (!ServerAddress.isSameOrigin(webView.url, currentBaseUrl)) return@runOnUiThread
                        videoPlaying = playing
                        updateKeepScreenOn()
                    }
                },
                onChangeServer = {
                    runOnUiThread {
                        if (!ServerAddress.isSameOrigin(webView.url, currentBaseUrl)) return@runOnUiThread
                        showAddressScreen(currentBaseUrl.orEmpty())
                    }
                },
            ),
            OmnarrTvBridge.NAME,
        )

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowCustomView(view: View, callback: CustomViewCallback) {
                if (customView != null) {
                    callback.onCustomViewHidden()
                    return
                }
                customView = view
                customViewCallback = callback
                fullscreenContainer.addView(view)
                fullscreenContainer.visibility = View.VISIBLE
                webView.visibility = View.GONE
                updateKeepScreenOn()
                enterFullscreen()
            }

            override fun onHideCustomView() {
                val view = customView ?: return
                fullscreenContainer.removeView(view)
                fullscreenContainer.visibility = View.GONE
                customView = null
                customViewCallback?.onCustomViewHidden()
                customViewCallback = null
                if (currentScreen == Screen.WEB) {
                    webView.visibility = View.VISIBLE
                    webView.requestFocus()
                }
                updateKeepScreenOn()
                enterFullscreen()
            }
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (ServerAddress.isSameOrigin(request.url.toString(), currentBaseUrl)) return false
                if (request.isForMainFrame) {
                    val host = request.url.host?.takeIf { it.isNotBlank() } ?: "another host"
                    showErrorScreen("Blocked redirect to $host.")
                }
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                mainFrameFailed = false
                videoPlaying = false
                updateKeepScreenOn()
            }

            override fun onPageFinished(view: WebView, url: String?) {
                if (!mainFrameFailed && currentScreen == Screen.WEB) {
                    view.evaluateJavascript(OmnarrTvBridge.PLAYBACK_SYNC_SCRIPT, null)
                    view.requestFocus()
                }
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (!request.isForMainFrame) return
                mainFrameFailed = true
                val detail = error.description?.toString()?.takeIf { it.isNotBlank() } ?: "Connection failed."
                showErrorScreen(detail)
            }

            override fun onReceivedHttpError(
                view: WebView,
                request: WebResourceRequest,
                errorResponse: WebResourceResponse,
            ) {
                if (!request.isForMainFrame || errorResponse.statusCode < 500) return
                mainFrameFailed = true
                showErrorScreen("Server returned HTTP ${errorResponse.statusCode}.")
            }
        }
    }

    private fun bindControls() {
        addressConnect.setOnClickListener { submitAddress() }
        addressInput.setOnEditorActionListener { _, actionId, event ->
            val enterPressed = event?.keyCode == KeyEvent.KEYCODE_ENTER && event.action == KeyEvent.ACTION_DOWN
            if (actionId == EditorInfo.IME_ACTION_GO || actionId == EditorInfo.IME_ACTION_DONE || enterPressed) {
                submitAddress()
                true
            } else {
                false
            }
        }
        errorRetry.setOnClickListener {
            val base = currentBaseUrl
            if (base != null) {
                loadSavedServer(base)
            } else {
                showAddressScreen("")
            }
        }
    }

    private fun submitAddress() {
        if (!addressConnect.isEnabled) return
        val raw = addressInput.text.toString().trim()
        val candidates = ServerAddress.resolveCandidates(raw)
        if (candidates == null) {
            addressStatus.setTextColor(getColor(R.color.tv_error))
            addressStatus.text = getString(R.string.address_invalid)
            return
        }
        addressConnect.isEnabled = false
        addressConnect.text = getString(R.string.address_connecting)
        addressStatus.text = ""

        probeExecutor.execute {
            val result = ServerProbe.connect(raw, candidates, userAgent)
            runOnUiThread {
                if (isDestroyed || isFinishing) return@runOnUiThread
                addressConnect.isEnabled = true
                addressConnect.text = getString(R.string.address_continue)
                when (result) {
                    is ConnectResult.Connected -> {
                        if (currentBaseUrl != null && !ServerAddress.isSameOrigin(result.baseUrl, currentBaseUrl)) {
                            clearSessionData()
                        }
                        preferences.save(result.baseUrl)
                        currentBaseUrl = result.baseUrl
                        addressStatus.text = ""
                        loadSavedServer(result.baseUrl)
                    }
                    is ConnectResult.Failed -> {
                        addressStatus.setTextColor(getColor(R.color.tv_error))
                        addressStatus.text = result.message
                    }
                }
            }
        }
    }

    private fun clearSessionData() {
        if (customView != null) {
            webView.webChromeClient?.onHideCustomView()
        }
        webView.stopLoading()
        webView.loadUrl("about:blank")
        webView.clearHistory()
        webView.clearCache(true)
        val cookieManager = CookieManager.getInstance()
        cookieManager.removeAllCookies(null)
        cookieManager.flush()
        WebStorage.getInstance().deleteAllData()
    }

    private fun loadSavedServer(baseUrl: String) {
        webView.onResume()
        webView.resumeTimers()
        showScreen(Screen.WEB)
        webView.loadUrl(ServerAddress.watchUrl(baseUrl))
        webView.requestFocus()
    }

    private fun showAddressScreen(prefill: String) {
        if (customView != null) {
            webView.webChromeClient?.onHideCustomView()
        }
        webView.onPause()
        webView.pauseTimers()
        videoPlaying = false
        updateKeepScreenOn()
        addressInput.setText(prefill)
        addressInput.setSelection(prefill.length)
        addressConnect.isEnabled = true
        addressConnect.text = getString(R.string.address_continue)
        addressStatus.text = ""
        showScreen(Screen.ADDRESS)
        addressInput.requestFocus()
    }

    private fun showErrorScreen(detail: String) {
        videoPlaying = false
        updateKeepScreenOn()
        errorDetail.text = detail
        showScreen(Screen.ERROR)
        errorRetry.requestFocus()
    }

    private fun showScreen(screen: Screen) {
        currentScreen = screen
        webView.visibility = if (screen == Screen.WEB && customView == null) View.VISIBLE else View.GONE
        addressContainer.visibility = if (screen == Screen.ADDRESS) View.VISIBLE else View.GONE
        errorContainer.visibility = if (screen == Screen.ERROR) View.VISIBLE else View.GONE
    }

    private fun handleWebBack() {
        if (customView != null) {
            webView.webChromeClient?.onHideCustomView()
            return
        }
        val keyDown = RemoteKeyMapper.dispatchKeyScript(RemoteKeyMapper.BACK_DOM_KEY, "keydown")
        val keyUp = RemoteKeyMapper.dispatchKeyScript(RemoteKeyMapper.BACK_DOM_KEY, "keyup")
        webView.evaluateJavascript(keyDown) { result ->
            webView.evaluateJavascript(keyUp, null)
            if (result == "true") return@evaluateJavascript
            val base = currentBaseUrl
            val onHome = base == null || ServerAddress.isHomeUrl(webView.url, base)
            if (onHome || !webView.canGoBack()) {
                finish()
            } else {
                webView.goBack()
            }
        }
    }

    private fun updateKeepScreenOn() {
        if (videoPlaying || customView != null) {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    @Suppress("DEPRECATION")
    private fun enterFullscreen() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.insetsController?.let { controller ->
                controller.hide(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
                controller.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            window.decorView.systemUiVisibility =
                View.SYSTEM_UI_FLAG_FULLSCREEN or
                    View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
                    View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
                    View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or
                    View.SYSTEM_UI_FLAG_LAYOUT_STABLE
        }
    }
}
