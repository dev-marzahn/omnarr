package dev.marzahn.omnarr.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.security.cert.CertificateException
import javax.net.ssl.SSLHandshakeException
import javax.net.ssl.SSLPeerUnverifiedException

class ServerProbeTest {
    @Test
    fun bareAddressUsesHttpsWhenItAnswers() {
        val candidates = ServerAddress.resolveCandidates("omnarr.example.com")!!
        val probed = mutableListOf<String>()
        val result = ServerProbe.resolveServer("omnarr.example.com", candidates) { url ->
            probed.add(url)
            ProbeOutcome.Ok
        }
        assertEquals(ConnectResult.Connected("https://omnarr.example.com"), result)
        assertEquals(listOf("https://omnarr.example.com"), probed)
    }

    @Test
    fun bareAddressFallsBackToHttpWhenHttpsDoesNotAnswer() {
        val candidates = ServerAddress.resolveCandidates("192.168.1.20:3000")!!
        val probed = mutableListOf<String>()
        val result = ServerProbe.resolveServer("192.168.1.20:3000", candidates) { url ->
            probed.add(url)
            if (url.startsWith("https://")) ProbeOutcome.Unreachable else ProbeOutcome.Ok
        }
        assertEquals(ConnectResult.Connected("http://192.168.1.20:3000"), result)
        assertEquals(listOf("https://192.168.1.20:3000", "http://192.168.1.20:3000"), probed)
    }

    @Test
    fun bareAddressFallsBackToHttpWhenHttpsCertificateIsUntrusted() {
        val candidates = ServerAddress.resolveCandidates("192.168.1.20:3000")!!
        val probed = mutableListOf<String>()
        val result = ServerProbe.resolveServer("192.168.1.20:3000", candidates) { url ->
            probed.add(url)
            if (url.startsWith("https://")) ProbeOutcome.UntrustedCertificate else ProbeOutcome.Ok
        }
        assertEquals(ConnectResult.Connected("http://192.168.1.20:3000"), result)
        assertEquals(listOf("https://192.168.1.20:3000", "http://192.168.1.20:3000"), probed)
    }

    @Test
    fun bareAddressFailsWhenNeitherHttpsNorHttpAnswers() {
        val candidates = ServerAddress.resolveCandidates("192.168.1.20:3000")!!
        val result = ServerProbe.resolveServer("192.168.1.20:3000", candidates) { ProbeOutcome.Unreachable }
        assertEquals(
            ConnectResult.Failed(
                "Couldn't reach 192.168.1.20:3000. Check the address and that the TV is on the same network.",
            ),
            result,
        )
    }

    @Test
    fun explicitHttpsWithUntrustedCertificateReturnsDedicatedMessageWithoutFallback() {
        val candidates = ServerAddress.resolveCandidates("https://192.168.1.20:3000")!!
        val probed = mutableListOf<String>()
        val result = ServerProbe.resolveServer("https://192.168.1.20:3000", candidates) { url ->
            probed.add(url)
            ProbeOutcome.UntrustedCertificate
        }
        assertEquals(
            ConnectResult.Failed(
                "https://192.168.1.20:3000's certificate isn't trusted by this TV. " +
                    "Try the address with http://, or give the server a trusted certificate.",
            ),
            result,
        )
        assertEquals(listOf("https://192.168.1.20:3000"), probed)
    }

    @Test
    fun rejectsNonOmnarrServerAndMatchesNuxtSpaShellFixture() {
        val candidates = ServerAddress.resolveCandidates("http://192.168.1.20:8080")!!
        val result = ServerProbe.resolveServer("http://192.168.1.20:8080", candidates) { ProbeOutcome.NotOmnarr }
        assertEquals(ConnectResult.Failed("http://192.168.1.20:8080 isn't an omnarr server."), result)
        val nuxtSpaShellFixture = """
            <!DOCTYPE html>
            <html>
            <head><link rel="icon" type="image/svg+xml" href="/favicon.svg"></head>
            <body>
            <div id="__nuxt"></div>
            <script>window.__NUXT__={};window.__NUXT__.config={public:{convexUrl:"",convexSiteUrl:"",streamUrl:"",omnarrVersion:""},app:{baseURL:"/"}}</script>
            </body>
            </html>
        """.trimIndent()
        assertTrue(ServerProbe.isOmnarrResponse(nuxtSpaShellFixture))
        assertFalse(ServerProbe.isOmnarrResponse("<html><title>qBittorrent WebUI</title></html>"))
    }

    @Test
    fun explicitHttpDoesNotTryHttps() {
        val candidates = ServerAddress.resolveCandidates("http://192.168.1.20:3000")!!
        val probed = mutableListOf<String>()
        val result = ServerProbe.resolveServer("http://192.168.1.20:3000", candidates) { url ->
            probed.add(url)
            ProbeOutcome.HttpError(502)
        }
        assertEquals(
            ConnectResult.Failed(
                "Couldn't reach http://192.168.1.20:3000. Check the address and that the TV is on the same network.",
            ),
            result,
        )
        assertEquals(listOf("http://192.168.1.20:3000"), probed)
    }

    @Test
    fun classifiesCertificateExceptionsInCauseChain() {
        val wrapped = SSLHandshakeException("Handshake failed").apply {
            initCause(CertificateException("Self-signed"))
        }
        assertTrue(ServerProbe.isCertificateError(wrapped))
        assertTrue(ServerProbe.isCertificateError(SSLPeerUnverifiedException("Hostname mismatch")))
        assertFalse(ServerProbe.isCertificateError(IOException("Connection refused")))
    }
}
