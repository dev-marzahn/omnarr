package dev.marzahn.omnarr.tv

import android.view.KeyEvent

sealed interface WebKeyAction {
    data class DispatchJs(val domKey: String, val eventType: String, val repeat: Boolean) : WebKeyAction
    data object TriggerBack : WebKeyAction
    data object Consume : WebKeyAction
    data object PassThrough : WebKeyAction
}

object RemoteKeyMapper {
    const val BACK_DOM_KEY = "Escape"

    val MEDIA_KEYS: Map<Int, String> = mapOf(
        KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE to "MediaPlayPause",
        KeyEvent.KEYCODE_MEDIA_PLAY to "MediaPlay",
        KeyEvent.KEYCODE_MEDIA_PAUSE to "MediaPause",
        KeyEvent.KEYCODE_MEDIA_REWIND to "MediaRewind",
        KeyEvent.KEYCODE_MEDIA_FAST_FORWARD to "MediaFastForward",
    )

    fun handleWebKey(keyCode: Int, action: Int, repeatCount: Int): WebKeyAction {
        val domKey = MEDIA_KEYS[keyCode]
        return when {
            keyCode == KeyEvent.KEYCODE_BACK -> backKey(action, repeatCount)
            domKey != null -> mediaKey(domKey, action, repeatCount)
            else -> WebKeyAction.PassThrough
        }
    }

    private fun backKey(action: Int, repeatCount: Int): WebKeyAction = when (action) {
        KeyEvent.ACTION_DOWN -> if (repeatCount == 0) WebKeyAction.TriggerBack else WebKeyAction.Consume
        KeyEvent.ACTION_UP -> WebKeyAction.Consume
        else -> WebKeyAction.PassThrough
    }

    private fun mediaKey(domKey: String, action: Int, repeatCount: Int): WebKeyAction = when (action) {
        KeyEvent.ACTION_DOWN -> WebKeyAction.DispatchJs(domKey, "keydown", repeatCount > 0)
        KeyEvent.ACTION_UP -> WebKeyAction.DispatchJs(domKey, "keyup", false)
        else -> WebKeyAction.PassThrough
    }

    fun dispatchKeyScript(domKey: String, eventType: String, repeat: Boolean = false): String =
        "(function(){var t=document.activeElement||document;var e=new KeyboardEvent('$eventType',{key:'$domKey',code:'$domKey',repeat:$repeat,bubbles:true,cancelable:true});t.dispatchEvent(e);return e.defaultPrevented;})();"
}
