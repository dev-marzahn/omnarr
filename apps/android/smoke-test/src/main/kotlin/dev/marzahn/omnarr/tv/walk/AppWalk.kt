package dev.marzahn.omnarr.tv.walk

import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import org.junit.Assert.assertNotNull
import org.junit.Test
import org.junit.runner.RunWith

private const val APPLICATION_ID = "dev.marzahn.omnarr.tv"
private const val FIRST_SCREEN_TIMEOUT_MS = 10_000L

@RunWith(AndroidJUnit4::class)
class AppWalk {
    @Test
    fun opensOnTheAddressScreen() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.context
        val launch = checkNotNull(context.packageManager.getLaunchIntentForPackage(APPLICATION_ID))
        context.startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))

        val title = UiDevice.getInstance(instrumentation)
            .wait(Until.findObject(By.text("Connect to omnarr")), FIRST_SCREEN_TIMEOUT_MS)
        assertNotNull("The address screen never showed", title)
    }
}
