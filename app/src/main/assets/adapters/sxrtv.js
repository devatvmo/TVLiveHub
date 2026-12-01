/*
 * sxrtv.js —— 山西广播电视台 / 山西网络广播电视台（sxrtv.com）适配器
 *
 * 实测技术栈（2026-12-01 抓取 sxrtv.html + liveList2022.js + tidePlayer.js + info.js 确认）：
 *   - 腾讯 tidePlayer.js（内置 HLS，59KB），生成 <video id="hv_xxx" class="wh100">，容器 #showplayerbox
 *   - 换台 = 点 #channelstab .channel-item → liveList.selectChannel(li)
 *     → tplayer.destroy() → $('#showplayerbox').empty() → new tidePlayer({divid:'showplayerbox', ...})
 *     → 页面自己算 md5 签名取流（type=1 普通频道用 cid；type=2 走 dyhhplus 加密接口）
 *   - 流带动态签名 / 自定义协议 m3u8s://，必须让页面自己处理，抓 URL 存配置无效。
 *   - 免登录。
 *
 * 频道：页面 16 个 <li>，其中 6 个 type=1 有效（山西卫视/黄河/经济科技/影视/社会法治/文体生活），
 *       其余在 HTML 注释里。manifest 只列有效的 6 个。
 * 契约见 docs/空壳播放器接入规范.md：window.SXLive.{ready,switchTo,rescan,setMode,mute,lastError}
 *
 * 铁律：只碰播放器祖先之外的节点；绝不隐藏 <video> 祖先链任何层（黑屏头号原因）。
 * 注意：换台会 destroy+重建 video，故每次 switchTo 后延时重扫，并用 MutationObserver 监听容器。
 */
(function () {
  'use strict';

  var NS = 'SXLive';
  if (window['__ADAPTER_' + NS + '__']) {
    try { window[NS].rescan(); } catch (e) {}
    return;
  }
  window['__ADAPTER_' + NS + '__'] = true;

  var CFG = {
    playerSelectors: [
      '#showplayerbox video',
      '#player video',
      'video[id^="hv_"]',
      'video'
    ],
    channelSelector: '#channelstab .channel-item'
  };

  var state = { ready: false, lastError: '', mode: 'tv' };
  var observer = null;

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }
  function norm(s) { return (s || '').replace(/\s+/g, '').replace(/[·・\-—_]/g, '').trim(); }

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
      if (!$('#__tvlive_style_sx__')) {
        var st = document.createElement('style');
        st.id = '__tvlive_style_sx__';
        st.textContent =
          'html,body.tvlive-tv-mode{margin:0!important;padding:0!important;width:100%!important;' +
            'height:100%!important;overflow:hidden!important;background:#000!important;}' +
          // tidePlayer 在 video 上层叠了 _tdp_poster 海报/_tdp_buffer 缓冲/_tdp_txttips 等，
          // 海报层 toggle(!j) 常驻时会盖住画面 → 有声音没图像。全部视觉隐藏，保留 DOM。
          'body.tvlive-tv-mode ._tdp_poster,body.tvlive-tv-mode ._tdp_buffer,' +
            'body.tvlive-tv-mode ._tdp_txttips,body.tvlive-tv-mode ._tdp_awave,' +
            'body.tvlive-tv-mode ._tdp_abp,body.tvlive-tv-mode ._tdp_control,' +
            'body.tvlive-tv-mode ._tdp_ctrllayer,body.tvlive-tv-mode ._tdp_logo,' +
            'body.tvlive-tv-mode .txp_video_mask,body.tvlive-tv-mode .tdp-shade,' +
            'body.tvlive-tv-mode .vjs-big-play-button{display:none!important;}' +
          // 播放器祖先链铺满视口；#player 原 CSS 写死 792×630
          'body.tvlive-tv-mode .player-contanier,body.tvlive-tv-mode .player-inner,' +
            'body.tvlive-tv-mode #player,body.tvlive-tv-mode #showplayerbox{' +
            'position:fixed!important;inset:0!important;top:0!important;left:0!important;' +
            'right:0!important;bottom:0!important;width:100vw!important;height:100vh!important;' +
            'max-width:none!important;max-height:none!important;margin:0!important;padding:0!important;' +
            'overflow:hidden!important;background:#000!important;box-sizing:border-box!important;' +
            'float:none!important;z-index:10!important;}' +
          'body.tvlive-tv-mode #showplayerbox ._tdp_box,' +
            'body.tvlive-tv-mode #showplayerbox ._tdp_vbox{' +
            'position:absolute!important;inset:0!important;width:100%!important;height:100%!important;' +
            'padding:0!important;}' +
          'body.tvlive-tv-mode #showplayerbox video{' +
            'position:absolute!important;inset:0!important;width:100%!important;height:100%!important;' +
            'object-fit:contain!important;background:#000!important;}';
        (document.head || document.documentElement).appendChild(st);
      }
      // 静音钩子：换台瞬间由宿主调 mute(true)，首帧后 mute(false)
      if (!v.__sxMutedHook) {
        v.addEventListener('play', function () {
          try { if (window[NS] && window[NS].__desiredMute != null) v.muted = window[NS].__desiredMute; }
          catch (e) {}
        }, false);
        v.__sxMutedHook = true;
      }
    } catch (e) { state.lastError = String(e); }
    return true;
  }

  function findChannel(name) {
    var target = norm(name);
    var items = $$(CFG.channelSelector);
    for (var i = 0; i < items.length; i++) {
      var p = items[i].querySelector('p') || items[i];
      var label = norm(p.textContent || p.innerText || items[i].getAttribute('title'));
      if (label === target) return items[i];
      // 兼容 displayName 带后缀（如「经济与科技」vs「山西经济与科技」）
      if (label.indexOf(target) >= 0 || target.indexOf(label) >= 0) return items[i];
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

  function watchContainer() {
    if (observer) return;
    try {
      var box = $('#showplayerbox') || $('#player');
      if (!box || typeof MutationObserver !== 'function') return;
      observer = new MutationObserver(function () {
        setTimeout(function () { rescan(); window[NS]._sync(); }, 120);
      });
      observer.observe(box, { childList: true, subtree: false });
    } catch (e) {}
  }

  // 统一契约：switchTo({id, name, displayName}, cb)
  function switchTo(channel, cb) {
    var target = channel && (channel.name || channel.id);
    var ok = false;
    state.lastError = '';
    try {
      ok = clickChannel(findChannel(target));
    } catch (e) {
      state.lastError = String(e);
    }
    if (!ok) state.lastError = state.lastError || ('channel not found: ' + target);
    // selectChannel 会 destroy+重建 video，延时重扫等待新 video 出现
    setTimeout(function () { rescan(); window[NS]._sync(); }, 400);
    setTimeout(function () { rescan(); window[NS]._sync(); }, 1200);
    if (typeof cb === 'function') cb({ ok: ok, error: state.lastError });
    return ok;
  }

  function rescan() {
    state.lastError = '';
    var ok = apply();
    state.ready = ok || !!findPlayer();
    if (state.ready) watchContainer();
    return state.ready;
  }

  function setMode(m) { state.mode = m || 'tv'; rescan(); }

  function mute(v) {
    if (window[NS]) window[NS].__desiredMute = !!v;
    var videos = $$('video');
    for (var i = 0; i < videos.length; i++) videos[i].muted = !!v;
  }

  window[NS] = {
    ready: false,
    lastError: '',
    __desiredMute: null,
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
    setTimeout(function () { rescan(); window[NS]._sync(); }, 250);
  }, false);
  window.addEventListener('resize', function () { apply(); }, false);
  boot();
})();
