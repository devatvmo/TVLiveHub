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
        try {
            val json = appContext.assets.open("manifest.json").bufferedReader().use { it.readText() }
            val root = JSONObject(json)
            val platforms = root.optJSONArray("platforms") ?: JSONArray()
            for (i in 0 until platforms.length()) {
                val platform = platforms.getJSONObject(i)
                val playMode = platform.optString("playMode", "in-page-switch")
                val namespace = platform.optString("namespace", "TVLive")
                val adapter = platform.optString("adapter").ifBlank { null }
                val selector = platform.optString("selector").ifBlank { null }
                val enterBtn = platform.optString("enterFullscreenButton").ifBlank { null }
                val homeUrl = platform.optString("homeUrl")
                // 陕西等页面用 data-num/tag 标识频道时，displayName 无法精确匹配；
                // 平台显式声明后才把 manifest 的原始 channel id 传给 adapter。
                val passAdapterKey = platform.optBoolean("passChannelIdToAdapter", false)
                val hideSelectors = platform.optString("hideSelectors").ifBlank { null }
                val province = platform.optString("name", platform.optString("id"))
                val channels = platform.optJSONArray("channels") ?: continue
                for (j in 0 until channels.length()) {
                    val c = channels.getJSONObject(j)
                    val backups = mutableListOf<String>()
                    c.optJSONArray("urls")?.let { urls ->
                        for (k in 0 until urls.length()) backups.add(urls.optString(k))
                    }
                    val primary = if (playMode == "direct-url") {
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
                            playMode = playMode,
                            selector = selector,
                            enterFullscreenButton = enterBtn,
                            namespace = namespace,
                            adapterAsset = adapter,
                            adapterKey = channelKey.ifBlank { null },
                            passAdapterKey = passAdapterKey,
                            hideSelectors = hideSelectors,
                            backupUrls = backups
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
