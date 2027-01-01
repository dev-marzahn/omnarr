package dev.marzahn.omnarr.tv.toolchain

import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import org.w3c.dom.Element

private const val ANDROID_NAMESPACE = "http://schemas.android.com/apk/res/android"

private val WEB_VIEW_OFFLINE_SETTINGS = mapOf(
    "android.webkit.WebView.EnableSafeBrowsing" to "false",
    "android.webkit.WebView.MetricsOptOut" to "true",
)

internal fun waysOffTheDevice(mergedManifest: File): List<String> {
    val manifest = DocumentBuilderFactory.newInstance()
        .apply { isNamespaceAware = true }
        .newDocumentBuilder()
        .parse(mergedManifest)
        .documentElement
    val permissions = manifest.children("uses-permission") + manifest.children("uses-permission-sdk-23")
    val metaData = manifest.children("application")
        .flatMap { it.children("meta-data") }
        .associate { it.androidAttribute("name") to it.androidAttribute("value") }

    return buildList {
        if (permissions.any { it.androidAttribute("name") == "android.permission.INTERNET" }) {
            add("it holds the INTERNET permission")
        }
        WEB_VIEW_OFFLINE_SETTINGS.forEach { (name, required) ->
            val actual = metaData[name]
            if (actual != required) add("$name is ${actual ?: "missing"}, not $required")
        }
    }
}

private fun Element.children(tag: String): List<Element> =
    (0 until childNodes.length).map(childNodes::item).filterIsInstance<Element>().filter { it.tagName == tag }

private fun Element.androidAttribute(name: String): String = getAttributeNS(ANDROID_NAMESPACE, name)
