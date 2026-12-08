package dev.marzahn.omnarr.tv

import java.net.URI
import java.net.URISyntaxException

object ServerAddress {
    fun resolveCandidates(raw: String): List<String>? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return null
        if (trimmed.contains("://")) {
            val normalized = normalizeWithScheme(trimmed) ?: return null
            return listOf(normalized)
        }
        val httpsUrl = normalizeWithScheme("https://$trimmed") ?: return null
        val httpUrl = normalizeWithScheme("http://$trimmed") ?: return null
        return listOf(httpsUrl, httpUrl)
    }

    private fun normalizeWithScheme(url: String): String? {
        val uri = parseUri(url) ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        if (scheme != "http" && scheme != "https") return null
        val host = uri.host?.takeIf { it.isNotBlank() } ?: return null
        val portPart = if (uri.port != -1) ":${uri.port}" else ""
        val path = (uri.rawPath ?: "").trimEnd('/')
        return "$scheme://$host$portPart$path"
    }

    fun watchUrl(baseUrl: String): String = "${baseUrl.trimEnd('/')}/watch"

    fun isSameOrigin(url: String?, baseUrl: String?): Boolean =
        parseSameOriginPair(url, baseUrl) != null

    fun isHomeUrl(url: String?, baseUrl: String): Boolean {
        if (url.isNullOrBlank()) return true
        val (current, base) = parseSameOriginPair(url, baseUrl) ?: return false
        val basePath = (base.rawPath ?: "").trimEnd('/')
        val currentPath = (current.rawPath ?: "").trimEnd('/')
        val relative = if (basePath.isNotEmpty() && currentPath.startsWith(basePath)) {
            currentPath.removePrefix(basePath)
        } else {
            currentPath
        }
        return relative.isEmpty() || relative == "/watch"
    }

    fun buildUserAgent(defaultUserAgent: String, appVersion: String): String =
        listOf(defaultUserAgent.trim(), "OmnarrTV/$appVersion")
            .filter { it.isNotEmpty() }
            .joinToString(" ")

    private fun parseSameOriginPair(url: String?, baseUrl: String?): Pair<URI, URI>? {
        if (url.isNullOrBlank() || baseUrl.isNullOrBlank()) return null
        val current = parseUri(url) ?: return null
        val base = parseUri(baseUrl) ?: return null
        val schemeA = current.scheme?.lowercase() ?: return null
        val schemeB = base.scheme?.lowercase() ?: return null
        if (schemeA != schemeB) return null
        val hostA = current.host?.lowercase() ?: return null
        val hostB = base.host?.lowercase() ?: return null
        if (hostA != hostB) return null
        if (effectivePort(schemeA, current.port) != effectivePort(schemeB, base.port)) return null
        return current to base
    }

    private fun parseUri(url: String): URI? = try {
        URI(url)
    } catch (_: URISyntaxException) {
        null
    }

    private fun effectivePort(scheme: String, port: Int): Int {
        if (port != -1) return port
        return if (scheme == "https") 443 else 80
    }
}
