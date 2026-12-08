package dev.marzahn.omnarr.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ServerAddressTest {
    @Test
    fun resolvesBareAddressToHttpsThenHttp() {
        assertEquals(
            listOf("https://192.168.1.20:3000", "http://192.168.1.20:3000"),
            ServerAddress.resolveCandidates("192.168.1.20:3000"),
        )
    }

    @Test
    fun resolvesExplicitSchemeToSingleCandidate() {
        assertEquals(
            listOf("https://omnarr.example.com"),
            ServerAddress.resolveCandidates("  HTTPS://omnarr.example.com///  "),
        )
        assertEquals(
            listOf("http://192.168.1.20:3000/app"),
            ServerAddress.resolveCandidates("http://192.168.1.20:3000/app/"),
        )
    }

    @Test
    fun rejectsInvalidAddresses() {
        assertNull(ServerAddress.resolveCandidates(""))
        assertNull(ServerAddress.resolveCandidates("   "))
        assertNull(ServerAddress.resolveCandidates("ftp://192.168.1.20:3000"))
        assertNull(ServerAddress.resolveCandidates("http://:3000"))
        assertNull(ServerAddress.resolveCandidates("http://bad host"))
    }

    @Test
    fun buildsWatchUrl() {
        assertEquals("http://192.168.1.20:3000/watch", ServerAddress.watchUrl("http://192.168.1.20:3000"))
        assertEquals("https://omnarr.example.com/watch", ServerAddress.watchUrl("https://omnarr.example.com/"))
    }

    @Test
    fun checksSameOrigin() {
        assertTrue(ServerAddress.isSameOrigin("http://192.168.1.20:3000/watch", "http://192.168.1.20:3000"))
        assertTrue(ServerAddress.isSameOrigin("https://omnarr.example.com:443/watch", "https://omnarr.example.com"))
        assertFalse(ServerAddress.isSameOrigin("https://evil.example.com/watch", "https://omnarr.example.com"))
        assertFalse(ServerAddress.isSameOrigin("http://192.168.1.20:8080/", "http://192.168.1.20:3000"))
        assertFalse(ServerAddress.isSameOrigin(null, "http://192.168.1.20:3000"))
    }

    @Test
    fun detectsHomeUrls() {
        val base = "http://192.168.1.20:3000"
        assertTrue(ServerAddress.isHomeUrl("http://192.168.1.20:3000/watch", base))
        assertTrue(ServerAddress.isHomeUrl("http://192.168.1.20:3000/watch/", base))
        assertTrue(ServerAddress.isHomeUrl("http://192.168.1.20:3000/watch?tv=1", base))
        assertTrue(ServerAddress.isHomeUrl("http://192.168.1.20:3000/", base))
        assertTrue(ServerAddress.isHomeUrl(null, base))
        assertFalse(ServerAddress.isHomeUrl("http://192.168.1.20:3000/watch/work-123", base))
        assertFalse(ServerAddress.isHomeUrl("http://192.168.1.20:3000/watch/play/item-1", base))
        assertFalse(ServerAddress.isHomeUrl("http://other.local:3000/watch", base))
    }

    @Test
    fun appendsUserAgentToken() {
        assertEquals(
            "Mozilla/5.0 (Linux; Android 14) OmnarrTV/100.1.0",
            ServerAddress.buildUserAgent("Mozilla/5.0 (Linux; Android 14)", "100.1.0"),
        )
        assertEquals("OmnarrTV/100.1.0", ServerAddress.buildUserAgent("", "100.1.0"))
        assertEquals("OmnarrTV/100.1.0", ServerAddress.buildUserAgent("   ", "100.1.0"))
    }
}
