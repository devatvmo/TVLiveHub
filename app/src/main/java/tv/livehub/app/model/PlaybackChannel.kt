package tv.livehub.app.model

/**
 * Runtime channel carrying everything the web playback layer needs.
 * Built from assets/manifest.json plus user-added channels from settings.
 */
data class PlaybackChannel(
    val id: String,
    val name: String,
    val group: String = "",
    val province: String = "",
    val officialPage: String = "",
    val playMode: String = "direct-url",
    val selector: String? = null,
    val enterFullscreenButton: String? = null,
    val namespace: String = "DirectLive",
    val adapterAsset: String? = null,
    /** 原站网页模式可选的播放器布局适配脚本（仅调整布局，不接管媒体流）。 */
    val webpageFullscreenAsset: String? = null,
    /** manifest 里每个频道的原始 id（如陕西 data-num: star/1/2/...），供适配器精确匹配。 */
    val adapterKey: String? = null,
    /** 仅对明确声明的平台把 adapterKey 作为 id 传给 adapter，避免改动 v4.3 老脚本的既有入参语义。 */
    val passAdapterKey: Boolean = false,
    /** direct-url 平台需要额外隐藏的遮罩/浮层选择器（如山东 #mask），留空则不注入。 */
    val hideSelectors: String? = null,
    val backupUrls: List<String> = emptyList(),
    /** Official hosts allowed for top-level redirects from a platform's own live page. */
    val trustedHosts: List<String> = emptyList(),
    val needLogin: Boolean = false,
    val icon: String? = null,
    val isCustom: Boolean = false
) {
    val allUrls: List<String>
        get() = listOf(officialPage) + backupUrls.filter { it.isNotBlank() && it != officialPage }
}
