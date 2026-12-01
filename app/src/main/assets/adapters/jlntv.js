/*
 * jlntv.js —— 吉林广播电视台 / 吉祥新闻网（jlntv.cn）适配器
 *
 * 实测技术栈（2026-12-01 抓取页面 + Nuxt chunk 确认）：
 *   - Nuxt 3 SSR/SPA，页面 /tv?id=<id>（id 参数实测无效，默认永远选中吉林卫视）
 *   - 播放器 VideoPlayerV3 组件（BRWOrh9w.js）内部 video.js 7 + HLS
 *     <video id="v_xxx" class="video-js vjs-big-play-centered"> 在 #live-player 内
 *   - 频道条 .list-outer .item-wp（PC）/ .list-wp .item-wp（手机），标题在 .title
 *   - 换台 = 点 .item-wp → Vue 就地 A(a) 设 n.value=a → VideoPlayerV3 watch src
 *     → player.dispose() + innerHTML 重建 video，SPA 软路由不整页刷新
 *   - 15 个频道：SSR __NUXT_DATA__ 内 tv:tvList（6 吉林台 + 9 地市）
 *   - 省级前 6 路流带腾讯云 txSecret/txTime 签名（会过期，勿抓 URL 写死配置）
 *   - 免登录。
 *
 * 关键点：
 *   · video 换台后被 dispose+重建，脚本不能缓存 video 引用，rescan 每次重找
 *   · SPA 软路由不触发 onPageFinished，靠 popstate/history 钩子 + 定时兜底
 *   · 宿主 shouldOverrideUrlLoading 需放行 jlntv.cn，否则软路由被拦
 * 契约见 docs/空壳播放器接入规范.md：window.JLLive.{ready,switchTo,rescan,setMode,mute,lastError}
 *
 * 铁律：不隐藏 <video> 祖先链任何层（黑屏头号原因）。
 */
(function () {
  'use strict';

  var NS = 'JLLive';
  if (window['__ADAPTER_' + NS + '__']) {
    try { window[NS].rescan(); } catch (e) {}
    return;
  }
  window['__ADAPTER_' + NS + '__'] = true;

  var CFG = {
    playerSelectors: [
      '#live-player video.video-js',
      '#live-player video',
      '.player-content-wp video',
      'video'
    ],
    // PC 是 .list-outer > .item-wp；手机是 .list-wp > .item-wp。两者取并集。
    channelSelector: '.list-outer .item-wp, .list-wp .item-wp'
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
          'html,body.tvlive-tv-mode{margin:0!important;padding:0!important;width:100%!important;' +
            'height:100%!important;overflow:hidden!important;background:#000!important;}' +
          // 只隐藏播放器兄弟节点（频道列表/面包屑/页脚），列表 DOM 保留供 el.click 换台
          'body.tvlive-tv-mode .list-wp,body.tvlive-tv-mode .t-breadcrumb,' +
            'body.tvlive-tv-mode .xb-video-poster{display:none!important;}' +
          // 播放器祖先链固定铺满视口，绝不 display:none
          'body.tvlive-tv-mode .tv-wp,body.tvlive-tv-mode .player-wp,' +
            'body.tvlive-tv-mode .player-content-wp,body.tvlive-tv-mode #live-player{' +
            'position:fixed!important;inset:0!important;top:0!important;left:0!important;' +
            'right:0!important;bottom:0!important;width:100vw!important;height:100vh!important;' +
            'max-width:none!important;max-height:none!important;margin:0!important;padding:0!important;' +
            'overflow:hidden!important;background:#000!important;box-sizing:border-box!important;' +
            'float:none!important;z-index:10!important;}' +
          // 覆盖 video.js 内联的 33.125rem × 58.75rem 固定尺寸
          'body.tvlive-tv-mode #live-player>div{' +
            'position:absolute!important;inset:0!important;width:100%!important;height:100%!important;' +
            'max-width:none!important;max-height:none!important;}' +
          'body.tvlive-tv-mode #live-player video,body.tvlive-tv-mode #live-player .video-js,' +
            'body.tvlive-tv-mode #live-player .vjs-tech{position:absolute!important;inset:0!important;' +
            'top:0!important;left:0!important;width:100%!important;height:100%!important;' +
            'padding-top:0!important;max-width:none!important;max-height:none!important;' +
            'background:#000!important;}' +
          'body.tvlive-tv-mode #live-player video{object-fit:contain!important;}' +
          'body.tvlive-tv-mode .vjs-big-play-button{display:none!important;}';
        (document.head || document.documentElement).appendChild(st);
      }
    } catch (e) { state.lastError = String(e); }
    return true;
  }

  function itemName(el) {
    if (!el) return '';
    var t = $( '.title', el) || el;
    return (t.textContent || '').trim();
  }

  function findChannel(name) {
    var target = norm(name);
    if (!target) return null;
    var items = $$(CFG.channelSelector);
    for (var i = 0; i < items.length; i++) {
      var el = items[i];
      if (norm(itemName(el)) === target) return el;
      // id 兜底：manifest 用 indexId（如 1531），页面只渲染中文名，
      // 这里用 SSR 数据里的顺序映射无法可靠拿到，故 id 仅作为"第 N 项"兜底由调用方处理。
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
            if (!known) { fresh = true; }   // 全新 video 元素（吉林换台就是重建）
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
    var name = channel && (channel.name || channel.displayName);
    var target = norm(name);
    var ok = false;
    state.lastError = '';
    __muteForSwitch();
    try {
      ok = clickChannel(findChannel(name));
    } catch (e) {
      state.lastError = String(e);
    }
    if (!ok) state.lastError = state.lastError || ('channel not found: ' + name);
    apply();
    // Vue 重建 video 是异步的，延时重扫
    setTimeout(function () { rescan(); }, 600);
    setTimeout(function () { rescan(); }, 1500);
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
  window.addEventListener('popstate', function () {
    setTimeout(function () { rescan(); window[NS]._sync(); }, 300);
  }, false);
  window.addEventListener('resize', function () { apply(); }, false);
  boot();
})();
