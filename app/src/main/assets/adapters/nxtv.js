/*
 * nxtv.js —— 宁夏网络广播电视台（nxtv.com.cn）适配器
 *
 * 实测技术栈（2026-12-01 抓取页面 + md.js/cmcPlayer 逆向）：
 *   - jQuery + CmcMediaPlayer + hls.js@latest，静态页 /19/19kds/dsp/
 *   - 频道条 a.tvMenuImg（3 个），alt 属性为 JSON {name,poster,liveUrl}，id 为频道号
 *     56 宁夏卫视 / 111 宁夏公共 / 71 宁夏文旅
 *   - 3 路 m3u8 静态直链无签名：hls.nxhhy.cn/live/nx{ws,gg,wl}1M.m3u8
 *   - 换台点 a → checkM3U8Stream(liveUrl)（Hls.js 探测）→ playerBox() 
 *     → new CmcMediaPlayer('playercontainer') 重建 video（延迟数百毫秒~数秒）
 *   - 免登录。
 *
 * 关键点：
 *   · 换台有 Hls.js MANIFEST_PARSED 探测延迟，video 出现较慢，静音窗口需延长
 *   · video 换台后被重建（playercontainer.html('')），脚本不能缓存 video 引用
 *   · channels 的 id 与页面 a 的 id 一致（56/111/71），优先按 id 精确匹配
 *   · clearBeforeLoad=false
 * 契约见 docs/空壳播放器接入规范.md：window.NxLive.{ready,switchTo,rescan,setMode,mute,lastError}
 *
 * 铁律：不隐藏 <video> 祖先链任何层（黑屏头号原因）。
 */
(function () {
  'use strict';

  var NS = 'NxLive';
  if (window['__ADAPTER_' + NS + '__']) {
    try { window[NS].rescan(); } catch (e) {}
    return;
  }
  window['__ADAPTER_' + NS + '__'] = true;

  var CFG = {
    playerSelectors: ['#playercontainer video', '.newsLeft video', 'video'],
    channelSelector: 'a.tvMenuImg'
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
          'body.tvlive-tv-mode #playercontainer{background:#000;}' +
          'body.tvlive-tv-mode .newsLeft{background:#000;}';
        (document.head || document.documentElement).appendChild(st);
      }
    } catch (e) { state.lastError = String(e); }
    return true;
  }

  function itemName(el) {
    if (!el) return '';
    var p = $('p', el);
    if (p && p.textContent && p.textContent.trim()) return p.textContent.trim();
    // alt JSON 里有 name（英文代号），fallback 用它
    var alt = el.getAttribute('alt') || '';
    try { var d = JSON.parse(alt); return d.name || ''; } catch (e) { return alt; }
  }

  function findChannel(channel) {
    var items = $$(CFG.channelSelector);
    var id = channel && (channel.id != null ? String(channel.id) : '');
    var name = channel && (channel.name || channel.displayName);
    var target = norm(name);
    // 1) a#id 精确（56/111/71）
    if (id) {
      for (var i = 0; i < items.length; i++) {
        if (items[i].id === id || items[i].getAttribute('id') === id) return items[i];
      }
    }
    // 2) 名称匹配（p.line1 文本 "宁夏卫视频道" / displayName "宁夏卫视"）
    if (target) {
      for (var j = 0; j < items.length; j++) {
        var nm = norm(itemName(items[j]));
        if (nm === target || nm.indexOf(target) >= 0 || target.indexOf(nm) >= 0) return items[j];
      }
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
            if (!known) { fresh = true; }   // CmcPlayer 重建 video
            if (fresh) break;
          }
          // 宁夏有 Hls.js 探测延迟，静音窗口上限放宽到 15s
          if (fresh || Date.now() - started > 15000) {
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

  function switchTo(channel, cb) {
    var el = findChannel(channel);
    var ok = false;
    state.lastError = '';
    __muteForSwitch();
    try {
      ok = clickChannel(el);
    } catch (e) {
      state.lastError = String(e);
    }
    if (!ok) state.lastError = state.lastError || ('channel not found: ' + ((channel && channel.name) || ''));
    apply();
    // Hls.js 探测 + CmcPlayer 重建较慢，延时重扫
    setTimeout(function () { rescan(); }, 800);
    setTimeout(function () { rescan(); }, 2000);
    setTimeout(function () { rescan(); }, 4000);
    if (typeof cb === 'function') cb({ ok: ok, error: state.lastError });
    return ok;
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
  window.addEventListener('resize', function () { apply(); }, false);
  boot();
})();
