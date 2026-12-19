package dev.marzahn.omnarr.tv

import android.app.Activity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

class ErrorScreen(activity: Activity, onRetry: () -> Unit) {
    private val container: LinearLayout = activity.findViewById(R.id.error_container)
    private val detail: TextView = activity.findViewById(R.id.error_detail)
    private val retry: Button = activity.findViewById(R.id.error_retry)

    init {
        retry.setOnClickListener { onRetry() }
    }

    fun show(message: String) {
        detail.text = message
        container.visibility = View.VISIBLE
        retry.requestFocus()
    }

    fun hide() {
        container.visibility = View.GONE
    }
}
