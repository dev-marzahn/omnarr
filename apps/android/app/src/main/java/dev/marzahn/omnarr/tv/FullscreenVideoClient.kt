package dev.marzahn.omnarr.tv

import android.view.View
import android.webkit.WebChromeClient
import android.widget.FrameLayout

class FullscreenVideoClient(
    private val container: FrameLayout,
    private val onChanged: (showing: Boolean) -> Unit,
) : WebChromeClient() {
    private var shown: Pair<View, CustomViewCallback>? = null

    val isShowing: Boolean
        get() = shown != null

    override fun onShowCustomView(view: View, callback: CustomViewCallback) {
        if (isShowing) {
            callback.onCustomViewHidden()
        } else {
            shown = view to callback
            container.addView(view)
            container.visibility = View.VISIBLE
            onChanged(true)
        }
    }

    override fun onHideCustomView() {
        val (view, callback) = shown ?: return
        container.removeView(view)
        container.visibility = View.GONE
        shown = null
        callback.onCustomViewHidden()
        onChanged(false)
    }
}
