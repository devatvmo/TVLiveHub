# 官方频道资源登记表

本文件只记录官方入口与核验状态，不代表已确认可播放。

| 频道/平台 | 官方入口 | 接入方式 | 状态 | 备注 |
|---|---|---|---|---|
| 央视频 | https://www.yangshipin.cn/ | 待核验 | 待验证 | 需确认官方页面嵌入及播放授权 |
| 北京广播电视台 | 待核验官方直播入口 | 待核验 | 待验证 | 不预设媒体地址 |
| 内蒙古广播电视台（奔腾融媒） | https://www.nmtv.cn/ | 官方 WebView 官网入口 | 待实机验证 | 官方官网入口已接入；具体电视频道直播页需继续定位 |
| 浙江广电直播 | https://www.cztv.com/liveTV | 官方 WebView 直播页面 | 待实机验证 | 使用用户提供的官方直播入口，未确认首帧/声音 |
| 广东广播电视台（荔枝网） | https://www.gdtv.cn/tvChannelDetail/43 | 官方 WebView 频道详情页 | 待实机验证 | 使用用户提供的荔枝网直播频道入口，未确认首帧/声音 |
| 广西广播电视台 | https://tv.gxtv.cn/channel/channelivePlay_5e923d82058e11e9ba67e41f13b60c62.html | 官方 WebView 频道直播页 | 待实机验证 | 使用用户提供的广西广电官方直播入口，未确认首帧/声音 |
| 云南广播电视台 | https://www.yntv.cn/live.html | 官方 WebView 直播页面 | 待实机验证 | 使用用户提供的云南广电官方直播入口，未确认首帧/声音 |
| 云南·红河州广播电视台（红河） | https://www.hh.cn/ynhhzMini/site/tv | 官方 WebView 电视页面 | 待实机验证 | 作为云南省内红河州地方广电资源归入云南；使用用户提供的入口，未确认首帧/声音 |
| 贵州广播电视台 | https://www.gzstv.com/tv/ch01 | 官方 WebView 频道直播页 | 待实机验证 | 使用用户提供的贵州广电官方直播入口，未确认首帧/声音 |
| 深圳广播电影电视集团（深圳广电） | https://www.sztv.com.cn/dianshi.shtml?id=7868 | 官方 WebView 电视页面 | 待实机验证 | 使用用户提供的深圳广电官方电视页面，未确认首帧/声音 |
| 吉林广播电视台（吉祥新闻） | https://www.jlntv.cn/tv?id=104 | 配置驱动 WebView + jlntv 适配器（15 频道） | 待实机验证 | Nuxt + video.js，页内点 .item-wp 换台；省级流带签名，勿写死 URL |
| 黑龙江广播电视台（东北网） | https://www.dbw.cn/zhibodan/zhibo_dan/hljws/ | 配置驱动 WebView + direct-url（7 频道） | 待实机验证 | 静态页内联 m3u8，自研 vplayer，video 在 #mse |
| 海南网络广播电视台 | https://www.hnntv.cn/live.html?playType=livePlay&channelId=3&referPage=home | 配置驱动 WebView + hnntv 适配器（7 频道） | 待实机验证 | jQuery + video.js，频道条由 /api/channel 动态渲染 |
| 湖北广播电视台（长江云） | https://news.hbtv.com.cn/app/tv/433 | 配置驱动 WebView + direct-url（6 频道） | 待实机验证 | Aliplayer 2.8.1，auth_key 30 分钟有效，整页重载重签；服务端下发 client-id Cookie |
| 陕西网络广播电视台 | http://live.snrtv.com/ | 配置驱动 WebView + snrtv 适配器（8 频道） | 待实机验证 | DPlayer + hls.js，全站 HTTP-only（已加 network_security_config 放行）；流 AES 混淆，勿写死 |
| 甘肃广播电视台（丝路明珠网） | https://www.gstv.com.cn/#/tv | 配置驱动 WebView + gstv 适配器（6 频道） | 待实机验证 | Vite + Vue3 + PureHlsPlayer，API 取频道，静态 m3u8 直链 |
| 新疆广播电视台（丝路视听） | https://xjtvs.com.cn/column/tv/434 | 配置驱动 WebView + xjtvs 适配器（6 频道） | 待实机验证 | Nuxt + DPlayer，频道 API 带 POW 签名，频道条 .chnnel-item |
| 宁夏网络广播电视台 | https://www.nxtv.com.cn/19/19kds/dsp/ | 配置驱动 WebView + nxtv 适配器（3 频道） | 待实机验证 | jQuery + CmcPlayer + hls.js，静态 m3u8 直链，换台有探测延迟 |

## 核验等级
1. 官网可访问：仅确认域名/官网可打开。
2. 直播页面可访问：具体频道直播页面可打开。
3. 首帧已验证：在目标电视盒子上确认视频画面和声音均正常。

只有第 3 级可以标记为“实机已验证”。登录、会员、地区限制或 DRM 保护内容不纳入绕过范围。


## 卫视来源调整（2026-12-03）

卫视分组保留频道归类，但频道实际播放来源不再一律继承央视频：

| 卫视频道 | 实际来源平台 | 官方入口/适配方式 | 状态 |
|---|---|---|---|
| 山西卫视 | 山西广播电视台 | https://www.sxrtv.com/tv/index.shtml | 已接入适配器，待电视盒子复测 |
| 内蒙古卫视 | 内蒙古广播电视台 | https://www.nmtv.cn/liveTv | 已接入适配器，待电视盒子复测 |
| 吉林卫视 | 吉林广播电视台 | https://www.jlntv.cn/tv?id=104 | 已接入适配器，待电视盒子复测 |
| 云南卫视 | 云南广播电视台 | https://www.yntv.cn/live.html | 已接入适配器，待电视盒子复测 |
| 西藏卫视 | 西藏广播电视台 | https://www.vtibet.com/ | 官方网站入口已登记，未确认首页直接播放 |
| 陕西卫视 | 陕西广播电视台 | http://live.snrtv.com/ | 已接入适配器，待电视盒子复测 |
| 甘肃卫视 | 甘肃广播电视台（丝路明珠网） | https://www.gstv.com.cn/#/tv | 已接入适配器，待电视盒子复测 |
| 青海卫视 | 青海广播电视台（长云网） | https://www.qhbtv.com.cn/new_index/live/folder2646/ | 官方频道页已登记，待电视盒子复测 |
| 宁夏卫视 | 宁夏广播电视台 | https://www.nxtv.com.cn/19/19kds/dsp/ | 已接入适配器，待电视盒子复测 |

说明：卫视分组名称与播放来源平台分离；地方广电来源通过频道级来源映射复用现有适配器。西藏、青海目前仅登记可核验的官方入口，不代表已经通过设备播放验收。
