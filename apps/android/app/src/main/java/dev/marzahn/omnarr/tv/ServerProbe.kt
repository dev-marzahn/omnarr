package dev.marzahn.omnarr.tv

import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.cert.CertPathValidatorException
import java.security.cert.CertificateException
import javax.net.ssl.SSLPeerUnverifiedException

sealed interface ProbeOutcome {
    data object Ok : ProbeOutcome
    data object UntrustedCertificate : ProbeOutcome
    data object NotOmnarr : ProbeOutcome
    data class HttpError(val code: Int) : ProbeOutcome
    data object Unreachable : ProbeOutcome
}

sealed interface ConnectResult {
    data class Connected(val baseUrl: String) : ConnectResult
    data class Failed(val message: String) : ConnectResult
}

object ServerProbe {
    private const val MAX_BODY_BYTES = 65_536
    private const val OMNARR_MARKER = "omnarrVersion"
    private val ANSWERED = HttpURLConnection.HTTP_OK until HttpURLConnection.HTTP_BAD_REQUEST

    fun connect(
        displayAddress: String,
        candidates: List<String>,
        userAgent: String,
        timeoutMs: Int = 8_000,
    ): ConnectResult =
        resolveServer(displayAddress, candidates) { candidate -> probeOnce(candidate, userAgent, timeoutMs) }

    fun resolveServer(
        displayAddress: String,
        candidates: List<String>,
        probe: (String) -> ProbeOutcome,
    ): ConnectResult {
        var lastOutcome: ProbeOutcome = ProbeOutcome.Unreachable
        for ((index, candidate) in candidates.withIndex()) {
            val outcome = probe(candidate)
            if (outcome is ProbeOutcome.Ok) return ConnectResult.Connected(candidate)
            lastOutcome = outcome
            val canFallback = index < candidates.lastIndex &&
                (outcome is ProbeOutcome.Unreachable || outcome is ProbeOutcome.UntrustedCertificate)
            if (!canFallback) break
        }
        return ConnectResult.Failed(errorMessage(displayAddress, lastOutcome))
    }

    fun isOmnarrResponse(body: String): Boolean = body.contains(OMNARR_MARKER)

    fun probeOnce(baseUrl: String, userAgent: String, timeoutMs: Int = 8_000): ProbeOutcome {
        var connection: HttpURLConnection? = null
        return try {
            connection = (URL(ServerAddress.watchUrl(baseUrl)).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                instanceFollowRedirects = true
                setRequestProperty("User-Agent", userAgent)
            }
            val code = connection.responseCode
            if (code !in ANSWERED) return ProbeOutcome.HttpError(code)
            val body = readCapped(connection.inputStream)
            if (isOmnarrResponse(body)) ProbeOutcome.Ok else ProbeOutcome.NotOmnarr
        } catch (error: IOException) {
            if (isCertificateError(error)) ProbeOutcome.UntrustedCertificate else ProbeOutcome.Unreachable
        } finally {
            connection?.disconnect()
        }
    }

    fun isCertificateError(error: Throwable): Boolean {
        var current: Throwable? = error
        while (current != null) {
            if (
                current is CertificateException ||
                current is CertPathValidatorException ||
                current is SSLPeerUnverifiedException
            ) {
                return true
            }
            current = current.cause
        }
        return false
    }

    private fun errorMessage(address: String, outcome: ProbeOutcome): String = when (outcome) {
        ProbeOutcome.Ok -> ""
        ProbeOutcome.UntrustedCertificate ->
            "$address's certificate isn't trusted by this TV. Try the address with http://, or give the server a trusted certificate."
        ProbeOutcome.NotOmnarr -> "$address isn't an omnarr server."
        is ProbeOutcome.HttpError,
        ProbeOutcome.Unreachable,
        -> "Couldn't reach $address. Check the address and that the TV is on the same network."
    }

    private fun readCapped(stream: InputStream): String {
        val buffer = ByteArray(MAX_BODY_BYTES)
        var total = 0
        stream.use { input ->
            while (total < MAX_BODY_BYTES) {
                val read = input.read(buffer, total, MAX_BODY_BYTES - total)
                if (read <= 0) break
                total += read
            }
        }
        return String(buffer, 0, total, Charsets.UTF_8)
    }
}
