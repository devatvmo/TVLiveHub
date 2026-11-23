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

  if (typeof window.main !== 'object' || window.main === null) {
    console.error('[DirectLive] window.main bridge missing. Host must addJavascriptInterface(..., "main").');
    return;
  }
  if (SELECTOR === '%selector%' || SELECTOR === 'null') {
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

  function setup(v) {
    if (v.__directLiveSetup) return;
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
    if (ENTER_BTN && ENTER_BTN !== 'null' && ENTER_BTN !== '%enter_fullscreen_button%') {
      var btn = document.querySelector(ENTER_BTN);
      if (btn) { btn.click(); return; }
    }
    // 本模板不直接 requestFullscreen：让宿主接管，走原生 View 合成层。
    call('schemeEnterFullscreen');
  }

  function loop(counter) {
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
