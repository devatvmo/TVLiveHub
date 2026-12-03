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

    private fun sourceUrlIsStandalone(channel: JSONObject): Boolean = channel.optString("sourceUrl").isNotBlank()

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
                    // 频道可指定另一个已登记的官方来源平台；频道仍归属当前分组（如“卫视”），
                    // 实际播放则复用地方广电平台的网页、适配器和频道键。
                    val sourcePlatformId = c.optString("sourcePlatformId")
                    val sourcePlatform = if (sourcePlatformId.isNotBlank()) {
                        (0 until platforms.length()).map { platforms.getJSONObject(it) }
                            .firstOrNull { it.optString("id") == sourcePlatformId }
                    } else null
                    val sourceChannel = sourcePlatform?.optJSONArray("channels")?.let { sourceChannels ->
                        (0 until sourceChannels.length()).map { sourceChannels.getJSONObject(it) }
                            .firstOrNull {
                                it.optString("name") == c.optString("name") ||
                                    it.optString("displayName") == c.optString("displayName")
                            }
                    }
                    val sourceMode = c.optString("sourcePlayMode")
                    val channelPlayMode = sourceMode.ifBlank {
                        sourceChannel?.optString("playMode")?.takeIf { it.isNotBlank() } ?: c.optString("playMode", playMode)
                    }
                    val effectiveHomeUrl = c.optString("sourceUrl").ifBlank {
                        sourcePlatform?.optString("homeUrl")?.takeIf { it.isNotBlank() } ?: homeUrl
                    }
                    val effectiveAdapter = sourcePlatform?.optString("adapter")?.ifBlank { null } ?: adapter
                    val effectiveNamespace = sourcePlatform?.optString("namespace")?.ifBlank { null } ?: namespace
                    val effectiveFullscreen = sourcePlatform?.optString("webpageFullscreenAdapter")?.ifBlank { null }
                        ?: webpageFullscreenAdapter
                    val effectiveSelector = sourcePlatform?.optString("selector")?.ifBlank { null } ?: selector
                    val effectiveEnterBtn = sourcePlatform?.optString("enterFullscreenButton")?.ifBlank { null } ?: enterBtn
                    val effectivePassKey = sourcePlatform?.optBoolean("passChannelIdToAdapter", false) ?: passAdapterKey
                    val effectiveNeedLogin = sourcePlatform?.optBoolean("needLogin", false) ?: needLogin
                    val effectiveHosts = mutableListOf<String>()
                    val sourceHosts = c.optJSONArray("sourceMatchHosts") ?: sourcePlatform?.optJSONArray("matchHosts")
                    sourceHosts?.let { hosts ->
                        for (hostIndex in 0 until hosts.length()) {
                            val host = hosts.optString(hostIndex).trim()
                            if (host.isNotBlank()) effectiveHosts.add(host)
                        }
                    }
                    val backups = mutableListOf<String>()
                    (sourceChannel?.optJSONArray("urls") ?: c.optJSONArray("urls"))?.let { urls ->
                        for (k in 0 until urls.length()) backups.add(urls.optString(k))
                    }
                    val primary = if (channelPlayMode == "direct-url" || channelPlayMode == "webpage") {
                        backups.firstOrNull()?.also { backups.removeAt(0) } ?: effectiveHomeUrl
                    } else effectiveHomeUrl
                    val displayName = c.optString("displayName", c.optString("name"))
                    val channelKey = sourceChannel?.optString("id")?.takeIf { it.isNotBlank() }
                        ?: c.optString("id", j.toString())
                    result.add(
                        PlaybackChannel(
                            id = "${platform.optString("id")}-${c.optString("id", j.toString())}",
                            name = displayName,
                            group = province,
                            province = province,
                            officialPage = primary,
                            playMode = channelPlayMode,
                            selector = effectiveSelector,
                            enterFullscreenButton = effectiveEnterBtn,
                            namespace = if (sourceUrlIsStandalone(c)) "OfficialPage" else effectiveNamespace,
                            adapterAsset = if (sourceUrlIsStandalone(c)) null else effectiveAdapter,
                            webpageFullscreenAsset = if (channelPlayMode == "webpage" && !sourceUrlIsStandalone(c)) effectiveFullscreen else null,
                            adapterKey = channelKey.ifBlank { null },
                            passAdapterKey = effectivePassKey,
                            hideSelectors = sourcePlatform?.optString("hideSelectors")?.ifBlank { null } ?: hideSelectors,
                            backupUrls = backups,
                            trustedHosts = effectiveHosts,
                            needLogin = effectiveNeedLogin,
                            icon = sourcePlatform?.optString("icon")?.ifBlank { null } ?: platform.optString("icon").ifBlank { null }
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
