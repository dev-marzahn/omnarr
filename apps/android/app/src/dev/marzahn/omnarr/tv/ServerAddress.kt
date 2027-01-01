package dev.marzahn.omnarr.tv

import java.net.URI
import java.net.URISyntaxException

object ServerAddress {
    private const val HTTP_DEFAULT_PORT = 80
    private const val HTTPS_DEFAULT_PORT = 443
    private val WEB_SCHEMES = setOf("http", "https")
    private val HOME_PATHS = setOf("", "/watch")

    private data class Origin(val scheme: String, val host: String, val port: Int)

    private data class Location(val origin: Origin, val path: String)

    fun resolveCandidates(raw: String): List<String>? {
        val trimmed = raw.trim()
        val urls = when {
            trimmed.isEmpty() -> emptyList()
            trimmed.contains("://") -> listOf(trimmed)
            else -> listOf("https://$trimmed", "http://$trimmed")
        }
        val candidates = urls.mapNotNull(::normalizeWithScheme)
        return candidates.takeIf { it.isNotEmpty() && it.size == urls.size }
    }

    private fun normalizeWithScheme(url: String): String? {
        val uri = parseUri(url)
        val scheme = uri?.scheme?.lowercase()
        val host = uri?.host?.takeIf { it.isNotBlank() }
        if (uri == null || scheme !in WEB_SCHEMES || host == null) return null
        val portPart = if (uri.port != -1) ":${uri.port}" else ""
        val path = uri.rawPath.orEmpty().trimEnd('/')
        return "$scheme://$host$portPart$path"
    }

    fun watchUrl(baseUrl: String): String = "${baseUrl.trimEnd('/')}/watch"

    fun isSameOrigin(url: String?, baseUrl: String?): Boolean {
        val origin = locate(url)?.origin
        return origin != null && origin == locate(baseUrl)?.origin
    }

    fun isHomeUrl(url: String?, baseUrl: String): Boolean {
        if (url.isNullOrBlank()) return true
        val current = locate(url)
        val base = locate(baseUrl)
        return current != null && base != null && current.origin == base.origin &&
            current.path.removePrefix(base.path) in HOME_PATHS
    }

    fun buildUserAgent(defaultUserAgent: String, appVersion: String): String =
        listOf(defaultUserAgent.trim(), "OmnarrTV/$appVersion")
            .filter { it.isNotEmpty() }
            .joinToString(" ")

    private fun locate(url: String?): Location? = url?.let(::parseUri)?.let { uri ->
        val scheme = uri.scheme?.lowercase()
        val host = uri.host?.lowercase()
        if (scheme == null || host == null) {
            null
        } else {
            Location(Origin(scheme, host, effectivePort(scheme, uri.port)), uri.rawPath.orEmpty().trimEnd('/'))
        }
    }

    private fun parseUri(url: String): URI? = try {
        URI(url)
    } catch (_: URISyntaxException) {
        null
    }

    private fun effectivePort(scheme: String, port: Int): Int = when {
        port != -1 -> port
        scheme == "https" -> HTTPS_DEFAULT_PORT
        else -> HTTP_DEFAULT_PORT
    }
}
