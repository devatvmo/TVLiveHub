package tv.livehub.app.player

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.net.http.SslError
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.SslErrorHandler
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.WebChromeClient
import android.widget.FrameLayout
import androidx.compose.foundation.background
import org.json.JSONObject
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import tv.livehub.app.model.PlaybackChannel
import tv.livehub.app.model.PlaybackType

/**
 * 全站仅提供 HTTP（HTTPS 握手失败）的官方直播域名白名单。
 * 仅这些 host 允许 http scheme 主框架加载；其余平台仍强制 https。
 * 目前只有陕西 snrtv.com / cnwest.com（live.snrtv.com、res.cnwest.com、radio.snrtv.com）。
 */
private val HTTP_ONLY_HOSTS = listOf("snrtv.com", "cnwest.com")

private tailrec fun findActivity(context: Context): Activity? = when (context) {
    is Activity -> context
    is ContextWrapper -> findActivity(context.baseContext)
    else -> null
}

/**
 * A single active playback surface is mounted by the TV screen.
 * The caller keys this composable by channel ID so the previous engine is disposed
 * before the next channel is mounted.
 */
@Composable
fun LivePlaybackSurface(
    url: String,
    playbackType: PlaybackType,
    modifier: Modifier = Modifier,
    onFirstFrame: () -> Unit,
    onError: (String) -> Unit
) {
    when (playbackType) {
        PlaybackType.MEDIA3_HLS, PlaybackType.MEDIA3_DASH ->
            Media3Surface(url, modifier, onFirstFrame, onError)
        PlaybackType.OFFICIAL_WEBVIEW ->
            OfficialWebViewSurface(url, modifier, onFirstFrame, onError)
        PlaybackType.OFFICIAL_APP ->
            UnsupportedSurface(modifier, "该官方内容需要通过官方应用播放")
    }
}

/**
 * Config-driven entry point. Routes by the channel's playMode:
 *  - direct-url: load the channel URL, inject the thin template with placeholders filled.
 *  - in-page-switch: load the platform home page, inject its adapter.js then switchTo.
 */
@Composable
fun LivePlaybackSurface(
    channel: PlaybackChannel,
    modifier: Modifier = Modifier,
    onFirstFrame: () -> Unit,
    onError: (String) -> Unit,
    onPageReady: () -> Unit = {}
) {
    ConfigDrivenWebViewSurface(channel, modifier, onFirstFrame, onError, onPageReady)
}

@Composable
private fun Media3Surface(
    url: String,
    modifier: Modifier,
    onFirstFrame: () -> Unit,
    onError: (String) -> Unit
) {
    val context = LocalContext.current
    val firstFrameCallback by rememberUpdatedState(onFirstFrame)
    val errorCallback by rememberUpdatedState(onError)
    val player = remember(url) {
        ExoPlayer.Builder(context).build().apply {
            volume = 0f
            setMediaItem(MediaItem.fromUri(url))
        }
    }

    DisposableEffect(player) {
        val listener = object : Player.Listener {
            override fun onRenderedFirstFrame() {
                player.volume = 1f
                firstFrameCallback()
            }

            override fun onPlayerError(error: PlaybackException) {
                player.volume = 0f
                errorCallback("直播播放失败：${error.errorCodeName}")
            }
        }
        player.addListener(listener)
        player.playWhenReady = true
        player.prepare()
        onDispose {
            player.volume = 0f
            player.removeListener(listener)
            player.stop()
            player.release()
        }
    }

    AndroidView(
        modifier = modifier.background(Color.Black),
        factory = { viewContext ->
            PlayerView(viewContext).apply {
                useController = false
                setShowBuffering(PlayerView.SHOW_BUFFERING_NEVER)
                layoutParams = ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
                this.player = player
            }
        },
        update = { it.player = player }
    )
}

private class FirstFrameBridge(
    private val callback: () -> Unit
) {
    @JavascriptInterface
    fun onFirstFrame() {
        Handler(Looper.getMainLooper()).post { callback() }
    }
}

/** Native bridge used by the direct-url thin template (window.main.*). */
private class MainBridge(
    private val onPlaying: () -> Unit,
    private val onVideoSize: (Int, Int) -> Unit,
    private val onEnterFullscreen: () -> Unit,
    private val onLoadUrl: (String) -> Unit
) {
    @JavascriptInterface fun notifyPlaying() {
        Handler(Looper.getMainLooper()).post { onPlaying() }
    }
    @JavascriptInterface fun setVideoSize(width: Int, height: Int) {
        Handler(Looper.getMainLooper()).post { onVideoSize(width, height) }
    }
    @JavascriptInterface fun schemeEnterFullscreen() {
        Handler(Looper.getMainLooper()).post { onEnterFullscreen() }
    }
    @JavascriptInterface fun loadUrl(url: String) {
        // Only a manifest-trusted official top-level destination can be loaded by the bridge.
        Handler(Looper.getMainLooper()).post { onLoadUrl(url) }
    }
}

private fun readAsset(context: android.content.Context, path: String): String? = try {
    context.assets.open(path).bufferedReader().use { it.readText() }
} catch (e: Exception) {
    null
}

/** Fills the four placeholders in the direct-url template. */
private fun fillDirectTemplate(
    template: String,
    channel: PlaybackChannel
): String = template
    .replace("%selector%", channel.selector ?: "video")
    .replace("%enter_fullscreen_button%", channel.enterFullscreenButton ?: "null")
    .replace("%playing_check_enabled%", "true")
    .replace("%namespace%", channel.namespace)
    .replace("%hide_selectors%", channel.hideSelectors
        ?.split(",")
        ?.map { it.trim() }
        ?.filter { it.isNotBlank() }
        ?.joinToString(",", "[", "]") { JSONObject.quote(it) }
        ?: "[]")

@Composable
private fun ConfigDrivenWebViewSurface(
    channel: PlaybackChannel,
    modifier: Modifier,
    onFirstFrame: () -> Unit,
    onError: (String) -> Unit,
    onPageReady: () -> Unit
) {
    val context = LocalContext.current
    val frameCallback by rememberUpdatedState(onFirstFrame)
    val errorCallback by rememberUpdatedState(onError)
    val pageReadyCallback by rememberUpdatedState(onPageReady)
    var sourceIndex by remember(channel.id) { mutableIntStateOf(0) }
    val currentUrl = channel.allUrls.getOrNull(sourceIndex) ?: channel.officialPage
    var loading by remember(channel.id, sourceIndex) { mutableStateOf(true) }
    var pageError by remember(channel.id, sourceIndex) { mutableStateOf(false) }
    // 全屏层直接挂到 Activity 的 DecorView，而不是嵌在 Compose 的 AndroidView 内部；
    // 部分电视盒子的网页播放器会受 Compose/AndroidView 裁剪，导致有画面声音但全屏层不可见。
    val activity = remember(context) { findActivity(context) }
    val windowRoot = remember(activity) { activity?.window?.decorView as? ViewGroup }
    val fullscreenHost = remember(channel.id) { mutableStateOf<FrameLayout?>(null) }
    val fullscreenLayer = remember(channel.id) {
        FrameLayout(context).apply {
            setBackgroundColor(android.graphics.Color.BLACK)
            visibility = View.GONE
            clipChildren = false
            clipToPadding = false
        }
    }
    val customView = remember(channel.id) { mutableStateOf<View?>(null) }
    val customViewCallback = remember(channel.id) { mutableStateOf<WebChromeClient.CustomViewCallback?>(null) }

    fun resolveFullscreenHost(): ViewGroup? {
        val root = windowRoot
        if (root != null) {
            if (fullscreenLayer.parent !== root) {
                (fullscreenLayer.parent as? ViewGroup)?.removeView(fullscreenLayer)
                root.addView(fullscreenLayer, ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                ))
            }
            fullscreenLayer.visibility = View.VISIBLE
            fullscreenLayer.bringToFront()
            return fullscreenLayer
        }
        return fullscreenHost.value
    }

    fun mountFullscreenView(view: View) {
        val host = resolveFullscreenHost() ?: return
        (view.parent as? ViewGroup)?.takeIf { it !== host }?.removeView(view)
        if (view.parent !== host) host.addView(view, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT
        ))
        // 全屏画面只负责显示，不抢占 Activity 的遥控器焦点。
        view.isFocusable = false
        view.isFocusableInTouchMode = false
        view.bringToFront()
    }
    // Host permissions come from the curated platform manifest, not a hard-coded app-wide list.
    val allowedHosts = remember(channel.id, channel.trustedHosts, currentUrl) {
        (channel.trustedHosts + listOfNotNull(android.net.Uri.parse(currentUrl).host))
            .map { it.trim().lowercase().removePrefix("www.") }
            .filter { it.isNotBlank() }
            .distinct()
    }

    val webView = remember(channel.id) {
        WebView(context).apply {
            val pageWebView = this
            // 所有直播模式都由 Activity 统一接管遥控器方向键，网页不参与焦点导航。
            isFocusable = false
            isFocusableInTouchMode = false
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.useWideViewPort = true
            settings.loadWithOverviewMode = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            settings.safeBrowsingEnabled = true

            val bridge = MainBridge(
                onPlaying = { frameCallback(); loading = false },
                onVideoSize = { _, _ -> },
                onEnterFullscreen = {
                    // Play events can fire more than once: never toggle out of fullscreen here.
                    pageWebView.evaluateJavascript(
                        "var v=document.querySelector('video');" +
                            "if(v&&!document.fullscreenElement&&v.requestFullscreen)v.requestFullscreen();",
                        null
                    )
                },
                onLoadUrl = { target ->
                    runCatching {
                        val uri = android.net.Uri.parse(target)
                        val host = uri.host?.lowercase()?.removePrefix("www.").orEmpty()
                        val trusted = allowedHosts.any { host == it || host.endsWith(".$it") }
                        val httpOnlyAllowed = uri.scheme == "http" &&
                            HTTP_ONLY_HOSTS.any { host == it || host.endsWith(".$it") }
                        val schemeAllowed = uri.scheme == "https" || httpOnlyAllowed
                        if (trusted && schemeAllowed) pageWebView.loadUrl(uri.toString())
                    }
                }
            )
            // The native bridge is only needed by app-injected adapter/template scripts.
            // Original website pages receive no unnecessary app JavaScript interface.
            if (channel.playMode != "webpage") {
                addJavascriptInterface(bridge, "main")
            }
            // in-page-switch 平台的 FIRST_FRAME_PROBE 通过 TVLiveBridge 回报首帧。
            // 必须与 main 同时注册，否则探针找到 video 后无处回调，永远停在等待页。
            addJavascriptInterface(FirstFrameBridge { frameCallback(); loading = false }, "TVLiveBridge")

            fun showFullscreenView(view: View, callback: WebChromeClient.CustomViewCallback) {
                customView.value?.let { old ->
                    if (old !== view) {
                        (old.parent as? ViewGroup)?.removeView(old)
                        customViewCallback.value?.onCustomViewHidden()
                    }
                }
                customView.value = view
                customViewCallback.value = callback
                pageWebView.visibility = View.INVISIBLE
                mountFullscreenView(view)
                // WebView 网页播放器有时会自行恢复系统栏，进入全屏时重新应用沉浸式显示。
                activity?.window?.decorView?.let { decor ->
                    @Suppress("DEPRECATION")
                    decor.systemUiVisibility = (
                        View.SYSTEM_UI_FLAG_FULLSCREEN or
                            View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
                            View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
                            View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or
                            View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        )
                }
            }
            fun hideFullscreenView() {
                customView.value?.let { view ->
                    (view.parent as? ViewGroup)?.removeView(view)
                }
                val callback = customViewCallback.value
                customView.value = null
                customViewCallback.value = null
                fullscreenLayer.visibility = View.GONE
                (fullscreenLayer.parent as? ViewGroup)?.removeView(fullscreenLayer)
                pageWebView.visibility = View.VISIBLE
                callback?.onCustomViewHidden()
            }

            webChromeClient = object : WebChromeClient() {
                override fun onShowCustomView(view: View, callback: CustomViewCallback) {
                    showFullscreenView(view, callback)
                }
                override fun onShowCustomView(view: View, requestedOrientation: Int, callback: CustomViewCallback) {
                    showFullscreenView(view, callback)
                }
                override fun onHideCustomView() {
                    hideFullscreenView()
                }
            }

            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    if (!request.isForMainFrame) return false
                    val uri = request.url
                    val host = uri.host?.lowercase().orEmpty()
                    val officialHost = allowedHosts.any { host == it || host.endsWith(".$it") }
                    val httpOnlyAllowed = uri.scheme == "http" &&
                        HTTP_ONLY_HOSTS.any { host == it || host.endsWith(".$it") }
                    val schemeOk = uri.scheme == "https" || httpOnlyAllowed
                    return !schemeOk || !officialHost
                }
                override fun onPageStarted(view: WebView, pageUrl: String?, favicon: android.graphics.Bitmap?) {
                    loading = true
                    pageError = false
                }
                override fun onPageFinished(view: WebView, pageUrl: String?) {
                    // Host bridge must exist before any injected script calls window.main.
                    if (channel.playMode == "webpage") {
                        // Original website mode leaves the broadcaster's page and native player in control.
                        loading = false
                        // 网页加载完成只通知播放层就绪，不把遥控器焦点交给网页。
                        view.isFocusable = false
                        view.isFocusableInTouchMode = false
                        pageReadyCallback()
                        // 按平台配置注入独立的网页布局适配器；央视频播放器可能延迟创建，脚本内部持续监听。
                        channel.webpageFullscreenAsset?.let { path ->
                            readAsset(context, path)?.let { script -> view.evaluateJavascript(script, null) }
                        }
                        // 央视网 cctv-web 平台（tv.cctv.com / cntv.cn 的 Flash 页面）已整体移除，
                        // 该分支当前无平台命中，保留仅为历史兼容，不再参与运行。
                        if (pageUrl?.contains("cctv.com", ignoreCase = true) == true ||
                            pageUrl?.contains("cntv.cn", ignoreCase = true) == true) {
                            view.evaluateJavascript(CCTV_FULLSCREEN_LAYOUT, null)
                        }
                        view.evaluateJavascript(FIRST_FRAME_PROBE, null)
                    } else if (channel.playMode == "direct-url") {
                        // 直达播放页默认使用通用模板；平台声明独立适配器时优先加载专用 JS。
                        val customDirectAdapter = channel.adapterAsset
                            ?.takeIf { it != "adapters/direct-url.template.js" && it != "templates/direct-url.template.js" }
                        if (customDirectAdapter != null) {
                            readAsset(context, customDirectAdapter)?.let { script ->
                                view.evaluateJavascript(script, null)
                            }
                        } else {
                            readAsset(context, "templates/direct-url.template.js")?.let { template ->
                                view.evaluateJavascript(fillDirectTemplate(template, channel), null)
                            }
                        }
                    } else {
                        channel.adapterAsset?.let { path ->
                            readAsset(context, path)?.let { script -> view.evaluateJavascript(script, null) }
                        }
                        // 陕西等平台的频道条用 data-num/tag 标识，displayName 无法匹配；
                        // 平台声明 passChannelIdToAdapter 后才传 manifest 原始 channel id。
                        // 其余平台继续传 name，保持 v4.3 三套脚本的既有入参语义。
                        val switchId = if (channel.passAdapterKey && !channel.adapterKey.isNullOrBlank()) {
                            channel.adapterKey!!
                        } else {
                            channel.name
                        }
                        val nameLiteral = JSONObject.quote(channel.name)
                        val idLiteral = JSONObject.quote(switchId)
                        // 央视频卫视列表同样由 Vue 异步重绘；与内蒙古一样必须轮询等待目标频道 DOM 就绪。
                        val switchMethod = if (channel.namespace == "NMLive" || channel.namespace == "TVLive") "switchToRetry" else "switchTo"
                        view.evaluateJavascript(
                            "try{${channel.namespace}.setMode('tv');" +
                                "${channel.namespace}.$switchMethod({name:$nameLiteral,displayName:$nameLiteral,id:$idLiteral},function(r){window.__TVLiveLastSwitchResult=r;});}catch(e){window.__TVLiveLastSwitchResult={ok:false,err:String(e)};}",
                            null
                        )
                        view.evaluateJavascript(FIRST_FRAME_PROBE, null)
                    }
                }
                override fun onReceivedHttpError(
                    view: WebView,
                    request: WebResourceRequest,
                    errorResponse: android.webkit.WebResourceResponse
                ) {
                    if (request.isForMainFrame && errorResponse.statusCode >= 400) {
                        loading = false
                        pageError = true
                        errorCallback("官方页面返回 HTTP ${errorResponse.statusCode}")
                    }
                }
                override fun onReceivedSslError(
                    view: WebView,
                    handler: SslErrorHandler,
                    error: SslError
                ) {
                    handler.cancel()
                    loading = false
                    pageError = true
                    errorCallback("官方页面 HTTPS 证书校验失败")
                }
                override fun onReceivedError(view: WebView, request: WebResourceRequest, error: android.webkit.WebResourceError) {
                    if (request.isForMainFrame) {
                        loading = false
                        pageError = true
                        errorCallback("官方直播页面加载失败，请检查网络后重试")
                    }
                }
            }

            // 统一使用桌面 Chrome UA：参考同类电视直播项目的经验，官方直播页在移动 UA 下
            // 会走移动端策略（弹登录/小窗播放），桌面 UA 才能拿到完整网页播放器。
            // 仅借鉴此思路，实现仍由本项目自身控制。
            settings.userAgentString = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36"
            loadUrl(currentUrl)
        }
    }

    // Reload when the selected source changes (multi-source failover hook).
    LaunchedEffect(sourceIndex) {
        if (sourceIndex > 0) webView.loadUrl(channel.allUrls[sourceIndex])
    }

    DisposableEffect(webView) {
        onDispose {
            runCatching {
                customView.value?.let { (it.parent as? ViewGroup)?.removeView(it) }
                (fullscreenLayer.parent as? ViewGroup)?.removeView(fullscreenLayer)
                customViewCallback.value?.onCustomViewHidden()
                webView.webChromeClient = null
                webView.evaluateJavascript("document.querySelectorAll('video').forEach(v=>{v.pause();v.muted=true;});", null)
                webView.onPause()
                webView.stopLoading()
                webView.loadUrl("about:blank")
                webView.removeJavascriptInterface("main")
                webView.removeJavascriptInterface("TVLiveBridge")
                webView.removeAllViews()
                webView.destroy()
            }
        }
    }

    Box(modifier = modifier.background(Color.Black), contentAlignment = Alignment.Center) {
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { viewContext ->
                FrameLayout(viewContext).apply {
                    fullscreenHost.value = this
                    addView(webView, FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.MATCH_PARENT
                    ))
                    customView.value?.let { pending ->
                        webView.visibility = View.INVISIBLE
                        mountFullscreenView(pending)
                    }
                }
            },
            update = { container ->
                fullscreenHost.value = container
                if (webView.parent !== container) {
                    (webView.parent as? ViewGroup)?.removeView(webView)
                    container.addView(webView, FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.MATCH_PARENT
                    ))
                }
                customView.value?.let { pending ->
                    webView.visibility = View.INVISIBLE
                    mountFullscreenView(pending)
                }
            }
        )
        if (loading && !pageError) CircularProgressIndicator()
        if (pageError) Text("直播页面暂不可用", color = Color.White)
    }
}

@Composable
private fun OfficialWebViewSurface(
    url: String,
    modifier: Modifier,
    onFirstFrame: () -> Unit,
    onError: (String) -> Unit
) {
    val context = LocalContext.current
    val frameCallback by rememberUpdatedState(onFirstFrame)
    val errorCallback by rememberUpdatedState(onError)
    var loading by remember(url) { mutableStateOf(true) }
    var pageError by remember(url) { mutableStateOf(false) }
    val fullscreenHost = remember(url) { mutableStateOf<FrameLayout?>(null) }
    val customFullscreenView = remember(url) { mutableStateOf<View?>(null) }
    val customFullscreenCallback = remember(url) { mutableStateOf<WebChromeClient.CustomViewCallback?>(null) }
    val allowedHosts = remember {
        listOf("cctv.com", "cntv.cn", "yangshipin.cn", "nmtv.cn", "cztv.com", "btv.com.cn", "btime.com", "gdtv.cn", "sztv.com.cn", "yntv.cn", "gzstv.com", "iqilu.com", "fjtv.net", "sxrtv.com", "jlntv.cn", "dbw.cn", "hljtv.com", "hnntv.cn", "hbtv.com.cn", "cjyun.org.cn", "alicdn.com", "snrtv.com", "cnwest.com", "gstv.com.cn", "xjtvs.com.cn", "nxtv.com.cn", "ningxiahuangheyun.com", "nxhhy.cn")
    }

    val webView = remember(url) {
        WebView(context).apply {
            val pageWebView = this
            isFocusable = false
            isFocusableInTouchMode = false
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            // 陕西全站 HTTP（live.snrtv.com 等），需允许混合内容；其余平台仍走 https。
            settings.mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            settings.safeBrowsingEnabled = true
            addJavascriptInterface(FirstFrameBridge { frameCallback() }, "TVLiveBridge")

            webChromeClient = object : WebChromeClient() {
                override fun onShowCustomView(view: View, callback: CustomViewCallback) {
                    val host = fullscreenHost.value
                    if (host == null) {
                        callback.onCustomViewHidden()
                        return
                    }
                    customFullscreenView.value?.let { old ->
                        host.removeView(old)
                        customFullscreenCallback.value?.onCustomViewHidden()
                    }
                    pageWebView.visibility = View.INVISIBLE
                    customFullscreenView.value = view
                    customFullscreenCallback.value = callback
                    host.addView(view, FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.MATCH_PARENT
                    ))
                    view.bringToFront()
                }

                override fun onHideCustomView() {
                    customFullscreenView.value?.let { fullscreenHost.value?.removeView(it) }
                    customFullscreenView.value = null
                    customFullscreenCallback.value?.onCustomViewHidden()
                    customFullscreenCallback.value = null
                    pageWebView.visibility = View.VISIBLE
                }
            }

            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    if (!request.isForMainFrame) return false
                    val uri = request.url
                    val host = uri.host?.lowercase().orEmpty()
                    val officialHost = allowedHosts.any { host == it || host.endsWith(".$it") }
                    val httpOnlyAllowed = uri.scheme == "http" &&
                        HTTP_ONLY_HOSTS.any { host == it || host.endsWith(".$it") }
                    val schemeOk = uri.scheme == "https" || httpOnlyAllowed
                    return !schemeOk || !officialHost
                }

                override fun onPageStarted(view: WebView, pageUrl: String?, favicon: android.graphics.Bitmap?) {
                    loading = true
                    pageError = false
                }

                override fun onPageFinished(view: WebView, pageUrl: String?) {
                    loading = false
                    view.evaluateJavascript(FIRST_FRAME_PROBE, null)
                    if (pageUrl?.contains("cctv.com", ignoreCase = true) == true) view.evaluateJavascript(CCTV_FULLSCREEN_LAYOUT, null)
                }

                override fun onReceivedError(
                    view: WebView,
                    request: WebResourceRequest,
                    error: android.webkit.WebResourceError
                ) {
                    if (request.isForMainFrame) {
                        loading = false
                        pageError = true
                        errorCallback("官方直播页面加载失败，请检查网络后重试")
                    }
                }

                override fun onReceivedHttpError(
                    view: WebView,
                    request: WebResourceRequest,
                    errorResponse: android.webkit.WebResourceResponse
                ) {
                    if (request.isForMainFrame && errorResponse.statusCode >= 400) {
                        loading = false
                        pageError = true
                        errorCallback("官方页面返回 HTTP ${errorResponse.statusCode}")
                    }
                }

                override fun onReceivedSslError(
                    view: WebView,
                    handler: SslErrorHandler,
                    error: SslError
                ) {
                    handler.cancel()
                    loading = false
                    pageError = true
                    errorCallback("官方页面 HTTPS 证书校验失败")
                }
            }

            loadUrl(url)
        }
    }

    DisposableEffect(webView) {
        onDispose {
            runCatching {
                customFullscreenView.value?.let { fullscreenHost.value?.removeView(it) }
                customFullscreenCallback.value?.onCustomViewHidden()
                customFullscreenView.value = null
                customFullscreenCallback.value = null
                webView.webChromeClient = null
                webView.evaluateJavascript(
                    "document.querySelectorAll('video').forEach(v => { v.pause(); v.muted = true; });",
                    null
                )
                webView.onPause()
                webView.stopLoading()
                webView.loadUrl("about:blank")
                webView.removeJavascriptInterface("TVLiveBridge")
                webView.removeAllViews()
                webView.destroy()
            }
        }
    }

    Box(modifier = modifier.background(Color.Black), contentAlignment = Alignment.Center) {
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { viewContext ->
                FrameLayout(viewContext).apply {
                    fullscreenHost.value = this
                    addView(
                        webView,
                        FrameLayout.LayoutParams(
                            FrameLayout.LayoutParams.MATCH_PARENT,
                            FrameLayout.LayoutParams.MATCH_PARENT
                        )
                    )
                }
            },
            update = { container ->
                fullscreenHost.value = container
                if (webView.parent !== container) {
                    (webView.parent as? android.view.ViewGroup)?.removeView(webView)
                    container.addView(
                        webView,
                        FrameLayout.LayoutParams(
                            FrameLayout.LayoutParams.MATCH_PARENT,
                            FrameLayout.LayoutParams.MATCH_PARENT
                        )
                    )
                }
            }
        )
        if (loading && !pageError) {
            CircularProgressIndicator()
        }
        if (pageError) {
            Text("直播页面暂不可用", color = Color.White)
        }
    }
}

@Composable
private fun UnsupportedSurface(modifier: Modifier, message: String) {
    Box(modifier.background(Color.Black), contentAlignment = Alignment.Center) {
        Text(message, color = Color.White)
    }
}

private const val CCTV_FULLSCREEN_LAYOUT = """
(function(){
 if(window.__tvLiveFsInstalled)return; window.__tvLiveFsInstalled=true;
 var sid='tvlive-fs-style', timer;
 function apply(){
  try{
   var list=[].slice.call(document.querySelectorAll('video,iframe,embed,object')).filter(function(e){
    var r=e.getBoundingClientRect(),c=getComputedStyle(e);
    return r.width>120&&r.height>70&&c.display!=='none'&&c.visibility!=='hidden';
   });
   if(!list.length)return;
   list.sort(function(a,b){
    function score(e){var r=e.getBoundingClientRect(),s=((e.src||'')+' '+(e.id||' ')+' '+(e.className||' ')).toString().toLowerCase();return r.width*r.height*(/player|live|video|play/.test(s)?2:1);}
    return score(b)-score(a);
   });
   var media=list[0],target=media.tagName==='VIDEO'?(media.parentElement||media):media;
   if(!document.getElementById(sid)){
    var st=document.createElement('style');st.id=sid;
    st.textContent='html,body{margin:0!important;padding:0!important;width:100%!important;height:100%!important;overflow:hidden!important;background:#000!important}'+
    '[data-tvlive-fs="1"]{position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;max-width:none!important;max-height:none!important;margin:0!important;padding:0!important;transform:none!important;z-index:2147483647!important;overflow:hidden!important;background:#000!important}'+
    '[data-tvlive-fs="1"] video,[data-tvlive-fs="1"] iframe,[data-tvlive-fs="1"] embed,[data-tvlive-fs="1"] object{width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;object-fit:contain!important}';
    (document.head||document.documentElement).appendChild(st);
   }
   document.querySelectorAll('[data-tvlive-fs="1"]').forEach(function(e){e.removeAttribute('data-tvlive-fs');});
   var n=target;
   while(n&&n!==document.body&&n!==document.documentElement){
    n.setAttribute('data-tvlive-fs','1');
    var p=n.parentElement;
    if(p)[].slice.call(p.children).forEach(function(x){if(x!==n)x.style.setProperty('display','none','important');});
    n=p;
   }
  }catch(e){}
 }
 apply();timer=setInterval(apply,1000);
 window.__tvLiveStopFullscreenLayout=function(){
  clearInterval(timer);
  document.querySelectorAll('[data-tvlive-fs="1"]').forEach(function(e){e.removeAttribute('data-tvlive-fs');});
  document.querySelectorAll('*').forEach(function(e){if(e.style&&e.style.display==='none')e.style.removeProperty('display');});
  var st=document.getElementById(sid);if(st)st.remove();
  window.__tvLiveFsInstalled=false;
 };
})();
"""

private const val FIRST_FRAME_PROBE = """
(function () {
  if (window.__tvLiveProbeInstalled) return;
  window.__tvLiveProbeInstalled = true;
  var reported = false;
  function report(video) {
    if (reported || !video || video.videoWidth <= 0 || video.videoHeight <= 0) return;
    reported = true;
    try {
      if (window.TVLiveBridge && window.TVLiveBridge.onFirstFrame) {
        window.TVLiveBridge.onFirstFrame();
      }
    } catch (e) {}
    try {
      document.querySelectorAll('video').forEach(function (v) { v.muted = false; });
    } catch (e) {}
  }
  function scan() {
    var videos = document.querySelectorAll('video');
    videos.forEach(function (video) {
      if (!reported) video.muted = true;
      if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        if (video.requestVideoFrameCallback) {
          video.requestVideoFrameCallback(function () { report(video); });
        } else if (!video.__tvLiveFrameWatch) {
          video.__tvLiveFrameWatch = true;
          video.addEventListener('playing', function () { report(video); }, { once: true });
        }
      }
    });
  }
  document.addEventListener('play', function (event) {
    if (!reported && event.target && event.target.tagName === 'VIDEO') event.target.muted = true;
    scan();
  }, true);
  scan();
  setInterval(scan, 500);
})();
"""
