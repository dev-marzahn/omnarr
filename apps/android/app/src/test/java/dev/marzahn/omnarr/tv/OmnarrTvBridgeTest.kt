package dev.marzahn.omnarr.tv

import org.junit.Assert.assertEquals
import org.junit.Test

class OmnarrTvBridgeTest {
    @Test
    fun playbackSyncScriptClearsPlayingWhenVideoDetaches() {
        val harness = """
            const calls = [];
            const listeners = {};
            const videos = [];
            let observerCb = null;
            global.window = {
              OmnarrTV: { setPlaying: (v) => calls.push(v) },
              addEventListener: (ev, fn) => { (listeners['w:' + ev] ||= []).push(fn); },
            };
            global.document = {
              documentElement: {},
              querySelectorAll: (sel) => (sel === 'video' ? videos.slice() : []),
              addEventListener: (ev, fn) => { (listeners['d:' + ev] ||= []).push(fn); },
            };
            global.MutationObserver = function(cb) {
              observerCb = cb;
              this.observe = () => {};
            };
            ${OmnarrTvBridge.PLAYBACK_SYNC_SCRIPT}
            const video = { paused: false, ended: false };
            videos.push(video);
            listeners['d:play'].forEach((fn) => fn());
            videos.length = 0;
            observerCb();
            process.stdout.write(JSON.stringify(calls));
        """.trimIndent()
        val process = ProcessBuilder("node", "-e", harness).redirectErrorStream(true).start()
        val output = process.inputStream.bufferedReader().readText()
        assertEquals("node exited with error: $output", 0, process.waitFor())
        assertEquals("[false,true,false]", output)
    }
}
