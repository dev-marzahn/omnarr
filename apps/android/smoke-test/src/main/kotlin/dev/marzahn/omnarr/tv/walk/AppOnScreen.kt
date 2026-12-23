package dev.marzahn.omnarr.tv.walk

import android.content.Intent
import android.os.SystemClock
import android.view.InputDevice
import android.view.KeyCharacterMap
import android.view.KeyEvent
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until

private const val APP = "dev.marzahn.omnarr.tv"
private const val WAIT_LIMIT_MS = 20_000L

internal class AppOnScreen {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val device = UiDevice.getInstance(instrumentation)

    fun step(name: String, actions: AppOnScreen.() -> Unit) {
        runCatching { actions() }
            .onFailure { throw AssertionError("$name: ${it.message ?: it}", it) }
    }

    fun forgetEverything() {
        val answer = device.executeShellCommand("pm clear $APP").trim()
        check(answer == "Success") { "couldn't clear the app's data: $answer" }
    }

    fun coldStart() {
        device.executeShellCommand("am force-stop $APP")
        val context = instrumentation.context
        val launch = checkNotNull(context.packageManager.getLaunchIntentForPackage(APP)) { "$APP isn't installed" }
        context.startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    fun waitFor(expected: BySelector): UiObject2 =
        checkNotNull(device.wait(Until.findObject(expected.pkg(APP)), WAIT_LIMIT_MS)) {
            "$expected didn't show within $WAIT_LIMIT_MS ms"
        }

    fun waitForFocusOn(label: String) {
        waitFor(By.text(label).focused(true))
    }

    fun press(key: RemoteKey) {
        val pressedAt = SystemClock.uptimeMillis()
        val sent = listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP).all { action ->
            instrumentation.uiAutomation.injectInputEvent(remoteKeyEvent(key, action, pressedAt), true)
        }
        check(sent) { "couldn't press $key" }
    }

    private fun remoteKeyEvent(key: RemoteKey, action: Int, pressedAt: Long) = KeyEvent(
        pressedAt,
        SystemClock.uptimeMillis(),
        action,
        key.code,
        0,
        0,
        KeyCharacterMap.VIRTUAL_KEYBOARD,
        0,
        0,
        InputDevice.SOURCE_KEYBOARD or InputDevice.SOURCE_DPAD,
    )

    fun view(id: String): BySelector = By.res(APP, id)
}
