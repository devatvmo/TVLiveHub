# 技术架构（TVLiveHub / 网页通用播放器）

## 平台基线
- Kotlin、Android TV / Android TV Box。
- minSdk 26、compileSdk 35、targetSdk 34。
- Jetpack Compose + Material 3，横屏沉浸式全屏。
- JDK 17、Gradle 8.9。

## 播放架构：WebView 优先
- Android 系统 WebView 是默认和主要的网页播放宿主。首选直接打开电视台官方直播网页，让原站播放器、登录、频道菜单和页面功能自行工作。
- `webpage`：原站网页模式。不注入站点脚本，不重做播放器；仅供具体频道明确配置为官方网页播放时使用，不再额外生成独立的“打开官方网站直播页”目录项。
- `direct-url`：一个频道有独立官方网页地址时，WebView 按频道打开对应网页；只有需要时才注入轻量通用模板。
- `in-page-switch`：只有在官网结构已验证且需要统一应用内切台时，才加载该站点专用 adapter。
- Media3 ExoPlayer 仅作为明确授权直连 HLS/DASH 地址的辅助引擎，不是接入直播网站的前置条件。
- 任意时刻只保留一个活动播放会话。旧会话先停止/静音，再销毁或加载新会话。
- 页面加载完成与视频首帧分开处理。跨域 iframe、DRM 或自定义播放器无法暴露首帧时，不用探针失败阻止原站页面显示，也不得伪造首帧成功。

## 官方来源目录
- `manifest.json` 管理官方平台、频道、原站 URL、播放模式、官方域名、登录要求和 adapter。
- 每个平台的 `matchHosts` 声明允许的官方主框架跳转域名；播放器不再维护一份所有网站共用的硬编码域名列表。
- 央视直播统一由央视频官方 H5 页面提供；央视网 tv.cctv.com 为 Flash 页面、WebView 无法播放，已从清单移除。卫视在地方平台之外仍可保留央视频来源作为备选。
- 不因某省已有地方平台就从其他官方平台隐藏同一卫视频道。
- 未经目标电视设备验证的频道不得标记为“已验证可播放”。

## UI 与遥控器
- 首页：省级/平台网格、当前分类频道网格；无收藏、无最近播放。
- 应用适配播放模式：上/下换台，确定或左键打开三栏频道列表。
- 三栏频道列表：左栏央视/卫视/地方台分类，中栏频道，右栏官方节目单。打开时默认定位当前频道；无官方 EPG 时明确显示暂无，不虚构节目。
- 三栏内左右切换栏位、上下移动焦点；确定键在频道栏选择频道；返回关闭列表。
- 原站网页模式：方向键和确定键交给官网网页自身；菜单键打开应用频道列表，Channel Up/Down 仍可切换应用频道入口。
- Activity 是物理遥控器按键的单一分发入口；禁止同时在 dispatchKeyEvent 与 onKeyDown 重复执行同一个动作。
- 首页根焦点显示后主动 requestFocus；省份网格和频道网格使用统一的方向键导航状态。

## 生命周期与兼容
- 页面 onPageFinished 只表示网页加载完成，不等于视频首帧。
- 网页模式在 onPageFinished 后撤掉应用遮罩，让官网自己的播放器继续加载。
- HTMLVideoElement 可访问时使用首帧探针；探针仅报告事实，不作为跨域页面的访问前提。
- WebView dispose 时尽力 pause/mute 视频、onPause、stopLoading、about:blank、移除 JS bridge 并 destroy。
- SSL 错误必须 cancel；不绕过登录、会员、地区限制或 DRM。
- 不代理、下载、存储或转发官方网页媒体流。

## 构建与验收
- GitHub Actions 先运行 `node tools/verify_adapters.js`，再执行 `:app:assembleDebug`。
- 自动构建成功仅代表适配器契约与 APK 编译通过；遥控器、播放首帧、音频、网站全屏必须在真实电视盒子验收。
