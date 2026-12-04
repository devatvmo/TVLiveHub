package tv.livehub.app

import android.content.pm.ActivityInfo
import android.os.Bundle
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.border
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import kotlinx.coroutines.delay
import tv.livehub.app.data.ChannelConfigStore
import tv.livehub.app.data.ManifestRepository
import tv.livehub.app.model.PlaybackChannel
import tv.livehub.app.model.PlaybackType
import tv.livehub.app.player.LivePlaybackSurface

private val Background = Color(0xFF070B12)
private val Panel = Color(0xFF111A28)
private val Accent = Color(0xFF65A9FF)
private val SecondaryText = Color(0xFFAAB7C9)
// 首页版本标识：装新包后一眼确认拿到的是新版，避免误用旧缓存包。
private const val APP_VERSION_LABEL = "v0.3.0-alpha.44"

/** Android 窗口级透明控制层：只接管遥控器，不覆盖网页画面或拦截播放器触摸。 */
private class LiveControlLayer {
    var onKey: ((Int) -> Boolean)? = null
    var onHomeKey: ((Int) -> Boolean)? = null
    // 首页遥控器诊断：把按键码与处理结果直接显示出来，便于真机定位“上下键不动”。
    var diagText by mutableStateOf("等待按键")
    // 若 Activity 的页面状态回调尚未注册，仍直接尝试首页处理，避免方向键被静默丢弃。
    fun dispatch(keyCode: Int): Boolean = onKey?.invoke(keyCode) ?: dispatchHome(keyCode)
    fun dispatchHome(keyCode: Int): Boolean = onHomeKey?.invoke(keyCode) == true
}

/** 频道抽屉分类；indices 保存全局 channel 下标，换台仍走 selectedIndex。 */
private data class DrawerCategory(val name: String, val indices: List<Int>)

/** 将平台名称统一转换为省级行政区名称；同省的多个官方平台合并到同一个频道列表。 */
private fun drawerProvinceName(channel: PlaybackChannel): String {
    val source = channel.province.ifBlank { channel.group }.trim()
    return when {
        source.contains("红河") -> "云南"
        source.contains("深圳") -> "广东"
        source.contains("北京时间") || source.contains("北京") -> "北京"
        source.contains("内蒙古") -> "内蒙古"
        source.contains("黑龙江") -> "黑龙江"
        source.contains("广西") -> "广西"
        source.contains("西藏") -> "西藏"
        source.contains("新疆") -> "新疆"
        source.contains("宁夏") -> "宁夏"
        source.contains("海南") -> "海南"
        source.contains("山西") -> "山西"
        source.contains("吉林") -> "吉林"
        source.contains("云南") -> "云南"
        source.contains("贵州") -> "贵州"
        source.contains("山东") -> "山东"
        source.contains("福建") -> "福建"
        source.contains("湖北") -> "湖北"
        source.contains("陕西") -> "陕西"
        source.contains("甘肃") -> "甘肃"
        source.contains("青海") -> "青海"
        source.contains("浙江") -> "浙江"
        source.contains("广东") -> "广东"
        source.contains("四川") -> "四川"
        source.contains("河南") -> "河南"
        source.contains("河北") -> "河北"
        source.contains("辽宁") -> "辽宁"
        source.contains("江苏") -> "江苏"
        source.contains("安徽") -> "安徽"
        source.contains("江西") -> "江西"
        source.contains("湖南") -> "湖南"
        source.contains("上海") -> "上海"
        source.contains("北京") -> "北京"
        source.contains("天津") -> "天津"
        source.contains("重庆") -> "重庆"
        source.contains("自定义") -> "自定义"
        else -> source.ifBlank { "其他" }
    }
}

class MainActivity : ComponentActivity() {
    private val remoteController = LiveControlLayer()

    private lateinit var manifestRepository: ManifestRepository
    private lateinit var configStore: ChannelConfigStore
    private var channelsState = mutableStateOf<List<PlaybackChannel>>(emptyList())

    fun reloadChannels() { channelsState.value = manifestRepository.loadChannels() }

    fun addCustomChannel(channel: PlaybackChannel) {
        configStore.upsertPlaybackChannel(channel)
        reloadChannels()
    }

    fun deleteCustomChannel(id: String) {
        configStore.deletePlaybackChannel(id)
        reloadChannels()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        // 系统控制层优先接管方向键/返回键；网页和官网全屏视图只负责画面，不决定应用切台。
        if (event.action == KeyEvent.ACTION_DOWN) {
            // Ignore BACK key repeats: a long press must not count as two presses to exit.
            if (event.keyCode == KeyEvent.KEYCODE_BACK && event.repeatCount > 0) return true
            // 部分电视盒子把实体遥控器上下键上报为 KEYCODE_PAGE_UP(92) /
            // KEYCODE_PAGE_DOWN(93)。在 Activity 入口统一归一化，避免页面各自漏处理。
            val routedKeyCode = normalizeRemoteKey(event.keyCode)
            val handled = remoteController.dispatch(routedKeyCode)
            remoteController.diagText =
                "原始键码=${event.keyCode}(${keyName(event.keyCode)}) 统一=${keyName(routedKeyCode)} 已处理=$handled"
            if (handled) return true
        }
        return super.dispatchKeyEvent(event)
    }

    private fun normalizeRemoteKey(code: Int): Int = when (code) {
        KeyEvent.KEYCODE_PAGE_UP -> KeyEvent.KEYCODE_DPAD_UP
        KeyEvent.KEYCODE_PAGE_DOWN -> KeyEvent.KEYCODE_DPAD_DOWN
        else -> code
    }

    private fun keyName(code: Int): String = when (code) {
        KeyEvent.KEYCODE_PAGE_UP -> "PageUp/92"
        KeyEvent.KEYCODE_PAGE_DOWN -> "PageDown/93"
        KeyEvent.KEYCODE_DPAD_UP -> "上"
        KeyEvent.KEYCODE_DPAD_DOWN -> "下"
        KeyEvent.KEYCODE_DPAD_LEFT -> "左"
        KeyEvent.KEYCODE_DPAD_RIGHT -> "右"
        KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> "确定"
        KeyEvent.KEYCODE_BACK -> "返回"
        KeyEvent.KEYCODE_CHANNEL_UP -> "频道+"
        KeyEvent.KEYCODE_CHANNEL_DOWN -> "频道-"
        else -> code.toString()
    }

    @Suppress("DEPRECATION")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        manifestRepository = ManifestRepository(this)
        configStore = ChannelConfigStore(this)
        reloadChannels()
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        window.decorView.systemUiVisibility = (
            View.SYSTEM_UI_FLAG_FULLSCREEN or
                View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
                View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
                View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE
            )

        setContent {
            MaterialTheme(
                colorScheme = darkColorScheme(
                    primary = Accent,
                    background = Background,
                    surface = Panel,
                    onBackground = Color.White,
                    onSurface = Color.White
                )
            ) {
                val activity = LocalContext.current as MainActivity
                TvLiveScreen(
                    channels = channelsState.value,
                    remoteController = remoteController,
                    onAddChannel = { activity.addCustomChannel(it) },
                    onDeleteChannel = { activity.deleteCustomChannel(it) }
                )
            }
        }
    }

    override fun onDestroy() {
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        super.onDestroy()
    }
}

@Composable
private fun TvLiveScreen(
    channels: List<PlaybackChannel>,
    remoteController: LiveControlLayer,
    onAddChannel: (PlaybackChannel) -> Unit,
    onDeleteChannel: (String) -> Unit
) {
    var selectedIndex by remember { mutableIntStateOf(0) }
    var page by remember { mutableStateOf("live") }
    var drawerOpen by remember { mutableStateOf(false) }
    var settingsOpen by remember { mutableStateOf(false) }
    var infoVisible by remember { mutableStateOf(true) }
    var reloadToken by remember { mutableIntStateOf(0) }
    var firstFrame by remember(selectedIndex, reloadToken) { mutableStateOf(false) }
    var pageReady by remember(selectedIndex, reloadToken) { mutableStateOf(false) }
    var playbackError by remember(selectedIndex, reloadToken) { mutableStateOf<String?>(null) }
    var noContentHint by remember(selectedIndex, reloadToken) { mutableStateOf(false) }

    fun switchChannel(step: Int) {
        if (channels.isEmpty()) return
        selectedIndex = (selectedIndex + step + channels.size) % channels.size
        reloadToken++
        firstFrame = false
        playbackError = null
        noContentHint = false
        infoVisible = true
    }

    val selectedChannel = channels.getOrNull(selectedIndex.coerceIn(0, (channels.size - 1).coerceAtLeast(0)))
        ?: PlaybackChannel(id = "empty-channel", name = "暂无频道", playMode = "webpage")
        // 所有播放模式统一等待真实视频首帧；网页加载完成不等于直播画面已出现。
    val waitingForSurface = !firstFrame
    val rootFocusRequester = remember { FocusRequester() }
    val homeFocusRequester = remember { FocusRequester() }
    var drawerFocusedIndex by remember { mutableIntStateOf(0) }
    var drawerCategoryIndex by remember { mutableIntStateOf(0) }
    var drawerColumnIndex by remember { mutableIntStateOf(1) }

    // Classic IPTV grouping: CCTV / satellite channels / local broadcaster channels.
    // Individual station sources remain in the middle column; the right column only shows
    // programme information when a verified official EPG is available.
    val drawerCategories = remember(channels) {
        val grouped = LinkedHashMap<String, MutableList<Int>>()
        channels.forEachIndexed { index, channel ->
            val key = when {
                channel.id.startsWith("cctv-") || channel.id.startsWith("cctv") -> "央视"
                channel.id.startsWith("satellite-") -> "卫视"
                else -> drawerProvinceName(channel)
            }
            grouped.getOrPut(key) { mutableListOf() }.add(index)
        }
        // 央视、卫视固定在前；其余地方台按省级行政区顺序分别显示。
        val provinceOrder = listOf(
            "北京", "天津", "河北", "山西", "内蒙古", "辽宁", "吉林", "黑龙江",
            "上海", "江苏", "浙江", "安徽", "福建", "江西", "山东", "河南",
            "湖北", "湖南", "广东", "广西", "海南", "重庆", "四川", "贵州",
            "云南", "西藏", "陕西", "甘肃", "青海", "宁夏", "新疆", "台湾",
            "香港", "澳门", "自定义", "其他"
        )
        grouped.map { (name, indices) -> DrawerCategory(name, indices) }
            .sortedBy { category ->
                when (category.name) {
                    "央视" -> -2
                    "卫视" -> -1
                    else -> provinceOrder.indexOf(category.name).let { if (it < 0) Int.MAX_VALUE else it }
                }
            }
    }

    fun openDrawer() {
        if (drawerCategories.isEmpty()) return
        drawerCategoryIndex = drawerCategories.indexOfFirst { selectedIndex in it.indices }
            .coerceAtLeast(0)
        drawerFocusedIndex = selectedIndex.takeIf { it in drawerCategories[drawerCategoryIndex].indices }
            ?: drawerCategories[drawerCategoryIndex].indices.first()
        drawerColumnIndex = 1
        drawerOpen = true
    }

    fun moveDrawerFocus(delta: Int) {
        when (drawerColumnIndex) {
            0 -> {
                if (drawerCategories.isEmpty()) return
                drawerCategoryIndex = (drawerCategoryIndex + delta + drawerCategories.size) % drawerCategories.size
                drawerFocusedIndex = drawerCategories[drawerCategoryIndex].indices.firstOrNull() ?: selectedIndex
            }
            1 -> {
                val indices = drawerCategories.getOrNull(drawerCategoryIndex)?.indices ?: return
                if (indices.isEmpty()) return
                val pos = indices.indexOf(drawerFocusedIndex)
                val next = if (pos < 0) 0 else (pos + delta + indices.size) % indices.size
                drawerFocusedIndex = indices[next]
            }
        }
    }

    fun moveDrawerColumn(delta: Int) {
        drawerColumnIndex = (drawerColumnIndex + delta).coerceIn(0, 1)
    }

    val context = LocalContext.current
    val activity = context as? ComponentActivity
    var exitConfirmOpen by remember { mutableStateOf(false) }
    val cancelExitFocusRequester = remember { FocusRequester() }

    // One back-state machine is shared by Activity key dispatch and Compose system back.
    // Home is temporarily skipped: close transient UI first, then confirm app exit from playback.
    val handleBack: () -> Unit = {
        when {
            exitConfirmOpen -> exitConfirmOpen = false
            settingsOpen -> settingsOpen = false
            drawerOpen -> drawerOpen = false
            else -> exitConfirmOpen = true
        }
    }
    LaunchedEffect(exitConfirmOpen) {
        if (exitConfirmOpen) {
            delay(100)
            cancelExitFocusRequester.requestFocus()
        }
    }
    // Restore the home root focus when returning from Live, Settings or the exit dialog.
    LaunchedEffect(page, settingsOpen, exitConfirmOpen, homeFocusRequester) {
        if (page == "home" && !settingsOpen && !exitConfirmOpen) {
            delay(80)
            runCatching { homeFocusRequester.requestFocus() }
        }
    }
    BackHandler(onBack = handleBack)

    // Single Activity key dispatcher: every physical key is routed exactly once.
    // This prevents dispatchKeyEvent/onKeyDown from executing the same channel action twice.
    SideEffect {
        remoteController.onKey = { code ->
            when {
                exitConfirmOpen -> {
                    if (code == KeyEvent.KEYCODE_BACK) {
                        exitConfirmOpen = false
                        true
                    } else false
                }
                settingsOpen -> {
                    if (code == KeyEvent.KEYCODE_BACK) {
                        settingsOpen = false
                        true
                    } else false
                }
                page == "live" && drawerOpen -> when (code) {
                    KeyEvent.KEYCODE_DPAD_LEFT -> {
                        if (drawerColumnIndex == 0) drawerOpen = false else moveDrawerColumn(-1)
                        true
                    }
                    KeyEvent.KEYCODE_DPAD_RIGHT -> {
                        moveDrawerColumn(1)
                        true
                    }
                    KeyEvent.KEYCODE_DPAD_UP -> { moveDrawerFocus(-1); true }
                    KeyEvent.KEYCODE_DPAD_DOWN -> { moveDrawerFocus(1); true }
                    KeyEvent.KEYCODE_CHANNEL_UP -> { moveDrawerFocus(-1); true }
                    KeyEvent.KEYCODE_CHANNEL_DOWN -> { moveDrawerFocus(1); true }
                    KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> {
                        when (drawerColumnIndex) {
                            0 -> drawerColumnIndex = 1
                            1 -> {
                                if (drawerFocusedIndex in channels.indices) {
                                    selectedIndex = drawerFocusedIndex
                                    drawerOpen = false
                                    reloadToken++
                                    firstFrame = false
                                    pageReady = false
                                    playbackError = null
                                    noContentHint = false
                                    infoVisible = true
                                }
                            }
                            else -> drawerColumnIndex = 1
                        }
                        true
                    }
                    KeyEvent.KEYCODE_BACK -> { drawerOpen = false; true }
                    KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_SETTINGS -> {
                        drawerOpen = false
                        settingsOpen = true
                        true
                    }
                    else -> false
                }
                page == "live" && selectedChannel.playMode == "webpage" -> when (code) {
                    // Keep one unified TV channel-switching rule even when the website owns the player.
                    // LEFT / OK / MENU open the app catalogue; RIGHT remains available to the website.
                    KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_CHANNEL_UP,
                    KeyEvent.KEYCODE_PAGE_UP, KeyEvent.KEYCODE_MEDIA_PREVIOUS -> { switchChannel(-1); true }
                    KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_CHANNEL_DOWN,
                    KeyEvent.KEYCODE_PAGE_DOWN, KeyEvent.KEYCODE_MEDIA_NEXT -> { switchChannel(1); true }
                    KeyEvent.KEYCODE_DPAD_LEFT,
                    KeyEvent.KEYCODE_DPAD_CENTER,
                    KeyEvent.KEYCODE_ENTER,
                    KeyEvent.KEYCODE_MENU -> { openDrawer(); true }
                    KeyEvent.KEYCODE_SETTINGS -> { settingsOpen = true; true }
                    KeyEvent.KEYCODE_BACK -> { handleBack(); true }
                    else -> false
                }
                page == "live" -> when (code) {
                    KeyEvent.KEYCODE_DPAD_LEFT,
                    KeyEvent.KEYCODE_DPAD_CENTER,
                    KeyEvent.KEYCODE_ENTER -> { openDrawer(); true }
                    KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_CHANNEL_UP,
                    KeyEvent.KEYCODE_PAGE_UP, KeyEvent.KEYCODE_MEDIA_PREVIOUS -> { switchChannel(-1); true }
                    KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_CHANNEL_DOWN,
                    KeyEvent.KEYCODE_PAGE_DOWN, KeyEvent.KEYCODE_MEDIA_NEXT -> { switchChannel(1); true }
                    KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_SETTINGS -> { settingsOpen = true; true }
                    KeyEvent.KEYCODE_BACK -> { handleBack(); true }
                    else -> false
                }
                else -> when (code) {
                    KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN,
                    KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT,
                    KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER,
                    KeyEvent.KEYCODE_NUMPAD_ENTER -> remoteController.dispatchHome(code)
                    KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_SETTINGS -> { settingsOpen = true; true }
                    KeyEvent.KEYCODE_BACK -> { handleBack(); true }
                    else -> false
                }
            }
        }
    }
    DisposableEffect(remoteController) {
        onDispose { remoteController.onKey = null }
    }

    LaunchedEffect(selectedChannel.id, page) {
        if (page == "live") {
            infoVisible = true
            delay(3500)
            infoVisible = false
        }
    }

    if (page == "home") {
        Box(Modifier.fillMaxSize()) {
            HomeScreen(
                channels = channels,
                selectedIndex = selectedIndex,
                focusRequester = homeFocusRequester,
                remoteController = remoteController,
                onOpenLive = {
                    selectedIndex = it
                    page = "live"
                    reloadToken++
                    firstFrame = false
                    playbackError = null
                }
            )
            Text(
                text = "菜单键 设置",
                color = Color(0x99FFFFFF),
                fontSize = 13.sp,
                modifier = Modifier.align(Alignment.TopEnd).padding(top = 20.dp, end = 30.dp)
            )
            if (settingsOpen) {
                SettingsScreen(
                    channels = channels,
                    onClose = { settingsOpen = false },
                    onAddChannel = onAddChannel,
                    onDeleteChannel = onDeleteChannel
                )
            }
            if (exitConfirmOpen) {
                AlertDialog(
                    onDismissRequest = { exitConfirmOpen = false },
                    title = { Text("退出 TVLiveHub？", color = Color.White) },
                    text = { Text("确定要退出应用吗？", color = SecondaryText) },
                    confirmButton = {
                        TextButton(onClick = { activity?.finishAndRemoveTask() }) {
                            Text("确定退出")
                        }
                    },
                    dismissButton = {
                        TextButton(
                            modifier = Modifier.focusRequester(cancelExitFocusRequester),
                            onClick = { exitConfirmOpen = false }
                        ) {
                            Text("取消")
                        }
                    },
                    containerColor = Panel,
                    titleContentColor = Color.White,
                    textContentColor = SecondaryText
                )
            }
        }
        return
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black)
        ) {
        // 临时遥控器诊断：用于区分方向键是否到达 Activity，以及应用是否接管。
        Text(
            text = "遥控器：${remoteController.diagText}    当前频道：${selectedChannel.name}",
            color = Color(0x99FFFFFF),
            fontSize = 11.sp,
            modifier = Modifier.align(Alignment.TopEnd).padding(8.dp).zIndex(10f)
        )
        if (channels.isEmpty()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("暂无已登记的官方直播网页", color = Color.White, fontSize = 22.sp)
            }
        } else {
            key("${selectedChannel.id}-$reloadToken") {
            LivePlaybackSurface(
                channel = selectedChannel,
                modifier = Modifier.fillMaxSize(),
                onFirstFrame = { firstFrame = true; playbackError = null; noContentHint = false },
                onError = { message -> playbackError = message },
                onPageReady = { pageReady = true; playbackError = null; noContentHint = false }
            )
            }
        }

        LaunchedEffect(selectedChannel.id, reloadToken, selectedChannel.playMode) {
            delay(10000)
            if (!firstFrame && playbackError == null) noContentHint = true
        }

        if (channels.isNotEmpty() && waitingForSurface) {
            WaitingOverlay(
                channelName = selectedChannel.name,
                error = playbackError,
                noContentHint = noContentHint,
                onRetry = { reloadToken++; playbackError = null; noContentHint = false }
            )
        }

        if (channels.isNotEmpty() && (infoVisible || waitingForSurface)) {
            ChannelInfoOverlay(
                channel = selectedChannel,
                firstFrame = firstFrame,
                modifier = Modifier.align(Alignment.TopStart)
            )
        }

        if (drawerOpen) {
            // 频道栏只占左侧 38%，右侧官网直播画面保持原样可见、继续播放。
            Box(modifier = Modifier.fillMaxSize().zIndex(5f)) {
                ChannelDrawer(
                    channels = channels,
                    categories = drawerCategories,
                    categoryIndex = drawerCategoryIndex,
                    columnIndex = drawerColumnIndex,
                    selectedIndex = selectedIndex,
                    focusedIndex = drawerFocusedIndex,
                    onCategoryChange = { index ->
                        drawerCategoryIndex = index
                        drawerFocusedIndex = drawerCategories.getOrNull(index)?.indices?.firstOrNull() ?: selectedIndex
                    },
                    onMoveFocus = { drawerFocusedIndex = it },
                    modifier = Modifier
                        .fillMaxHeight()
                        .fillMaxWidth(0.38f)
                        .align(Alignment.CenterStart)
                        .background(Panel)
                )
            }
        }

        if (settingsOpen) {
            SettingsScreen(
                channels = channels,
                onClose = { settingsOpen = false },
                onAddChannel = onAddChannel,
                onDeleteChannel = onDeleteChannel
            )
        }

        if (exitConfirmOpen) {
            AlertDialog(
                onDismissRequest = { exitConfirmOpen = false },
                title = { Text("退出 TVLiveHub？", color = Color.White) },
                text = { Text("确定要退出应用吗？", color = SecondaryText) },
                confirmButton = {
                    TextButton(onClick = { activity?.finishAndRemoveTask() }) {
                        Text("确定退出")
                    }
                },
                dismissButton = {
                    TextButton(
                        modifier = Modifier.focusRequester(cancelExitFocusRequester),
                        onClick = { exitConfirmOpen = false }
                    ) {
                        Text("取消")
                    }
                },
                containerColor = Panel,
                titleContentColor = Color.White,
                textContentColor = SecondaryText
            )
        }
    }
}

@Composable
private fun HomeScreen(
    channels: List<PlaybackChannel>,
    selectedIndex: Int,
    focusRequester: FocusRequester,
    remoteController: LiveControlLayer,
    onOpenLive: (Int) -> Unit
) {
    val columns = 4
    if (channels.isEmpty()) {
        Box(Modifier.fillMaxSize().background(Background), contentAlignment = Alignment.Center) {
            Text("暂无已登记的官方直播网页", color = Color.White, fontSize = 22.sp)
        }
        return
    }
    val safeSelectedIndex = selectedIndex.coerceIn(channels.indices)
    val provinces = remember(channels) { channels.map { it.province.ifBlank { "其他" } }.distinct() }
    var selectedProvinceIndex by remember(safeSelectedIndex) {
        mutableIntStateOf(provinces.indexOf(channels[safeSelectedIndex].province.ifBlank { "其他" }).coerceAtLeast(0))
    }
    var provinceFocusIndex by remember(selectedProvinceIndex) { mutableIntStateOf(selectedProvinceIndex) }
    var showAllProvinces by remember { mutableStateOf(false) }
    var focusedChannelIndex by remember { mutableIntStateOf(0) }
    var tabsFocused by remember { mutableStateOf(true) }
    val visibleProvinceCount = if (showAllProvinces) provinces.size else minOf(16, provinces.size)
    val hasMoreProvinces = !showAllProvinces && provinces.size > 16
    val provinceGridItemCount = visibleProvinceCount + if (hasMoreProvinces) 1 else 0
    val provinceRows = (0 until provinceGridItemCount).toList().chunked(columns)
    val currentProvince = provinces[selectedProvinceIndex.coerceIn(provinces.indices)]
    val provinceChannels = remember(channels, currentProvince) {
        channels.mapIndexed { index, channel -> index to channel }
            .filter { it.second.province.ifBlank { "其他" } == currentProvince }
    }
    val rows = provinceChannels.chunked(columns)
    val listState = rememberLazyListState()
    val provinceScrollState = rememberScrollState()

    LaunchedEffect(focusRequester) {
        runCatching { focusRequester.requestFocus() }
    }

    fun selectProvinceFocus(index: Int) {
        provinceFocusIndex = index.coerceIn(0, provinceGridItemCount - 1)
        if (provinceFocusIndex < provinces.size) {
            selectedProvinceIndex = provinceFocusIndex
            focusedChannelIndex = 0
        }
    }

    LaunchedEffect(provinceFocusIndex, tabsFocused, showAllProvinces) {
        if (tabsFocused && showAllProvinces) {
            provinceScrollState.animateScrollTo(provinceFocusIndex / columns * 46)
        }
    }
    LaunchedEffect(selectedProvinceIndex, focusedChannelIndex, tabsFocused) {
        if (!tabsFocused && rows.isNotEmpty()) {
            listState.animateScrollToItem((focusedChannelIndex / columns).coerceIn(rows.indices))
        }
    }

    fun handleHomeKey(code: Int): Boolean {
        when (code) {
            KeyEvent.KEYCODE_DPAD_LEFT -> {
                if (tabsFocused) {
                    val rowStart = (provinceFocusIndex / columns) * columns
                    selectProvinceFocus(if (provinceFocusIndex == rowStart) minOf(rowStart + columns - 1, provinceGridItemCount - 1) else provinceFocusIndex - 1)
                } else {
                    val rowStart = (focusedChannelIndex / columns) * columns
                    focusedChannelIndex = if (focusedChannelIndex == rowStart) minOf(rowStart + columns - 1, provinceChannels.lastIndex) else focusedChannelIndex - 1
                }
            }
            KeyEvent.KEYCODE_DPAD_RIGHT -> {
                if (tabsFocused) {
                    val rowStart = (provinceFocusIndex / columns) * columns
                    val rowEnd = minOf(rowStart + columns - 1, provinceGridItemCount - 1)
                    selectProvinceFocus(if (provinceFocusIndex >= rowEnd) rowStart else provinceFocusIndex + 1)
                } else {
                    val rowStart = (focusedChannelIndex / columns) * columns
                    val rowEnd = minOf(rowStart + columns - 1, provinceChannels.lastIndex)
                    focusedChannelIndex = if (focusedChannelIndex >= rowEnd) rowStart else focusedChannelIndex + 1
                }
            }
            KeyEvent.KEYCODE_DPAD_UP -> {
                if (tabsFocused) {
                    if (provinceFocusIndex >= columns) selectProvinceFocus(provinceFocusIndex - columns)
                } else if (focusedChannelIndex < columns) {
                    // 频道区第一行：回到省份区，焦点对齐当前省份；折叠时收拢到可见范围内的最后一行。
                    tabsFocused = true
                    provinceFocusIndex = if (!showAllProvinces && selectedProvinceIndex >= provinces.size.coerceAtMost(16)) {
                        ((provinces.size.coerceAtMost(16) - 1) / columns) * columns
                    } else selectedProvinceIndex
                } else focusedChannelIndex -= columns
            }
            KeyEvent.KEYCODE_DPAD_DOWN -> {
                if (tabsFocused) {
                    if (provinceFocusIndex + columns < provinceGridItemCount) {
                        selectProvinceFocus(provinceFocusIndex + columns)
                    } else {
                        // 省份区最后一行：进入频道区第一行，保证下键总有可见响应。
                        tabsFocused = false
                        focusedChannelIndex = 0
                    }
                } else if (focusedChannelIndex + columns < provinceChannels.size) {
                    focusedChannelIndex += columns
                } else if (focusedChannelIndex < provinceChannels.lastIndex) {
                    // 最后一个不完整行：落到最后一个频道，避免“下键没反应”。
                    focusedChannelIndex = provinceChannels.lastIndex
                } else if (selectedProvinceIndex + 1 < provinces.size) {
                    // 当前省份频道已到底：直接切到下一个省份的第一个频道。
                    selectedProvinceIndex += 1
                    provinceFocusIndex = selectedProvinceIndex
                    focusedChannelIndex = 0
                }
            }
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> {
                if (tabsFocused) {
                    if (hasMoreProvinces && provinceFocusIndex == provinces.size.coerceAtMost(16)) {
                        showAllProvinces = true
                        provinceFocusIndex = 16
                    } else {
                        tabsFocused = false
                        focusedChannelIndex = 0
                    }
                } else provinceChannels.getOrNull(focusedChannelIndex)?.first?.let(onOpenLive)
            }
            else -> return false
        }
        return true
    }

    // Hardware D-pad routing is handled by Activity.dispatchKeyEvent, not Compose focus.
    SideEffect { remoteController.onHomeKey = ::handleHomeKey }
    DisposableEffect(remoteController) {
        onDispose { remoteController.onHomeKey = null }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Background)
            .focusRequester(focusRequester)
            .focusable()
            .onPreviewKeyEvent { event ->
                if (event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                val code = when (event.key) {
                    Key.DirectionLeft -> KeyEvent.KEYCODE_DPAD_LEFT
                    Key.DirectionRight -> KeyEvent.KEYCODE_DPAD_RIGHT
                    Key.DirectionUp -> KeyEvent.KEYCODE_DPAD_UP
                    Key.DirectionDown -> KeyEvent.KEYCODE_DPAD_DOWN
                    Key.DirectionCenter -> KeyEvent.KEYCODE_DPAD_CENTER
                    Key.Enter -> KeyEvent.KEYCODE_ENTER
                    Key.NumPadEnter -> KeyEvent.KEYCODE_NUMPAD_ENTER
                    else -> return@onPreviewKeyEvent false
                }
                handleHomeKey(code)
            }
    ) {
        Column(Modifier.fillMaxSize().padding(horizontal = 48.dp, vertical = 20.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth().height(52.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box(
                    modifier = Modifier.size(38.dp).background(Accent, RoundedCornerShape(12.dp)),
                    contentAlignment = Alignment.Center
                ) { Text("▶", color = Color(0xFF071525), fontSize = 17.sp) }
                Spacer(Modifier.width(12.dp))
                Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
                    Text("网页通用播放器", color = Color.White, fontSize = 21.sp)
                    Text("广电官方直播 · $APP_VERSION_LABEL", color = SecondaryText, fontSize = 11.sp)
                }
                Spacer(Modifier.weight(1f))
                Text("首页", color = Color.White, fontSize = 15.sp)
                Spacer(Modifier.width(22.dp))
                Text("⚙ 设置", color = SecondaryText, fontSize = 15.sp)
            }

            Spacer(Modifier.height(12.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column {
                    Text("选择省份", color = Color.White, fontSize = 21.sp)
                    Text("按地区浏览官方电视台", color = SecondaryText, fontSize = 12.sp)
                }
                Spacer(Modifier.weight(1f))
                Text("${provinces.size} 个地区", color = SecondaryText, fontSize = 12.sp)
            }
            Spacer(Modifier.height(10.dp))

            Column(
                modifier = Modifier.fillMaxWidth()
                    .then(if (showAllProvinces) Modifier.heightIn(max = 210.dp).verticalScroll(provinceScrollState) else Modifier),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                provinceRows.forEachIndexed { rowIndex, row ->
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                        row.forEach { itemIndex ->
                            val isMore = hasMoreProvinces && itemIndex == provinces.size.coerceAtMost(16)
                            val selected = !isMore && selectedProvinceIndex == itemIndex
                            val focused = tabsFocused && provinceFocusIndex == itemIndex
                            val label = if (isMore) "更多省份" else provinceShortName(provinces[itemIndex])
                            Surface(
                                color = if (selected) Color(0xFF176FC2) else Color(0xFF1B3550),
                                border = if (focused) BorderStroke(2.dp, Color(0xFF8BC5FF)) else null,
                                shape = RoundedCornerShape(10.dp),
                                modifier = Modifier.weight(1f).height(38.dp)
                            ) {
                                Box(contentAlignment = Alignment.Center) {
                                    Text(label, color = if (selected || focused) Color.White else Color(0xFFD3E1F0), fontSize = 15.sp)
                                }
                            }
                        }
                        repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
                    }
                }
            }

            Spacer(Modifier.height(16.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("$currentProvince · 电视直播", color = Color.White, fontSize = 19.sp)
                Spacer(Modifier.width(10.dp))
                Text("${provinceChannels.size} 个频道", color = SecondaryText, fontSize = 12.sp)
                Spacer(Modifier.weight(1f))
                Text("官方频道", color = Color(0xFF8FBCE8), fontSize = 12.sp)
            }
            Spacer(Modifier.height(10.dp))

            LazyColumn(
                state = listState,
                modifier = Modifier.weight(1f).fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(9.dp)
            ) {
                itemsIndexed(rows, key = { index, _ -> "channel-row-$index" }) { rowIndex, rowChannels ->
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxWidth()) {
                        rowChannels.forEachIndexed { columnIndex, entry ->
                            val (globalIndex, channel) = entry
                            val localIndex = rowIndex * columns + columnIndex
                            val focused = !tabsFocused && focusedChannelIndex == localIndex
                            val logoText = when {
                                channel.name.startsWith("CCTV-") -> channel.name.removePrefix("CCTV-").take(2)
                                channel.name.startsWith("CCTV") -> "CCTV"
                                else -> channel.name.take(2)
                            }
                            Surface(
                                color = if (focused) Color(0xFF174E80) else Color(0xFF152C43),
                                border = if (focused) BorderStroke(2.dp, Color(0xFF79B9FF)) else BorderStroke(1.dp, Color(0xFF29445F)),
                                shape = RoundedCornerShape(13.dp),
                                modifier = Modifier.weight(1f).height(92.dp)
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxSize().padding(horizontal = 12.dp, vertical = 10.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Box(
                                        modifier = Modifier.size(42.dp).background(
                                            if (focused) Color(0xFF286FAE) else Color(0xFF223F5B),
                                            RoundedCornerShape(12.dp)
                                        ),
                                        contentAlignment = Alignment.Center
                                    ) {
                                        Text(logoText, color = Color(0xFFE5F2FF), fontSize = if (logoText.length > 3) 11.sp else 16.sp)
                                    }
                                    Spacer(Modifier.width(10.dp))
                                    Text(channel.name, modifier = Modifier.weight(1f), color = Color.White, fontSize = 16.sp, maxLines = 1)
                                }
                            }
                        }
                        repeat(columns - rowChannels.size) { Spacer(Modifier.weight(1f)) }
                    }
                }
            }

            Spacer(Modifier.height(8.dp))
            Row(
                modifier = Modifier.fillMaxWidth().background(Color(0xFF0D1D2D), RoundedCornerShape(9.dp))
                    .padding(horizontal = 16.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    if (tabsFocused) "方向键选择省份     ↓ / 确定 浏览频道"
                    else "方向键选择频道     ↑ 返回省份     确定播放",
                    color = Color(0xFFB7C9DC),
                    fontSize = 11.sp
                )
                Spacer(Modifier.weight(1f))
                Text("$APP_VERSION_LABEL · ${provinces.size} 个平台 · ${channels.size} 个频道", color = Color(0xFF829BB4), fontSize = 10.sp)
            }
            // 遥控器诊断行：定位“上下键不动”。左边是收到的按键与处理结果，右边是当前焦点区/索引。
            // 若按键行不变=按键没进程序；若按键变但焦点不变=导航逻辑问题；若都变但高亮不动=渲染问题。
            Row(
                modifier = Modifier.fillMaxWidth().background(Color(0xFF241626), RoundedCornerShape(9.dp))
                    .padding(horizontal = 16.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("诊断: ${remoteController.diagText}", color = Color(0xFFFFB74D), fontSize = 11.sp)
                Spacer(Modifier.weight(1f))
                Text(
                    "焦点=${if (tabsFocused) "省份" else "频道"} ${if (tabsFocused) provinceFocusIndex else focusedChannelIndex}",
                    color = Color(0xFFFFB74D), fontSize = 11.sp
                )
            }
        }
    }
}

private fun provinceShortName(name: String): String = when (name) {
    "北京" -> "京"
    "上海" -> "沪"
    "天津" -> "津"
    "重庆" -> "渝"
    "河北" -> "冀"
    "山西" -> "晋"
    "内蒙古" -> "蒙"
    "辽宁" -> "辽"
    "吉林" -> "吉"
    "黑龙江" -> "黑"
    "江苏" -> "苏"
    "浙江" -> "浙"
    "安徽" -> "皖"
    "福建" -> "闽"
    "江西" -> "赣"
    "山东" -> "鲁"
    "河南" -> "豫"
    "湖北" -> "鄂"
    "湖南" -> "湘"
    "广东" -> "粤"
    "广西" -> "桂"
    "海南" -> "琼"
    "四川" -> "川"
    "贵州" -> "黔"
    "云南" -> "滇"
    "西藏" -> "藏"
    "陕西" -> "陕"
    "甘肃" -> "甘"
    "青海" -> "青"
    "宁夏" -> "宁"
    "新疆" -> "新"
    "台湾" -> "台"
    "香港" -> "港"
    "澳门" -> "澳"
    else -> name.take(2)
}

@Composable
private fun WaitingOverlay(
    channelName: String,
    error: String?,
    noContentHint: Boolean,
    onRetry: () -> Unit
) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF080D16)),
        contentAlignment = Alignment.Center
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            Text("TVLive", color = Color.White, fontSize = 34.sp)
            Text(channelName, color = Color(0xFFD8E6F8), fontSize = 22.sp)
            if (error == null && !noContentHint) {
                CircularProgressIndicator(color = Accent)
                Text("正在连接官方直播页面，等待视频首帧…", color = SecondaryText)
            } else if (error == null) {
                Text("当前时段暂未检测到可播放内容", color = Color(0xFFFFD28A))
                Text("官方直播安排可能发生变化，请稍后再试", color = SecondaryText)
                Button(onClick = onRetry) { Text("重新加载") }
            } else {
                Text(error, color = Color(0xFFFFC1B8))
                Button(onClick = onRetry) { Text("重新加载") }
            }
        }
    }
}

@Composable
private fun ChannelInfoOverlay(
    channel: PlaybackChannel,
    firstFrame: Boolean,
    modifier: Modifier = Modifier
) {
    Column(
        modifier = modifier
            .padding(28.dp)
            .background(Color(0xCC101827), RoundedCornerShape(14.dp))
            .padding(horizontal = 20.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp)
    ) {
        Text(channel.name, color = Color.White, fontSize = 23.sp)
        Text(
            when {
                firstFrame -> "官方页面 · 已检测到视频首帧"
                channel.playMode == "webpage" && channel.needLogin -> "官方网站已打开 · 可能需要登录后观看"
                channel.playMode == "webpage" -> "官方网站已打开 · 播放由网页管理"
                else -> "官方页面入口 · 播放待验证"
            },
            color = if (firstFrame) Color(0xFF9FE2B2) else Color(0xFFFFD28A),
            fontSize = 13.sp
        )
    }
}

@Composable
private fun ChannelDrawer(
    channels: List<PlaybackChannel>,
    categories: List<DrawerCategory>,
    categoryIndex: Int,
    columnIndex: Int,
    selectedIndex: Int,
    focusedIndex: Int,
    onCategoryChange: (Int) -> Unit,
    onMoveFocus: (Int) -> Unit,
    modifier: Modifier = Modifier
) {
    val currentCategory = categories.getOrNull(categoryIndex)
    val categoryListState = rememberLazyListState()
    val channelListState = rememberLazyListState()
    val focusedChannelPosition = currentCategory?.indices?.indexOf(focusedIndex) ?: -1

    LaunchedEffect(categoryIndex) {
        if (categoryIndex in categories.indices) {
            categoryListState.animateScrollToItem(categoryIndex)
        }
    }
    LaunchedEffect(categoryIndex, focusedChannelPosition) {
        if (focusedChannelPosition >= 0) {
            channelListState.animateScrollToItem(focusedChannelPosition)
        }
    }

    Column(modifier = modifier.padding(horizontal = 12.dp, vertical = 14.dp)) {
        Text("频道列表", color = Color.White, fontSize = 21.sp)
        Spacer(Modifier.height(8.dp))
        Text("←/→ 切换分类与频道  ·  ↑/↓ 移动  ·  确定选择  ·  返回关闭",
            color = SecondaryText, fontSize = 11.sp, maxLines = 2)
        Spacer(Modifier.height(12.dp))
        Row(
            Modifier.weight(1f).fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            // 左列：央视、卫视及各省分类。
            Column(
                Modifier.weight(0.82f).fillMaxHeight()
                    .background(Color(0xFF0C1725), RoundedCornerShape(9.dp))
                    .padding(7.dp)
            ) {
                Text("分类", color = Color(0xFFD8E6F8), fontSize = 13.sp)
                Spacer(Modifier.height(7.dp))
                LazyColumn(
                    state = categoryListState,
                    verticalArrangement = Arrangement.spacedBy(5.dp)
                ) {
                    itemsIndexed(categories, key = { _, item -> item.name }) { index, item ->
                        val active = index == categoryIndex
                        Surface(
                            color = if (active) Color(0xFF214D78) else Color.Transparent,
                            border = if (columnIndex == 0 && active) BorderStroke(2.dp, Accent) else null,
                            shape = RoundedCornerShape(7.dp),
                            modifier = Modifier.fillMaxWidth().height(42.dp)
                                .clickable { onCategoryChange(index) }
                        ) {
                            Row(
                                Modifier.fillMaxSize().padding(horizontal = 7.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(item.name, color = if (active) Color.White else SecondaryText,
                                    fontSize = 13.sp, maxLines = 1)
                                Spacer(Modifier.weight(1f))
                                Text(item.indices.size.toString(), color = SecondaryText, fontSize = 10.sp)
                            }
                        }
                    }
                }
            }

            // 右列：只显示当前分类频道，当前播放台和遥控器焦点分别标识。
            Column(
                Modifier.weight(1.18f).fillMaxHeight()
                    .background(Color(0xFF0C1725), RoundedCornerShape(9.dp))
                    .padding(7.dp)
            ) {
                Text(currentCategory?.name?.let { "$it · 频道" } ?: "频道",
                    color = Color(0xFFD8E6F8), fontSize = 13.sp, maxLines = 1)
                Spacer(Modifier.height(7.dp))
                LazyColumn(
                    state = channelListState,
                    verticalArrangement = Arrangement.spacedBy(5.dp)
                ) {
                    itemsIndexed(currentCategory?.indices.orEmpty(),
                        key = { _, index -> channels[index].id }) { _, index ->
                        val channel = channels[index]
                        val focused = focusedIndex == index
                        Surface(
                            color = when {
                                columnIndex == 1 && focused -> Color(0xFF244875)
                                selectedIndex == index -> Color(0xFF1A2B42)
                                else -> Color.Transparent
                            },
                            border = if (columnIndex == 1 && focused) BorderStroke(2.dp, Accent) else null,
                            shape = RoundedCornerShape(7.dp),
                            modifier = Modifier.fillMaxWidth().height(48.dp)
                                .clickable { onMoveFocus(index) }
                        ) {
                            Row(
                                Modifier.fillMaxSize().padding(horizontal = 8.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                                    Text(channel.name, color = Color.White, fontSize = 13.sp,
                                        maxLines = 1)
                                    if (selectedIndex == index) {
                                        Text("正在播放", color = Color(0xFF9CC7FF), fontSize = 9.sp)
                                    }
                                }
                                if (focused && columnIndex == 1) {
                                    Text("›", color = Accent, fontSize = 20.sp)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * Settings screen. Add a channel by pasting a direct playback-page URL;
 * optionally provide the <video> selector. Saved channels appear on the home screen.
 */
@Composable
private fun SettingsScreen(
    channels: List<PlaybackChannel>,
    onClose: () -> Unit,
    onAddChannel: (PlaybackChannel) -> Unit,
    onDeleteChannel: (String) -> Unit
) {
    var name by remember { mutableStateOf("") }
    var url by remember { mutableStateOf("") }
    var selector by remember { mutableStateOf("#live-player video") }
    var mode by remember { mutableStateOf("webpage") }
    var status by remember { mutableStateOf("") }
    val customChannels = channels.filter { it.isCustom }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xEE070B12))
            .zIndex(10f)
            .padding(horizontal = 60.dp, vertical = 34.dp)
    ) {
        Column(Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Text("设置 · 添加直播源", color = Color.White, fontSize = 30.sp)
            Text("默认 webpage：直接用系统 WebView 打开官方直播网页，不要求提取视频流或编写脚本。", color = SecondaryText, fontSize = 15.sp)

            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedTextField(
                    value = name, onValueChange = { name = it },
                    label = { Text("频道名称") }, singleLine = true,
                    modifier = Modifier.weight(1f)
                )
                OutlinedTextField(
                    value = url, onValueChange = { url = it },
                    label = { Text("直播页 URL (https://…)") }, singleLine = true,
                    modifier = Modifier.weight(2f)
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedTextField(
                    value = selector, onValueChange = { selector = it },
                    label = { Text("video 选择器 (可留空=video)") }, singleLine = true,
                    modifier = Modifier.weight(1f), enabled = mode == "direct-url"
                )
                OutlinedTextField(
                    value = mode, onValueChange = { mode = it },
                    label = { Text("模式: webpage / direct-url / in-page-switch") }, singleLine = true,
                    modifier = Modifier.weight(1f)
                )
            }

            Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                Button(onClick = {
                    if (name.isBlank() || url.isBlank() || !url.startsWith("https://")) {
                        status = "请填写名称与以 https:// 开头的地址"
                    } else {
                        onAddChannel(
                            PlaybackChannel(
                                id = "custom-${System.currentTimeMillis()}",
                                name = name.trim(),
                                group = "自定义",
                                province = "自定义",
                                officialPage = url.trim(),
                                playMode = mode.trim().ifBlank { "direct-url" },
                                selector = selector.trim().ifBlank { null },
                                isCustom = true
                            )
                        )
                        status = "已添加：${name.trim()}"
                        name = ""; url = ""
                    }
                }) { Text("添加频道") }
                Button(onClick = onClose) { Text("返回 (菜单键)") }
                Text(status, color = Color(0xFFFFD28A), fontSize = 14.sp, modifier = Modifier.align(Alignment.CenterVertically))
            }

            Spacer(Modifier.height(10.dp))
            Text("已添加的自定义频道：", color = Color.White, fontSize = 20.sp)
            LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.weight(1f)) {
                itemsIndexed(customChannels, key = { _, c -> c.id }) { _, c ->
                    Row(
                        modifier = Modifier.fillMaxWidth().height(56.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column {
                            Text(c.name, color = Color.White, fontSize = 18.sp)
                            Text(c.officialPage, color = SecondaryText, fontSize = 12.sp)
                        }
                        Button(onClick = { onDeleteChannel(c.id) }) { Text("删除") }
                    }
                }
            }
        }
    }
}
