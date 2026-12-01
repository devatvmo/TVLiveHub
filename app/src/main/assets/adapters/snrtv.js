/*
 * snrtv.js —— 陕西网络广播电视台（live.snrtv.com）适配器
 *
 * 实测技术栈（2026-12-01 抓取页面 + live_sxbc_pc.js 逆向）：
 *   - 全站 HTTP-only：live.snrtv.com / www.snrtv.com / res.cnwest.com / radio.snrtv.com
 *     HTTPS 全部 TLS 握手失败，宿主须对 snrtv.com/cnwest.com 放行 http scheme + cleartext。
 *   - jQuery + DPlayer.min.js + hls.min.js，播放器容器 #videoBox，实例 GLOBAL.LiveVideo
 *   - 频道条 ul.btnStream li[data-num]，data-num 即 tag：
 *     star/1/2/3/5/7/nl/11（8 频道，来自页面实测；4=戏曲频道会弹确认框跳出，已注释）
 *   - 换台 = 点 li → clickChannel → changeChannel(tag) → dplayer.switchVideo(data.m3u8)
 *     DPlayer 就地换流，video 元素不重建（但 hls.js 会换 source）
 *   - 流地址来自 mapTV = JSON.parse(Undress(...))，CryptoJS AES-CBC + ZeroPadding
 *     （EmperorNewClothes.js + dress.js），页面自己解密，勿抓 URL 写死配置
 *   - 免登录。
 *
 * 关键点：
 *   · 换台是 hls.js 就地换 source（不是 video 元素重建），静音检测靠 src 变化判定
 *   · 页面脚本同步加载，频道条 SSR 静态存在，无需长重试
 *   · clearBeforeLoad=false（HTTP SPA 不能 about:blank 后靠 adapter 恢复）
 * 契约见 docs/空壳播放器接入规范.md：window.SnLive.{ready,switchTo,rescan,setMode,mute,lastError}
 *
 * 铁律：不隐藏 <video> 祖先链任何层（黑屏头号原因）。
 */
(function () {
  'use strict';

  var NS = 'SnLive';
  if (window['__ADAPTER_' + NS + '__']) {
    try { window[NS].rescan(); } catch (e) {}
    return;
  }
  window['__ADAPTER_' + NS + '__'] = true;

  var CFG = {
    playerSelectors: ['#videoBox video', '.dplayer-video-wrap video', 'video'],
    // btnStream 是频道条；用 data-num 精确定位
    channelSelector: 'ul.btnStream li[data-num], .btnStream li[data-num]'
  };

  var state = { ready: false, lastError: '', mode: 'tv' };

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }
  function norm(s) { return (s || '').replace(/[\s·・\-—_]/g, '').trim().toLowerCase(); }
  // manifest displayName 带台名前缀（「陕西新闻资讯」），页面 li 只写频道名（「新闻资讯」）。
  // 精确 data-num 匹配优先；这里是名称兜底，去掉前缀后做双向包含匹配。
  function stripPrefix(s) {
    return (s || '').replace(/^(陕西广播电视台|陕西网络广播电视台|陕西)/, '');
  }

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
        // 陕西页面 playBox 只占 16:9 且 mainBox 右侧留 300px 节目单，TV 模式必须铺满视口。
        // 频道条只做视觉隐藏（display:none），DOM 保留，适配器仍可 el.click() 换台。
        st.textContent =
          'html,body.tvlive-tv-mode{margin:0!important;padding:0!important;width:100%!important;height:100%!important;' +
            'overflow:hidden!important;background:#000!important;}' +
          'body.tvlive-tv-mode .logo,body.tvlive-tv-mode .header-bg,body.tvlive-tv-mode .footer,' +
            'body.tvlive-tv-mode .programBox,body.tvlive-tv-mode .responsiveBox>.btnBox{display:none!important;}' +
          'body.tvlive-tv-mode section.bgDark,body.tvlive-tv-mode .responsiveBox,' +
            'body.tvlive-tv-mode .mainBox,body.tvlive-tv-mode .playBox{position:fixed!important;' +
            'inset:0!important;top:0!important;left:0!important;right:0!important;bottom:0!important;' +
            'width:100vw!important;height:100vh!important;max-width:none!important;max-height:none!important;' +
            'margin:0!important;padding:0!important;overflow:hidden!important;background:#000!important;' +
            'box-sizing:border-box!important;}' +
          'body.tvlive-tv-mode .playBox{padding-top:0!important;}' +
          'body.tvlive-tv-mode #videoBox{position:absolute!important;inset:0!important;top:0!important;left:0!important;' +
            'width:100%!important;height:100%!important;background:#000!important;}' +
          'body.tvlive-tv-mode #videoBox .dplayer{width:100%!important;height:100%!important;}' +
          'body.tvlive-tv-mode video{object-fit:contain!important;}' +
          'body.tvlive-tv-mode .dplayer-bezel-icon,body.tvlive-tv-mode .dplayer-mask-icon{display:none!important;}';
        (document.head || document.documentElement).appendChild(st);
      }
    } catch (e) { state.lastError = String(e); }
    return true;
  }

  function itemTag(el) { return el ? (el.getAttribute('data-num') || '') : ''; }
  function itemName(el) {
    if (!el) return '';
    var d = $('div', el);
    return ((d && d.textContent) || el.textContent || '').trim();
  }

  function findChannel(channel) {
    var id = channel && (channel.id != null ? String(channel.id) : '');
    var name = channel && (channel.name || channel.displayName);
    var target = norm(name);
    var items = $$(CFG.channelSelector);
    if (!items.length) return null;
    // 1) data-num 精确匹配（manifest id 与页面 tag 一致：star/1/2/3/5/7/nl/11）
    if (id) {
      for (var i = 0; i < items.length; i++) {
        if (itemTag(items[i]) === id) return items[i];
      }
    }
    // 2) 名称匹配兜底：先精确，再去台名前缀后双向包含
    if (target) {
      for (var j = 0; j < items.length; j++) {
        if (norm(itemName(items[j])) === target) return items[j];
      }
      var shortTarget = norm(stripPrefix(name));
      for (var k = 0; k < items.length; k++) {
        var tagName = norm(itemName(items[k]));
        if (shortTarget && (tagName.indexOf(shortTarget) >= 0 || shortTarget.indexOf(tagName) >= 0)) {
          return items[k];
        }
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
                // DPlayer 就地换流：src 变化即判定新流（hls.js 可能保留 blob: src，配合 currentTime 回退）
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
    // DPlayer switchVideo 是异步的，延时重扫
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
  window.addEventListener('resize', function () { apply(); }, false);
  boot();
})();
