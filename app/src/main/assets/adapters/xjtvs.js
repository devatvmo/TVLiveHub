/*
 * xjtvs.js —— 新疆广播电视台 / 丝路视听（xjtvs.com.cn）适配器
 *
 * 实测技术栈（2026-12-01 抓取 Nuxt chunk 逆向）：
 *   - Nuxt 3 SSR/SPA，页面 /column/tv/<id>
 *   - LiveVideo 组件（Dwf-PG_X.js）内部 DPlayer，容器 #dplayer
 *   - watch(modelValue) → e.destroy() → new DPlayer(...) 重建 video
 *   - 频道列表由 API /api/TVLive/TVChannelSimpleList?type=1 返回（带时间戳+POW hash 签名+
 *     字符串混淆），渲染成 .tv-right .chnnel-item（源码拼写 chnnel），含 .channel-name(SimpleName)
 *   - 换台点 .chnnel-item → H(t) → v.value=PlayStreamUrl → DPlayer destroy+重建
 *   - 免登录；频道条 AJAX 动态渲染，冷启动需重试
 *
 * 关键点：
 *   · video 换台后被 destroy+重建，脚本不能缓存 video 引用，rescan 每次重找
 *   · channels 的 id/name 是占位（真实列表由页面 API 决定），按 name 优先、id 兜底按 item 序号
 *   · clearBeforeLoad=false（SPA 不能 about:blank 重载）
 * 契约见 docs/空壳播放器接入规范.md：window.XjLive.{ready,switchTo,rescan,setMode,mute,lastError}
 *
 * 铁律：不隐藏 <video> 祖先链任何层（黑屏头号原因）。
 */
(function () {
  'use strict';

  var NS = 'XjLive';
  if (window['__ADAPTER_' + NS + '__']) {
    try { window[NS].rescan(); } catch (e) {}
    return;
  }
  window['__ADAPTER_' + NS + '__'] = true;

  var CFG = {
    playerSelectors: ['#dplayer video', '.dplayer-video-wrap video', 'video'],
    channelSelector: '.chnnel-item, .channel-item.tv-channel, .tv-channel .chnnel-item'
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
          // 新疆各频道共用 DPlayer。将播放器本体固定到 WebView 视口，避免仍受网页两栏布局限制。
          'html,body{margin:0!important;padding:0!important;width:100%!important;height:100%!important;' +
            'overflow:hidden!important;background:#000!important;}' +
          'body.tvlive-tv-mode #dplayer{' +
            'position:fixed!important;inset:0!important;top:0!important;left:0!important;' +
            'right:0!important;bottom:0!important;width:100vw!important;height:100vh!important;' +
            'min-width:0!important;min-height:0!important;max-width:none!important;max-height:none!important;' +
            'margin:0!important;padding:0!important;box-sizing:border-box!important;' +
            'overflow:hidden!important;background:#000!important;z-index:2147483647!important;}' +
          'body.tvlive-tv-mode #dplayer .dplayer-video-wrap{' +
            'position:absolute!important;inset:0!important;top:0!important;left:0!important;' +
            'right:0!important;bottom:0!important;width:100%!important;height:100%!important;' +
            'margin:0!important;padding:0!important;background:#000!important;}' +
          'body.tvlive-tv-mode #dplayer video,body.tvlive-tv-mode #dplayer .dplayer-video{' +
            'position:absolute!important;inset:0!important;top:0!important;left:0!important;' +
            'width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;' +
            'object-fit:contain!important;background:#000!important;}' +
          'body.tvlive-tv-mode .dplayer-bezel-icon{display:none!important;}';
        (document.head || document.documentElement).appendChild(st);
      }
      // DPlayer 在切台时会销毁并重建 video；每次重扫都重新钉住播放器尺寸。
      var player = $('#dplayer');
      if (player) {
        player.style.setProperty('position', 'fixed', 'important');
        player.style.setProperty('inset', '0', 'important');
        player.style.setProperty('width', '100vw', 'important');
        player.style.setProperty('height', '100vh', 'important');
        player.style.setProperty('max-width', 'none', 'important');
        player.style.setProperty('max-height', 'none', 'important');
        player.style.setProperty('z-index', '2147483647', 'important');
      }
    } catch (e) { state.lastError = String(e); }
    return true;
  }

  function itemName(el) {
    if (!el) return '';
    var n = $('.channel-name', el) || $('.name', el);
    return ((n && n.textContent) || el.textContent || '').trim();
  }

  function findChannel(channel, items) {
    var name = channel && (channel.name || channel.displayName);
    var target = norm(name);
    if (!target) return null;
    // 1) 名称精确
    for (var i = 0; i < items.length; i++) {
      if (norm(itemName(items[i])) === target) return items[i];
    }
    // 2) 名称包含
    for (var j = 0; j < items.length; j++) {
      if (norm(itemName(items[j])).indexOf(target) >= 0) return items[j];
    }
    // 3) id 兜底：manifest 的 id 是字符串频道序号，按第 N 项
    var id = channel && (channel.id != null ? String(channel.id) : '');
    if (id && /^\d+$/.test(id)) {
      var base = 434; // homeUrl 的 column id
      var idx = parseInt(id, 10) - base;
      if (idx >= 0 && idx < items.length) return items[idx];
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
            if (!known) { fresh = true; }   // DPlayer destroy+重建 = 全新 video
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

  function switchTo(channel, cb) {
    var name = channel && (channel.name || channel.displayName);
    state.lastError = '';
    __muteForSwitch();
    var attempt = 0;
    function tryClick() {
      var items = $$(CFG.channelSelector);
      if (items.length) {
        var el = findChannel(channel, items);
        var ok = false;
        if (el) {
          try { ok = clickChannel(el); } catch (e) { state.lastError = String(e); }
        }
        if (!ok) state.lastError = state.lastError || ('channel not found: ' + name);
        apply();
        setTimeout(function () { rescan(); }, 600);
        setTimeout(function () { rescan(); }, 1500);
        if (typeof cb === 'function') cb({ ok: ok, error: state.lastError });
        return;
      }
      if (++attempt < 15) {
        setTimeout(tryClick, 400);   // AJAX 频道条
      } else {
        state.lastError = 'channel list not ready: ' + name;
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
  window.addEventListener('popstate', function () {
    setTimeout(function () { rescan(); window[NS]._sync(); }, 300);
  }, false);
  window.addEventListener('resize', function () { apply(); }, false);
  boot();
})();
