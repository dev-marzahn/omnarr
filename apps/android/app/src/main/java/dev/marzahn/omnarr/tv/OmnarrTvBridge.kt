package dev.marzahn.omnarr.tv

import android.webkit.JavascriptInterface

class OmnarrTvBridge(
    private val onPlayingChanged: (Boolean) -> Unit,
    private val onChangeServer: () -> Unit,
) {
    @JavascriptInterface
    fun setPlaying(playing: Boolean) {
        onPlayingChanged(playing)
    }

    @JavascriptInterface
    fun changeServer() {
        onChangeServer()
    }

    companion object {
        const val NAME = "OmnarrTV"
        const val PLAYBACK_SYNC_SCRIPT =
            "(function(){if(window.__omnarrPlaybackBound)return;window.__omnarrPlaybackBound=true;function sync(){if(!window.OmnarrTV)return;var list=document.querySelectorAll('video');var playing=false;for(var i=0;i<list.length;i++){var v=list[i];if(!v.paused&&!v.ended){playing=true;break;}}window.OmnarrTV.setPlaying(playing);}['play','playing','pause','ended','emptied'].forEach(function(ev){document.addEventListener(ev,sync,true);});window.addEventListener('pagehide',sync);window.addEventListener('popstate',sync);if(typeof MutationObserver==='function'&&document.documentElement){new MutationObserver(sync).observe(document.documentElement,{childList:true,subtree:true});}sync();})();"
    }
}
