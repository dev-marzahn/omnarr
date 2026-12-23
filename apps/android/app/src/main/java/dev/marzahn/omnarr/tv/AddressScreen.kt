package dev.marzahn.omnarr.tv

import android.app.Activity
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import java.util.concurrent.Executors

class AddressScreen(
    private val activity: Activity,
    private val userAgent: String,
    private val onConnected: (baseUrl: String) -> Unit,
) {
    private val container: LinearLayout = activity.findViewById(R.id.address_container)
    private val input: EditText = activity.findViewById(R.id.address_input)
    private val status: TextView = activity.findViewById(R.id.address_status)
    private val connect: Button = activity.findViewById(R.id.address_connect)
    private val probeExecutor = Executors.newSingleThreadExecutor()

    init {
        connect.setOnClickListener { submit() }
        input.setOnEditorActionListener { _, actionId, event ->
            val enterPressed = event?.keyCode == KeyEvent.KEYCODE_ENTER && event.action == KeyEvent.ACTION_DOWN
            val submits = actionId == EditorInfo.IME_ACTION_GO || actionId == EditorInfo.IME_ACTION_DONE || enterPressed
            if (submits) submit()
            submits
        }
    }

    fun show(prefill: String) {
        input.setText(prefill)
        input.setSelection(prefill.length)
        resetConnect()
        status.text = ""
        container.visibility = View.VISIBLE
        input.requestFocus()
    }

    fun hide() {
        closeKeyboard()
        container.visibility = View.GONE
    }

    fun destroy() {
        probeExecutor.shutdownNow()
    }

    private fun closeKeyboard() {
        activity.getSystemService(InputMethodManager::class.java).hideSoftInputFromWindow(input.windowToken, 0)
    }

    private fun submit() {
        closeKeyboard()
        if (!connect.isEnabled) return
        val raw = input.text.toString().trim()
        val candidates = ServerAddress.resolveCandidates(raw)
        if (candidates == null) showFailure(activity.getString(R.string.address_invalid)) else probe(raw, candidates)
    }

    private fun probe(raw: String, candidates: List<String>) {
        connect.isEnabled = false
        connect.text = activity.getString(R.string.address_connecting)
        status.text = ""
        probeExecutor.execute {
            val result = ServerProbe.connect(raw, candidates, userAgent)
            activity.runOnUiThread {
                if (!activity.isDestroyed && !activity.isFinishing) showResult(result)
            }
        }
    }

    private fun showResult(result: ConnectResult) {
        resetConnect()
        when (result) {
            is ConnectResult.Connected -> {
                status.text = ""
                onConnected(result.baseUrl)
            }
            is ConnectResult.Failed -> showFailure(result.message)
        }
    }

    private fun showFailure(message: String) {
        status.setTextColor(activity.getColor(R.color.tv_error))
        status.text = message
    }

    private fun resetConnect() {
        connect.isEnabled = true
        connect.text = activity.getString(R.string.address_continue)
    }
}
