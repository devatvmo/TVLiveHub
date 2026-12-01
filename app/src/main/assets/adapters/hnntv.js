/*
 * hnntv.js —— 海南网络广播电视台（hnntv.cn）适配器
 *
 * 实测技术栈（2026-12-01 抓取页面 + live.js/config.js 确认）：
 *   - 静态页 /live.html?playType=livePlay&channelId=<id>&referPage=home
 *   - jQuery 3.6 + video.js 7 + HLS，播放器 <video id="myPlayer" class="video-js">
 *   - 频道列表由 GET /api/channel?type=1 动态渲染成
 *       .live-bars ul li a  onclick="getProgramList(id, this, code)"
 *     7 个频道：13 海南卫视 / 5 三沙 / 1 自贸 / 3 新闻 / 4 社会与法 / 6 文旅 / 7 少儿
 *   - 换台 = 点该 a → getProgramList → GET /api/schedule/byDay
 *       → GET https://ps.hnntv.cn/ps/livePlayUrl?channelCode=<code>
 *       → playerObj.dispose() + 重建 video.js，history.replaceState 软路由
 *   - 免登录。
 *
 * 关键点：
 *   · 频道 a 是 JS 动态生成的，冷启动需等 AJAX 返回，switchTo 带重试
 *   · video.js 换台时 dispose+重建，rescan 每次重找 video
 *   · 软路由 replaceState 不触发 onPageFinished，靠定时兜底
 *   · 宿主 shouldOverrideUrlLoading 需放行 hnntv.cn
 * 契约见 docs/空壳播放器接入规范.md：window.HnLive.{ready,switchTo,rescan,setMode,mute,lastError}
 *
 * 铁律：不隐藏 <video> 祖先链任何层（黑屏头号原因）。
 */
(function () {
  'use strict';

  var NS = 'HnLive';
  if (window['__ADAPTER_' + NS + '__']) {
    try { window[NS].rescan(); } catch (e) {}
    return;
  }
  window['__ADAPTER_' + NS + '__'] = true;

  var CFG = {
    playerSelectors: [
      '#myPlayer',
      '.video-box video',
      '.video-js video',
      'video'
    ],
    channelSelector: '.live-bars ul li a'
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
          'body.tvlive-tv-mode .video-box{background:#000;}' +
          'body.tvlive-tv-mode .vjs-big-play-button{display:none!important;}';
        (document.head || document.documentElement).appendChild(st);
      }
    } catch (e) { state.lastError = String(e); }
    return true;
  }

  function itemName(el) { return el ? (el.textContent || '').trim() : ''; }

  /* 从 onclick="getProgramList(13, this, 'code')" 里抠出数字 id（id 兜底匹配） */
  function itemId(el) {
    if (!el) return '';
    var oc = el.getAttribute && (el.getAttribute('onclick') || '') || '';
    var m = oc.match(/getProgramList\s*\(\s*(\d+)/i);
    return m ? m[1] : '';
  }

  function findChannel(channel) {
    var name = channel && (channel.name || channel.displayName);
    var id = channel && channel.id;
    var target = norm(name);
    var items = $$(CFG.channelSelector);
    for (var i = 0; i < items.length; i++) {
      var el = items[i];
      if (target && norm(itemName(el)) === target) return el;
      if (id && itemId(el) === String(id)) return el;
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
            if (!known) { fresh = true; }   // video.js dispose 后是全新元素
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

  // 统一契约：switchTo({id, name, displayName}, cb)
  function switchTo(channel, cb) {
    state.lastError = '';
    __muteForSwitch();
    var tries = 0, maxTries = 12, done = false;
    function attempt() {
      tries++;
      var el = findChannel(channel);
      if (el) {
        try {
          done = clickChannel(el);
          if (!done) state.lastError = 'click failed';
        } catch (e) { state.lastError = String(e); }
      }
      if (done) {
        apply();
        setTimeout(function () { rescan(); }, 700);
        setTimeout(function () { rescan(); }, 1600);
        if (typeof cb === 'function') cb({ ok: true, tries: tries });
        return;
      }
      if (tries < maxTries) { setTimeout(attempt, 350); return; }
      state.lastError = state.lastError || ('channel not found: ' + (channel && channel.name));
      if (typeof cb === 'function') cb({ ok: false, error: state.lastError, tries: tries });
    }
    attempt();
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
  window.addEventListener('popstate', function () {
    setTimeout(function () { rescan(); window[NS]._sync(); }, 300);
  }, false);
  window.addEventListener('resize', function () { apply(); }, false);
  boot();
})();
