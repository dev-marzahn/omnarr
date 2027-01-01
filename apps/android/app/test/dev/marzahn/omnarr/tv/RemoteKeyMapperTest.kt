package dev.marzahn.omnarr.tv

import android.view.KeyEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteKeyMapperTest {
    @Test
    fun mapsMediaKeysToJsDispatchWithRepeatFlag() {
        assertEquals(
            WebKeyAction.DispatchJs("MediaPlayPause", "keydown", false),
            RemoteKeyMapper.handleWebKey(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.ACTION_DOWN, 0),
        )
        assertEquals(
            WebKeyAction.DispatchJs("MediaFastForward", "keydown", true),
            RemoteKeyMapper.handleWebKey(KeyEvent.KEYCODE_MEDIA_FAST_FORWARD, KeyEvent.ACTION_DOWN, 2),
        )
        assertEquals(
            WebKeyAction.DispatchJs("MediaRewind", "keyup", false),
            RemoteKeyMapper.handleWebKey(KeyEvent.KEYCODE_MEDIA_REWIND, KeyEvent.ACTION_UP, 0),
        )
        assertEquals(
            WebKeyAction.DispatchJs("MediaPlay", "keydown", false),
            RemoteKeyMapper.handleWebKey(KeyEvent.KEYCODE_MEDIA_PLAY, KeyEvent.ACTION_DOWN, 0),
        )
        assertEquals(
            WebKeyAction.DispatchJs("MediaPause", "keydown", false),
            RemoteKeyMapper.handleWebKey(KeyEvent.KEYCODE_MEDIA_PAUSE, KeyEvent.ACTION_DOWN, 0),
        )
    }

    @Test
    fun consumesBackRepeatDownsAndUpOnWeb() {
        assertEquals(
            WebKeyAction.TriggerBack,
            RemoteKeyMapper.handleWebKey(KeyEvent.KEYCODE_BACK, KeyEvent.ACTION_DOWN, 0),
        )
        assertEquals(WebKeyAction.Consume, RemoteKeyMapper.handleWebKey(KeyEvent.KEYCODE_BACK, KeyEvent.ACTION_DOWN, 1))
        assertEquals(WebKeyAction.Consume, RemoteKeyMapper.handleWebKey(KeyEvent.KEYCODE_BACK, KeyEvent.ACTION_UP, 0))
    }

    @Test
    fun passesDpadSelectAndOtherKeysThroughToWebView() {
        val passedThrough = listOf(
            KeyEvent.KEYCODE_DPAD_UP,
            KeyEvent.KEYCODE_DPAD_DOWN,
            KeyEvent.KEYCODE_DPAD_LEFT,
            KeyEvent.KEYCODE_DPAD_RIGHT,
            KeyEvent.KEYCODE_DPAD_CENTER,
            KeyEvent.KEYCODE_ENTER,
            KeyEvent.KEYCODE_VOLUME_UP,
        )
        for (keyCode in passedThrough) {
            assertEquals(WebKeyAction.PassThrough, RemoteKeyMapper.handleWebKey(keyCode, KeyEvent.ACTION_DOWN, 0))
        }
    }

    @Test
    fun buildsBackEscapeDispatchScript() {
        val script = RemoteKeyMapper.dispatchKeyScript(RemoteKeyMapper.BACK_DOM_KEY, "keydown")
        assertTrue(script.contains("key:'Escape'"))
        assertTrue(script.contains("code:'Escape'"))
        assertTrue(script.contains("repeat:false"))
        assertTrue(script.contains("cancelable:true"))
        assertTrue(script.contains("return e.defaultPrevented"))
    }
}
