package dev.marzahn.omnarr.tv.walk

import android.view.KeyEvent

internal enum class RemoteKey(val code: Int) {
    UP(KeyEvent.KEYCODE_DPAD_UP),
    DOWN(KeyEvent.KEYCODE_DPAD_DOWN),
    CENTER(KeyEvent.KEYCODE_DPAD_CENTER),
    BACK(KeyEvent.KEYCODE_BACK),
}
