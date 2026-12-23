package dev.marzahn.omnarr.tv.walk

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AppWalk {
    private val app = AppOnScreen()

    @Test
    fun walksTheMainScreensWithTheRemote() {
        startForTheFirstTime()
        tryAnotherServersAddress()
        connectToTheServer()
        moveOnThePlayerPage()
        playAVideoInFullScreen()
        leaveTheVideo()
        openAPageThatFails()
        tryAgain()
        openChangeServer()
        startForTheSecondTime()
    }

    private fun startForTheFirstTime() = app.step("Start for the first time") {
        forgetEverything()
        coldStart()
        waitFor(By.text("Connect to omnarr"))
    }

    private fun tryAnotherServersAddress() = app.step("Try the address of another server") {
        connectTo("router.test")
        waitFor(By.text("router.test isn't an omnarr server."))
    }

    private fun connectToTheServer() = app.step("Connect to the server") {
        connectTo("omnarr.test")
        waitForThePlayerPage(visit = 1)
    }

    private fun moveOnThePlayerPage() = app.step("Move on the Player page") {
        press(RemoteKey.DOWN)
        waitForFocusOn("Break the server")
        press(RemoteKey.UP)
        waitForFocusOn("Play video")
    }

    private fun playAVideoInFullScreen() = app.step("Play a video in full screen") {
        press(RemoteKey.CENTER)
        waitFor(view("fullscreen_container").hasDescendant(By.text("Video playing")))
    }

    private fun leaveTheVideo() = app.step("Leave the video with Back") {
        press(RemoteKey.BACK)
        waitFor(By.text("Video paused"))
        waitForThePlayerPage(visit = 1)
    }

    private fun openAPageThatFails() = app.step("Open a page that fails to load") {
        press(RemoteKey.DOWN)
        waitForFocusOn("Break the server")
        press(RemoteKey.CENTER)
        waitFor(By.text("Can't reach omnarr"))
        waitFor(By.text("Server returned HTTP 503."))
    }

    private fun tryAgain() = app.step("Try again") {
        waitForFocusOn("Try again")
        press(RemoteKey.CENTER)
        waitForThePlayerPage(visit = 2)
    }

    private fun openChangeServer() = app.step("Open \"Change server\"") {
        press(RemoteKey.DOWN)
        waitForFocusOn("Break the server")
        press(RemoteKey.DOWN)
        waitForFocusOn("Change server")
        press(RemoteKey.CENTER)
        waitFor(By.text("Connect to omnarr"))
        waitForFocusOn("http://omnarr.test")
    }

    private fun startForTheSecondTime() = app.step("Start for the second time") {
        coldStart()
        waitForThePlayerPage(visit = 1)
    }

    private fun AppOnScreen.connectTo(address: String) {
        waitFor(view("address_input").focused(true)).text = address
        waitForFocusOn(address)
        press(RemoteKey.DOWN)
        waitForFocusOn("Continue")
        press(RemoteKey.CENTER)
    }

    private fun AppOnScreen.waitForThePlayerPage(visit: Int) {
        waitFor(By.text("Fake Player, visit $visit"))
        waitForFocusOn("Play video")
    }
}
