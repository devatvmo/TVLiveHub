/*
 * gstv.js —— 甘肃广播电视台 / 丝路明珠网（gstv.com.cn）适配器
 *
 * 实测技术栈（2026-12-01 抓取 Vite chunk 逆向）：
 *   - Vite + Vue3 + hash 路由，入口 https://www.gstv.com.cn/#/tv
 *   - TVPlayer 组件（Live-DzP0fhwN.js）：频道列表由 POST
 *     https://app-api.gstv.com.cn/gs/slmz/live/getTvBroadcastLiveList {type:1}
 *     返回 6 频道（id/liveTitle/liveUrl）
 *   - 播放器 PureHlsPlayer（内置 hls.js），video 在 .live-wrapper/.video-display 内
 *   - 频道条 .channel-panel .channel-item，含 .channel-name（liveTitle）与 active class
 *   - 换台 = 点 .channel-item → r.value=id → computed 取新 liveUrl → PureHlsPlayer src 更新
 *     hls.js 就地换流，video 元素通常不重建
 *   - 6 路 m3u8 为 live.gstv.com.cn/live/<code>.m3u8 无签名静态直链（实测 HTTP 200）
 *   - 免登录；频道条是 AJAX 渲染，冷启动需重试等待
 *
 * 关键点：
 *   · hash SPA，clearBeforeLoad=false（about:blank 会丢 hash 路由）
 *   · 频道条异步渲染，最多重试 15 次 × 400ms ≈ 6s
 *   · hls.js 就地换流，静音检测靠 src/currentTime 变化判定
 * 契约见 docs/空壳播放器接入规范.md：window.GsLive.{ready,switchTo,rescan,setMode,mute,lastError}
 *
 * 铁律：不隐藏 <video> 祖先链任何层（黑屏头号原因）。
 */
(function () {
  'use strict';

  var NS = 'GsLive';
  if (window['__ADAPTER_' + NS + '__']) {
    try { window[NS].rescan(); } catch (e) {}
    return;
  }
  window['__ADAPTER_' + NS + '__'] = true;

  var CFG = {
    playerSelectors: [
      '.video-wrapper video',
      '.video-display video',
      '.player-container video',
      'video'
    ],
    channelSelector: '.channel-panel .channel-item, .channel-list .channel-item'
  };

  var state = { ready: false, lastError: '', mode: 'tv' };

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }
  function norm(s) { return (s || '').replace(/[\s·・\-—_]/g, '').trim().toLowerCase(); }

  function findPlayer() {
    for (var i = 0; i < CFG.playerSelectors.length; i++) {
      var v = $(CFG.playerSelectors[i]);
      if (v && v.tagName === 'VIDEO') return v;
    }
    return null;
  }

  function apply() {
    var v = findPlayer();
    if (!v) return false;
    try {
      document.body.classList.add('tvlive-tv-mode');
      if (!$('#__tvlive_style__')) {
        var st = document.createElement('style');
        st.id = '__tvlive_style__';
        st.textContent =
          'body.tvlive-tv-mode{overflow:hidden;background:#000;}' +
          'body.tvlive-tv-mode .tv-player,.tvlive-tv-mode .player-container{background:#000;}' +
          'body.tvlive-tv-mode .video-wrapper{background:#000;}';
        (document.head || document.documentElement).appendChild(st);
      }
    } catch (e) { state.lastError = String(e); }
    return true;
  }

  function itemName(el) {
    if (!el) return '';
    var n = $('.channel-name', el);
    return ((n && n.textContent) || el.textContent || '').trim();
  }

  function findChannel(channel) {
    var name = channel && (channel.name || channel.displayName);
    var target = norm(name);
    if (!target) return null;
    var items = $$(CFG.channelSelector);
    for (var i = 0; i < items.length; i++) {
      if (norm(itemName(items[i])) === target) return items[i];
    }
    // 名称包含匹配（避免台标/角标文字干扰）
    for (var j = 0; j < items.length; j++) {
      if (norm(itemName(items[j])).indexOf(target) >= 0) return items[j];
    }
    return null;
  }

  function clickChannel(el) {
    if (!el) return false;
    if (typeof el.click === 'function') { el.click(); return true; }
    var ev = document.createEvent('MouseEvents');
    ev.initMouseEvent('click', true, true, window, 0, 0, 0, 0, 0,
      false, false, false, false, 0, null);
    return el.dispatchEvent(ev);
  }

  /* ===== 换台即刻停声音（按 v4.3 注入脚本逻辑） ===== */
  var __swAudio = { seq: 0, timer: null };
  function __unmuteAll() {
    try {
      var vs = document.querySelectorAll('video');
      for (var i = 0; i < vs.length; i++) { try { vs[i].muted = false; } catch (e) {} }
    } catch (e) {}
  }
  function __muteForSwitch() {
    try {
      var tok = ++__swAudio.seq;
      if (__swAudio.timer) { try { clearInterval(__swAudio.timer); } catch (e) {} }
      var vs = document.querySelectorAll('video');
      var snap = [];
      for (var i = 0; i < vs.length; i++) {
        var v = vs[i];
        try { v.muted = true; } catch (e) {}
        var st = '', ct = -1;
        try { st = v.currentSrc || v.src || ''; } catch (e) {}
        try { ct = v.currentTime; } catch (e) {}
        snap.push({ el: v, src: st, t: ct });
      }
      var started = Date.now();
      __swAudio.timer = setInterval(function () {
        try {
          if (tok !== __swAudio.seq) { clearInterval(__swAudio.timer); return; }
          var all = document.querySelectorAll('video');
          var fresh = false;
          for (var a = 0; a < all.length; a++) {
            var nv = all[a];
            var playing = false, vw = 0, nsrc = '', nct = -1;
            try { playing = !nv.paused && nv.currentTime > 0; } catch (e) {}
            try { vw = nv.videoWidth || 0; } catch (e) {}
            try { nsrc = nv.currentSrc || nv.src || ''; } catch (e) {}
            try { nct = nv.currentTime; } catch (e) {}
            if (!playing || vw <= 0) continue;
            var known = false;
            for (var b = 0; b < snap.length; b++) {
              if (snap[b].el === nv) {
                known = true;
                if ((snap[b].src && nsrc && nsrc !== snap[b].src) ||
                    (snap[b].t >= 0 && nct >= 0 && nct < snap[b].t - 0.5)) { fresh = true; }
                break;
              }
            }
            if (!known) { fresh = true; }
            if (fresh) break;
          }
          if (fresh || Date.now() - started > 12000) {
            __unmuteAll();
            clearInterval(__swAudio.timer);
            __swAudio.timer = null;
          }
        } catch (e) {
          __unmuteAll();
          try { clearInterval(__swAudio.timer); } catch (e2) {}
          __swAudio.timer = null;
        }
      }, 150);
    } catch (e) {}
  }
  /* ===== /换台即刻停声音 ===== */

  var __switchPending = null;

  function switchTo(channel, cb) {
    var name = channel && (channel.name || channel.displayName);
    state.lastError = '';
    __muteForSwitch();
    var attempt = 0;
    function tryClick() {
      var el = findChannel(channel);
      if (el) {
        var ok = false;
        try { ok = clickChannel(el); } catch (e) { state.lastError = String(e); }
        if (!ok) state.lastError = state.lastError || ('click failed: ' + name);
        apply();
        setTimeout(function () { rescan(); }, 600);
        setTimeout(function () { rescan(); }, 1500);
        if (typeof cb === 'function') cb({ ok: ok, error: state.lastError });
        return;
      }
      if (++attempt < 15) {
        setTimeout(tryClick, 400);   // AJAX 频道条异步渲染
      } else {
        state.lastError = 'channel not found: ' + name;
        if (typeof cb === 'function') cb({ ok: false, error: state.lastError });
      }
    }
    tryClick();
    return true;
  }

  function rescan() {
    state.lastError = '';
    var ok = apply();
    state.ready = ok || !!findPlayer();
    return state.ready;
  }

  function setMode(m) { state.mode = m || 'tv'; rescan(); }

  function mute(v) {
    var videos = $$('video');
    for (var i = 0; i < videos.length; i++) videos[i].muted = !!v;
  }

  window[NS] = {
    ready: false,
    lastError: '',
    switchTo: switchTo,
    rescan: rescan,
    setMode: setMode,
    mute: mute,
    _sync: function () {
      this.ready = state.ready;
      this.lastError = state.lastError;
    }
  };

  function boot() { rescan(); window[NS]._sync(); }
  document.addEventListener('DOMContentLoaded', boot, false);
  window.addEventListener('load', boot, false);
  window.addEventListener('pageshow', boot, false);
  window.addEventListener('hashchange', function () {
    setTimeout(function () { rescan(); window[NS]._sync(); }, 400);
  }, false);
  window.addEventListener('resize', function () { apply(); }, false);
  boot();
})();
