package tv.livehub.app.data

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import tv.livehub.app.model.PlaybackChannel

/**
 * Loads assets/manifest.json and merges user-created channels from the settings screen.
 * Falls back to a built-in minimal list if the manifest is missing or malformed.
 */
class ManifestRepository(context: Context) {
    private val appContext = context.applicationContext
    private val store = ChannelConfigStore(appContext)

    fun loadChannels(): List<PlaybackChannel> {
        val result = mutableListOf<PlaybackChannel>()
        // A platform can expose its original website as a fallback entry. Deduplicate shared portals.
        val websiteUrls = mutableSetOf<String>()
        try {
            val json = appContext.assets.open("manifest.json").bufferedReader().use { it.readText() }
            val root = JSONObject(json)
            val platforms = root.optJSONArray("platforms") ?: JSONArray()
            for (i in 0 until platforms.length()) {
                val platform = platforms.getJSONObject(i)
                val playMode = platform.optString("playMode", "in-page-switch")
                val namespace = platform.optString("namespace", "TVLive")
                val adapter = platform.optString("adapter").ifBlank { null }
                val webpageFullscreenAdapter = platform.optString("webpageFullscreenAdapter").ifBlank { null }
                val selector = platform.optString("selector").ifBlank { null }
                val enterBtn = platform.optString("enterFullscreenButton").ifBlank { null }
                val homeUrl = platform.optString("homeUrl")
                val trustedHosts = mutableListOf<String>()
                platform.optJSONArray("matchHosts")?.let { hosts ->
                    for (hostIndex in 0 until hosts.length()) {
                        val host = hosts.optString(hostIndex).trim()
                        if (host.isNotBlank()) trustedHosts.add(host)
                    }
                }
                val needLogin = platform.optBoolean("needLogin", false)
                // 陕西等页面用 data-num/tag 标识频道时，displayName 无法精确匹配；
                // 平台显式声明后才把 manifest 的原始 channel id 传给 adapter。
                val passAdapterKey = platform.optBoolean("passChannelIdToAdapter", false)
                val hideSelectors = platform.optString("hideSelectors").ifBlank { null }
                val province = platform.optString("name", platform.optString("id"))
                // A website can be included even before its internal channel list is understood.
                val channels = platform.optJSONArray("channels") ?: JSONArray()
                for (j in 0 until channels.length()) {
                    val c = channels.getJSONObject(j)
                    // 频道级 playMode 可覆盖平台级：同一平台内部分频道走独立 H5 直达页
                    // （如央视频卫视有官方 pid 的频道），其余仍走平台适配器点选。
                    val channelPlayMode = c.optString("playMode", playMode)
                    val backups = mutableListOf<String>()
                    c.optJSONArray("urls")?.let { urls ->
                        for (k in 0 until urls.length()) backups.add(urls.optString(k))
                    }
                    val primary = if (channelPlayMode == "direct-url" || channelPlayMode == "webpage") {
                        backups.firstOrNull()?.also { backups.removeAt(0) } ?: homeUrl
                    } else {
                        homeUrl
                    }
                    val displayName = c.optString("displayName", c.optString("name"))
                    val channelKey = c.optString("id", j.toString())
                    result.add(
                        PlaybackChannel(
                            id = "${platform.optString("id")}-$channelKey",
                            name = displayName,
                            group = province,
                            province = province,
                            officialPage = primary,
                            playMode = channelPlayMode,
                            selector = selector,
                            enterFullscreenButton = enterBtn,
                            namespace = namespace,
                            adapterAsset = adapter,
                            webpageFullscreenAsset = if (channelPlayMode == "webpage") webpageFullscreenAdapter else null,
                            adapterKey = channelKey.ifBlank { null },
                            passAdapterKey = passAdapterKey,
                            hideSelectors = hideSelectors,
                            backupUrls = backups,
                            trustedHosts = trustedHosts,
                            needLogin = needLogin,
                            icon = platform.optString("icon").ifBlank { null }
                        )
                    )
                }
                // Open the broadcaster's own player and channel controls inside native WebView.
                if (platform.optBoolean("webpageEntry", false) &&
                    homeUrl.isNotBlank() && websiteUrls.add(homeUrl)
                ) {
                    result.add(
                        PlaybackChannel(
                            id = "${platform.optString("id")}-official-webpage",
                            name = platform.optString("webpageEntryName", "官方网站直播页"),
                            group = province,
                            province = province,
                            officialPage = homeUrl,
                            playMode = "webpage",
                            namespace = "OfficialPage",
                            webpageFullscreenAsset = webpageFullscreenAdapter,
                            trustedHosts = trustedHosts,
                            needLogin = needLogin,
                            icon = platform.optString("icon").ifBlank { null }
                        )
                    )
                }
            }
        } catch (e: Exception) {
            // Manifest missing or malformed: keep the app usable with custom channels only.
        }
        result.addAll(store.customPlaybackChannels())
        return result
    }
}
