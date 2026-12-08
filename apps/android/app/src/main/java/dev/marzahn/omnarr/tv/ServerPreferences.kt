package dev.marzahn.omnarr.tv

import android.content.Context

class ServerPreferences(context: Context) {
    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun load(): String? = prefs.getString(KEY_SERVER_URL, null)?.takeIf { it.isNotBlank() }

    fun save(baseUrl: String) {
        prefs.edit().putString(KEY_SERVER_URL, baseUrl).apply()
    }

    companion object {
        private const val PREFS_NAME = "omnarr_tv"
        private const val KEY_SERVER_URL = "server_url"
    }
}
