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

private class LiveRemoteController {
    var onKey: ((Int) -> Boolean)? = null
    fun dispatch(keyCode: Int): Boolean = onKey?.invoke(keyCode) == true
}

/** 频道抽屉按平台（province）分组；indices 保存全局 channel 下标，换台仍走 selectedIndex。 */
private data class DrawerCategory(val name: String, val indices: List<Int>)

class MainActivity : ComponentActivity() {
    private val remoteController = LiveRemoteController()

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
        // Intercept D-pad/back before WebView or its fullscreen custom view can consume them.
        if (event.action == KeyEvent.ACTION_DOWN) {
            // Ignore BACK key repeats: a long press must not count as two presses to exit.
            if (event.keyCode == KeyEvent.KEYCODE_BACK && event.repeatCount > 0) return true
            if (remoteController.dispatch(event.keyCode)) return true
        }
        return super.dispatchKeyEvent(event)
    }

    // Fallback for TV remotes whose key events reach Activity.onKeyDown after decor dispatch.
    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode == KeyEvent.KEYCODE_BACK && event.repeatCount > 0) return true
        if (remoteController.dispatch(keyCode)) return true
        return super.onKeyDown(keyCode, event)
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
    remoteController: LiveRemoteController,
    onAddChannel: (PlaybackChannel) -> Unit,
    onDeleteChannel: (String) -> Unit
) {
    var selectedIndex by remember { mutableIntStateOf(0) }
    var page by remember { mutableStateOf("home") }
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

    val selectedChannel = channels[selectedIndex.coerceIn(channels.indices)]
    val waitingForSurface = if (selectedChannel.playMode == "webpage") !pageReady else !firstFrame
    val rootFocusRequester = remember { FocusRequester() }
    val homeFocusRequester = remember { FocusRequester() }
    val drawerFocusRequester = remember { FocusRequester() }
    var drawerFocusedIndex by remember { mutableIntStateOf(0) }
    var drawerCategoryIndex by remember { mutableIntStateOf(0) }

    // 频道抽屉分类：按平台归组，保持 manifest 顺序；空 group 归入“其他”。
    val drawerCategories = remember(channels) {
        val grouped = LinkedHashMap<String, MutableList<Int>>()
        channels.forEachIndexed { index, channel ->
            val key = channel.province.ifBlank { channel.group.ifBlank { "其他" } }
            grouped.getOrPut(key) { mutableListOf() }.add(index)
        }
        grouped.map { (name, indices) -> DrawerCategory(name, indices) }
    }

    fun openDrawer() {
        drawerCategoryIndex = drawerCategories.indexOfFirst { selectedIndex in it.indices }
            .coerceAtLeast(0)
        drawerFocusedIndex = selectedIndex
        drawerOpen = true
    }

    fun moveDrawerFocus(delta: Int) {
        val indices = drawerCategories.getOrNull(drawerCategoryIndex)?.indices ?: return
        if (indices.isEmpty()) return
        val pos = indices.indexOf(drawerFocusedIndex)
        val next = if (pos < 0) 0 else (pos + delta + indices.size) % indices.size
        drawerFocusedIndex = indices[next]
    }

    fun switchDrawerCategory(delta: Int) {
        if (drawerCategories.isEmpty()) return
        drawerCategoryIndex = (drawerCategoryIndex + delta + drawerCategories.size) % drawerCategories.size
        drawerFocusedIndex = drawerCategories[drawerCategoryIndex].indices.firstOrNull() ?: selectedIndex
    }

    val context = LocalContext.current
    val activity = context as? ComponentActivity
    var exitConfirmOpen by remember { mutableStateOf(false) }
    val cancelExitFocusRequester = remember { FocusRequester() }

    // One back-state machine is shared by Activity key dispatch and Compose system back.
    // Close transient UI first, return from playback to Home, and confirm app exit from Home.
    val handleBack: () -> Unit = {
        when {
            exitConfirmOpen -> exitConfirmOpen = false
            settingsOpen -> settingsOpen = false
            drawerOpen -> drawerOpen = false
            page == "live" -> page = "home"
            else -> exitConfirmOpen = true
        }
    }
    LaunchedEffect(exitConfirmOpen) {
        if (exitConfirmOpen) {
            delay(100)
            cancelExitFocusRequester.requestFocus()
        }
    }
    BackHandler(onBack = handleBack)

    // Keep the Activity-level key dispatcher registered continuously.
    // SideEffect refreshes the lambda after state changes without a null-listener gap.
    SideEffect {
        remoteController.onKey = { code ->
            // Let the original broadcaster UI receive D-pad/OK keys in webpage mode.
            // MENU opens the app-wide channel catalogue; CHANNEL_UP/DOWN switch app entries.
            if (page == "live" && selectedChannel.playMode == "webpage" && !drawerOpen && !settingsOpen) {
                when (code) {
                    KeyEvent.KEYCODE_CHANNEL_UP -> { switchChannel(-1); true }
                    KeyEvent.KEYCODE_CHANNEL_DOWN -> { switchChannel(1); true }
                    KeyEvent.KEYCODE_MENU -> { openDrawer(); true }
                    KeyEvent.KEYCODE_SETTINGS -> { settingsOpen = true; true }
                    KeyEvent.KEYCODE_BACK -> { handleBack(); true }
                    else -> false
                }
            } else when (code) {
                KeyEvent.KEYCODE_DPAD_LEFT -> if (page == "live") {
                    if (drawerOpen) drawerOpen = false else openDrawer()
                    true
                } else false
                KeyEvent.KEYCODE_DPAD_RIGHT -> if (page == "live" && drawerOpen) {
                    switchDrawerCategory(1)
                    true
                } else false
                KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_CHANNEL_UP -> if (page == "live") {
                    if (drawerOpen) moveDrawerFocus(-1) else switchChannel(-1)
                    true
                } else false
                KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_CHANNEL_DOWN -> if (page == "live") {
                    if (drawerOpen) moveDrawerFocus(1) else switchChannel(1)
                    true
                } else false
                KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> if (page == "live" && drawerOpen) {
                    selectedIndex = drawerFocusedIndex
                    drawerOpen = false
                    reloadToken++; firstFrame = false; playbackError = null; noContentHint = false; infoVisible = true
                    true
                } else false
                KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_SETTINGS -> {
                    settingsOpen = true
                    true
                }
                KeyEvent.KEYCODE_BACK -> {
                    if (settingsOpen) { settingsOpen = false; true }
                    else { handleBack(); true }
                }
                else -> false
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
        ) {        key("${selectedChannel.id}-$reloadToken") {
            LivePlaybackSurface(
                channel = selectedChannel,
                modifier = Modifier.fillMaxSize(),
                onFirstFrame = { firstFrame = true; playbackError = null; noContentHint = false },
                onError = { message -> playbackError = message },
                onPageReady = { pageReady = true; playbackError = null; noContentHint = false }
            )
        }

        LaunchedEffect(selectedChannel.id, reloadToken, selectedChannel.playMode) {
            if (selectedChannel.playMode != "webpage") {
                delay(10000)
                if (!firstFrame && playbackError == null) noContentHint = true
            }
        }

        if (waitingForSurface) {
            WaitingOverlay(
                channelName = selectedChannel.name,
                error = playbackError,
                noContentHint = noContentHint,
                onRetry = { reloadToken++; playbackError = null; noContentHint = false }
            )
        }

        if (infoVisible || waitingForSurface) {
            ChannelInfoOverlay(
                channel = selectedChannel,
                firstFrame = firstFrame,
                modifier = Modifier.align(Alignment.TopStart)
            )
        }

        if (drawerOpen) {
            Row(
                modifier = Modifier.fillMaxSize().background(Color(0x99000000)).zIndex(5f)
            ) {
                ChannelDrawer(
                    channels = channels,
                    categories = drawerCategories,
                    categoryIndex = drawerCategoryIndex,
                    selectedIndex = selectedIndex,
                    focusRequester = drawerFocusRequester,
                    focusedIndex = drawerFocusedIndex,
                    onCategoryChange = { drawerCategoryIndex = it },
                    onMoveFocus = { drawerFocusedIndex = it },
                    onClose = { drawerOpen = false },
                    onSelect = {
                        selectedIndex = it
                        drawerOpen = false
                        infoVisible = true
                        reloadToken++
                        firstFrame = false
                        playbackError = null
                    },
                    modifier = Modifier.width(430.dp).fillMaxHeight().background(Panel)
                )
                Spacer(Modifier.weight(1f))
            }
        }

        Text(
            text = if (selectedChannel.playMode == "webpage") {
                "方向键/确定：网页操作    菜单键：频道目录    频道+/-：切换入口    返回：首页"
            } else {
                "↑↓ 换台    ← 频道列表    OK 信息    菜单键 设置    返回 返回首页"
            },
            color = Color(0x99FFFFFF),
            fontSize = 13.sp,
            modifier = Modifier.align(Alignment.BottomStart).padding(start = 30.dp, bottom = 22.dp)
        )

        if (settingsOpen) {
            SettingsScreen(
                channels = channels,
                onClose = { settingsOpen = false },
                onAddChannel = onAddChannel,
                onDeleteChannel = onDeleteChannel
            )
        }
    }
}

@Composable
private fun HomeScreen(
    channels: List<PlaybackChannel>,
    selectedIndex: Int,
    focusRequester: FocusRequester,
    onOpenLive: (Int) -> Unit
) {
    val columns = 4
    val provinces = remember(channels) { channels.map { it.province }.distinct() }
    var selectedProvinceIndex by remember(selectedIndex) {
        mutableIntStateOf(provinces.indexOf(channels[selectedIndex].province).coerceAtLeast(0))
    }
    var provinceFocusIndex by remember { mutableIntStateOf(selectedProvinceIndex) }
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
            .filter { it.second.province == currentProvince }
    }
    val rows = provinceChannels.chunked(columns)
    val listState = rememberLazyListState()
    val provinceScrollState = rememberScrollState()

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

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Background)
            .focusRequester(focusRequester)
            .focusable()
            .onPreviewKeyEvent { event ->
                if (event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                when (event.key) {
                    Key.DirectionLeft -> {
                        if (tabsFocused) {
                            val rowStart = (provinceFocusIndex / columns) * columns
                            selectProvinceFocus(if (provinceFocusIndex == rowStart) minOf(rowStart + columns - 1, provinceGridItemCount - 1) else provinceFocusIndex - 1)
                        } else {
                            val rowStart = (focusedChannelIndex / columns) * columns
                            focusedChannelIndex = if (focusedChannelIndex == rowStart) minOf(rowStart + columns - 1, provinceChannels.lastIndex) else focusedChannelIndex - 1
                        }
                        true
                    }
                    Key.DirectionRight -> {
                        if (tabsFocused) {
                            val rowStart = (provinceFocusIndex / columns) * columns
                            val rowEnd = minOf(rowStart + columns - 1, provinceGridItemCount - 1)
                            selectProvinceFocus(if (provinceFocusIndex >= rowEnd) rowStart else provinceFocusIndex + 1)
                        } else {
                            val rowStart = (focusedChannelIndex / columns) * columns
                            val rowEnd = minOf(rowStart + columns - 1, provinceChannels.lastIndex)
                            focusedChannelIndex = if (focusedChannelIndex >= rowEnd) rowStart else focusedChannelIndex + 1
                        }
                        true
                    }
                    Key.DirectionUp -> {
                        if (tabsFocused) {
                            if (provinceFocusIndex >= columns) selectProvinceFocus(provinceFocusIndex - columns)
                        } else if (focusedChannelIndex < columns) {
                            tabsFocused = true
                            provinceFocusIndex = selectedProvinceIndex
                        } else focusedChannelIndex -= columns
                        true
                    }
                    Key.DirectionDown -> {
                        if (tabsFocused) {
                            if (provinceFocusIndex + columns < provinceGridItemCount) selectProvinceFocus(provinceFocusIndex + columns)
                            else {
                                tabsFocused = false
                                focusedChannelIndex = 0
                            }
                        } else if (focusedChannelIndex + columns < provinceChannels.size) {
                            focusedChannelIndex += columns
                        }
                        true
                    }
                    Key.DirectionCenter, Key.Enter, Key.NumPadEnter -> {
                        if (tabsFocused) {
                            if (hasMoreProvinces && provinceFocusIndex == provinces.size.coerceAtMost(16)) {
                                showAllProvinces = true
                                provinceFocusIndex = 16
                            } else {
                                tabsFocused = false
                                focusedChannelIndex = 0
                            }
                        } else provinceChannels.getOrNull(focusedChannelIndex)?.first?.let(onOpenLive)
                        true
                    }
                    else -> false
                }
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
                    Text("广电官方直播", color = SecondaryText, fontSize = 11.sp)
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
                Text("${channels.size} 个频道资源", color = Color(0xFF829BB4), fontSize = 10.sp)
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
    selectedIndex: Int,
    focusRequester: FocusRequester,
    focusedIndex: Int,
    onCategoryChange: (Int) -> Unit,
    onMoveFocus: (Int) -> Unit,
    onClose: () -> Unit,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier
) {
    Column(
        modifier.padding(start = 26.dp, end = 20.dp, top = 28.dp, bottom = 22.dp)
    ) {
        Text("频道列表", color = Color.White, fontSize = 27.sp)
        Text("← 关闭    → 切换分类    ↑↓ 选择    OK 播放", color = SecondaryText, fontSize = 13.sp)
        Spacer(Modifier.height(16.dp))
        if (categories.isNotEmpty()) {
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                itemsIndexed(categories) { index, category ->
                    val selected = index == categoryIndex
                    Surface(
                        color = if (selected) Color(0xFF244875) else Panel,
                        border = if (selected) BorderStroke(2.dp, Accent) else null,
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier.height(42.dp).clickable {
                            onCategoryChange(index)
                            category.indices.firstOrNull()?.let(onMoveFocus)
                        }
                    ) {
                        Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(horizontal = 12.dp)) {
                            Text(
                                "${category.name} ${category.indices.size}",
                                color = if (selected) Color.White else SecondaryText,
                                fontSize = 14.sp
                            )
                        }
                    }
                }
            }
            Spacer(Modifier.height(14.dp))
            val current = categories[categoryIndex.coerceIn(categories.indices)]
            Text("${current.name} · ${current.indices.size} 个频道", color = Color(0xFFD8E6F8), fontSize = 15.sp)
            Spacer(Modifier.height(10.dp))
            LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                itemsIndexed(current.indices, key = { _, index -> channels[index].id }) { _, index ->
                    val channel = channels[index]
                    val focused = focusedIndex == index
                    Surface(
                        color = when { focused -> Color(0xFF244875); selectedIndex == index -> Color(0xFF1A2B42); else -> Color.Transparent },
                        border = if (focused) BorderStroke(2.dp, Accent) else null,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier.fillMaxWidth().height(76.dp)
                    ) {
                        Row(Modifier.fillMaxSize().padding(horizontal = 18.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text(channel.name, color = Color.White, fontSize = 19.sp)
                                Text("官方网页 · 待实机验证", color = SecondaryText, fontSize = 12.sp)
                            }
                            if (selectedIndex == index) Text("正在播放", color = Color(0xFF9CC7FF), fontSize = 12.sp)
                        }
                    }
                }
            }
        }
        Spacer(Modifier.weight(1f))
        Text("← / 返回关闭    → 切分类    ↑↓ 换焦点    OK 播放", color = SecondaryText, fontSize = 12.sp)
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
