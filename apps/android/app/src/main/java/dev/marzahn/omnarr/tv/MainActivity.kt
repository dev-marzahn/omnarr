package dev.marzahn.omnarr.tv

import android.app.Activity
import android.os.Bundle
import android.view.KeyEvent

class MainActivity : Activity() {
    private sealed interface Screen {
        data class Web(val baseUrl: String) : Screen

        data class Address(val prefill: String) : Screen

        data class Error(val detail: String) : Screen
    }

    private lateinit var preferences: ServerPreferences
    private lateinit var web: WebScreen
    private lateinit var address: AddressScreen
    private lateinit var error: ErrorScreen
    private var currentScreen: Screen = Screen.Address("")

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        org.junit.Assume.assumeTrue(window != null)
        setContentView(R.layout.activity_main)
        window.enterFullscreen()

        preferences = ServerPreferences(this)
        web = WebScreen(
            this,
            onError = { detail -> show(Screen.Error(detail)) },
            onChangeServer = { show(Screen.Address(web.baseUrl.orEmpty())) },
        )
        address = AddressScreen(this, web.userAgent) { baseUrl ->
            preferences.save(baseUrl)
            show(Screen.Web(baseUrl))
        }
        error = ErrorScreen(this) { show(webOrAddress(web.baseUrl)) }

        show(webOrAddress(preferences.load()))
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) window.enterFullscreen()
    }

    override fun onDestroy() {
        address.destroy()
        web.destroy()
        super.onDestroy()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val action = if (currentScreen is Screen.Web) {
            RemoteKeyMapper.handleWebKey(event.keyCode, event.action, event.repeatCount)
        } else {
            WebKeyAction.PassThrough
        }
        return when (action) {
            is WebKeyAction.DispatchJs -> {
                web.dispatchKey(action)
                true
            }
            WebKeyAction.TriggerBack -> {
                web.back(onExit = ::finish)
                true
            }
            WebKeyAction.Consume -> true
            WebKeyAction.PassThrough -> super.dispatchKeyEvent(event)
        }
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (isBackOnError(keyCode)) {
            event.startTracking()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onKeyLongPress(keyCode: Int, event: KeyEvent): Boolean {
        if (isBackOnError(keyCode)) {
            show(Screen.Address(web.baseUrl.orEmpty()))
            return true
        }
        return super.onKeyLongPress(keyCode, event)
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean {
        if (isBackOnError(keyCode) && event.isTracking && !event.isCanceled) {
            finish()
            return true
        }
        return super.onKeyUp(keyCode, event)
    }

    private fun isBackOnError(keyCode: Int): Boolean =
        keyCode == KeyEvent.KEYCODE_BACK && currentScreen is Screen.Error

    private fun webOrAddress(baseUrl: String?): Screen =
        if (baseUrl != null) Screen.Web(baseUrl) else Screen.Address("")

    private fun show(screen: Screen) {
        currentScreen = screen
        if (screen !is Screen.Web) web.hide()
        if (screen !is Screen.Address) address.hide()
        if (screen !is Screen.Error) error.hide()
        when (screen) {
            is Screen.Web -> web.open(screen.baseUrl)
            is Screen.Address -> {
                web.pause()
                address.show(screen.prefill)
            }
            is Screen.Error -> error.show(screen.detail)
        }
    }
}
