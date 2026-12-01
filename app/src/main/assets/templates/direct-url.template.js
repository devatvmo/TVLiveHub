/*
 * direct-url.template.js —— 直达播放页平台的通用薄模板
 *
 * 适用场景（manifest 里 playMode = "direct-url"）：
 *   每个频道直接给一个播放页 URL，页面里有 <video>，
 *   换台 = loadUrl 重载，不需要在页面内点频道列表。
 *
 * 用法：
 *   1. manifest 里填好 selector / enterFullscreenButton / namespace；
 *   2. 宿主在 onPageFinished(progress=100) 时：
 *        a. 把本模板的占位符替换成平台配置：
 *             %selector%               → manifest.selector
 *             %enter_fullscreen_button% → manifest.enterFullscreenButton（没有就填 "null"）
 *             %playing_check_enabled%  → manifest.playingCheckEnabled（true/false）
 *             %namespace%              → manifest.namespace
 *        b. evaluateJavascript(替换后的整段 JS)
 *   3. 宿主实现 window.main 回调（见下方契约）；若用别的名字，改 JS 里的 window.main。
 *
 * 设计取自 WebViewTvLive 的 default_js_template.js，做两点适配：
 *   - 增加 mute(v) 供换台静音；
 *   - 首帧信号 notifyPlaying 走 timeupdate，比轮询 videoWidth 更准。
 *
 * 铁律：
 *   1. 只碰播放器祖先之外的节点。隐藏播放器任何祖先 = 黑屏。
 *   2. <video> 是独立硬件合成层，遮罩/等待页必须用宿主原生 View。
 *   3. 静音与恢复由宿主控制，本脚本不擅自把 muted 设回 false。
 */
(function () {
  'use strict';

  var SELECTOR = '%selector%';
  var ENTER_BTN = '%enter_fullscreen_button%';
  var PLAYING_CHECK = %playing_check_enabled%;
  var NS = '%namespace%';
  // 平台可选的遮罩/浮层选择器（如山东 #mask），由 manifest.hideSelectors 注入 JSON 数组字面量。
  var HIDE_SELECTORS = %hide_selectors%;

  if (typeof window.main !== 'object' || window.main === null) {
    console.error('[DirectLive] window.main bridge missing. Host must addJavascriptInterface(..., "main").');
    return;
  }
  // 不用再判断字面量 '%selector%'——宿主全局替换后该字面量会变成真实 selector，
  // 反而把正常配置误判为未配置。只判断空/占位残留即可。
  if (!SELECTOR || SELECTOR === 'null' || SELECTOR.charAt(0) === '%') {
    console.error('[DirectLive] selector not configured.');
    return;
  }

  var video = null;
  var lastNotify = 0;
  var state = { ready: false, lastError: '' };

  function call(name) {
    var fn = window.main && window.main[name];
    if (typeof fn === 'function') {
      try { fn.apply(window.main, Array.prototype.slice.call(arguments, 1)); }
      catch (e) { console.error('[DirectLive] call ' + name + ' failed: ' + e); }
    }
  }

  function reportSize(v) {
    if (v && v.videoWidth > 0 && v.videoHeight > 0) {
      call('setVideoSize', v.videoWidth, v.videoHeight);
    }
  }

  function onTimeUpdate() {
    if (!video) return;
    var now = Date.now();
    if (now - lastNotify >= 1000) {
      lastNotify = now;
      if (PLAYING_CHECK) call('notifyPlaying');
    }
  }

  /* 隐藏平台页面的黑遮罩/浮层（如山东 #mask opacity:.9 z-index:100 盖住视频 → 有声音没图像）。
   * 只在 manifest 显式声明 hideSelectors 时生效；每次 loop 重扫都执行，覆盖脚本延迟创建。 */
  function hideOverlays() {
    if (!HIDE_SELECTORS || !HIDE_SELECTORS.length) return;
    for (var i = 0; i < HIDE_SELECTORS.length; i++) {
      try {
        var nodes = document.querySelectorAll(HIDE_SELECTORS[i]);
        for (var j = 0; j < nodes.length; j++) {
          nodes[j].style.setProperty('display', 'none', 'important');
        }
      } catch (e) {}
    }
  }

  function setup(v) {
    if (v.__directLiveSetup) return;
    hideOverlays();
    if (document.fullscreenElement) {
      try { document.exitFullscreen(); } catch (e) {}
    }
    v.autoplay = true;
    v.defaultMuted = false;
    v.style['object-fit'] = 'fill';
    v.addEventListener('play', function () {
      lastNotify = Date.now();
      if (PLAYING_CHECK) call('notifyPlaying');
      reportSize(v);
      enterFullscreen();
    });
    v.addEventListener('timeupdate', onTimeUpdate);
    v.addEventListener('canplay', function () { reportSize(v); });
    v.addEventListener('error', function (e) { state.lastError = 'video error'; });
    v.__directLiveSetup = true;
  }

  function enterFullscreen() {
    if (ENTER_BTN && ENTER_BTN !== 'null' && ENTER_BTN.charAt(0) !== '%') {
      var btn = document.querySelector(ENTER_BTN);
      if (btn) { btn.click(); return; }
    }
    // 本模板不直接 requestFullscreen：让宿主接管，走原生 View 合成层。
    call('schemeEnterFullscreen');
  }

  function loop(counter) {
    hideOverlays(); // 遮罩可能是页面脚本延迟插入的，持续清理
    if (!video || !document.documentElement.contains(video)) {
      video = null;
      state.ready = false;
      var el = null;
      try { el = document.querySelector(SELECTOR); }
      catch (e) { state.lastError = String(e); }
      if (el && el.tagName === 'VIDEO') {
        video = el;
        state.ready = true;
        setup(video);
      }
    }
    setTimeout(function () { loop(counter + 1); }, document.fullscreenElement ? 5000 : 1000);
  }

  // 统一契约（direct-url 模式下宿主只用到 ready / mute / notifyPlaying）
  window[NS] = {
    ready: false,
    lastError: '',
    mute: function (v) {
      var list = document.querySelectorAll('video');
      for (var i = 0; i < list.length; i++) list[i].muted = !!v;
    },
    _sync: function () {
      this.ready = state.ready;
      this.lastError = state.lastError;
    }
  };

  document.addEventListener('DOMContentLoaded', function () { loop(0); }, false);
  window.addEventListener('load', function () { loop(0); }, false);
  window.addEventListener('pageshow', function () { loop(0); }, false);
  window.addEventListener('resize', function () { if (video) reportSize(video); }, false);
  loop(0);
})();
