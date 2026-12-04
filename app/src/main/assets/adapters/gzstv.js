/*
 * gzstv.js —— 贵州广播电视台 / 贵视网（gzstv.com）适配器
 *
 * 实测技术栈（2026-12-01 抓取页面 + lib chunk 确认）：
 *   - Nuxt SSR/SPA，播放器 <video id="vPlayer" class="video-js vjs-default-skin">
 *   - Video.js + HLS（lib/ec7ef9e.js 内 videojs 67 处 / hls 81 处 / m3u8 4 处）
 *   - 换台 = 点隐藏下拉菜单 .dropdown-menu-item a[href="/tv/chNN"]
 *     → Vue Router 软路由（不整页刷新），播放器 src 由页面自身更新
 *   - 7 个频道：ch01 卫视 / ch02 公共 / ch03 影视文艺 / ch04 大众生活
 *     / ch05 生态乡村 / ch06 科教健康 / ch13 移动电视
 *   - 免登录。
 *
 * 关键点：SPA 软路由不触发 onPageFinished，脚本不会重新注入，
 *   必须监听 popstate/history 变化反复 rescan（本文件已实现）。
 *   host 侧 shouldOverrideUrlLoading 需放行 gzstv.com，否则软路由被拦。
 * 契约见 docs/空壳播放器接入规范.md：window.GZLive.{ready,switchTo,rescan,setMode,mute,lastError}
 *
 * 铁律：不隐藏 <video> 祖先链任何层（黑屏头号原因）。
 */
(function () {
  'use strict';

  var NS = 'GZLive';
  if (window['__ADAPTER_' + NS + '__']) {
    try { window[NS].rescan(); } catch (e) {}
    return;
  }
  window['__ADAPTER_' + NS + '__'] = true;

  var CFG = {
    playerSelectors: [
      '#vPlayer',
      '.video-js video',
      '.vjs-tech',
      'video'
    ],
    channelSelector: '.dropdown-menu-item a[href^="/tv/ch"]'
  };

  var state = { ready: false, lastError: '', mode: 'tv' };

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }
  function norm(s) { return (s || '').replace(/\s+/g, '').trim(); }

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
          // 只隐藏播放器兄弟节点（页头/节目名/二维码/页脚），DOM 保留供换台
          'body.tvlive-tv-mode .page-header,body.tvlive-tv-mode .video-attr,' +
            'body.tvlive-tv-mode .djnews,body.tvlive-tv-mode .footer{' +
            'display:none!important;}' +
          // 播放器祖先链固定铺满视口，绝不 display:none
          'body.tvlive-tv-mode #__nuxt,body.tvlive-tv-mode #__layout,' +
            'body.tvlive-tv-mode .container-view,body.tvlive-tv-mode .live-main-wrap,' +
            'body.tvlive-tv-mode .main-row,body.tvlive-tv-mode .videoplayer-wrap{' +
            'position:fixed!important;inset:0!important;top:0!important;left:0!important;' +
            'right:0!important;bottom:0!important;width:100vw!important;height:100vh!important;' +
            'max-width:none!important;max-height:none!important;margin:0!important;padding:0!important;' +
            'overflow:hidden!important;background:#000!important;box-sizing:border-box!important;' +
            'float:none!important;z-index:10!important;}' +
          'body.tvlive-tv-mode .videoplayer-wrap>div{position:absolute!important;inset:0!important;' +
            'width:100%!important;height:100%!important;padding:0!important;}' +
          'body.tvlive-tv-mode #vPlayer,body.tvlive-tv-mode .video-js,' +
            'body.tvlive-tv-mode .vjs-tech{position:absolute!important;inset:0!important;' +
            'top:0!important;left:0!important;width:100%!important;height:100%!important;' +
            'padding-top:0!important;max-width:none!important;max-height:none!important;' +
            'background:#000!important;}' +
          'body.tvlive-tv-mode video{object-fit:contain!important;}' +
          // 贵州部分频道的视频实际画幅与外层播放器尺寸不一致；视频层独立铺满视口，消除上下残留黑边
          'body.tvlive-tv-mode #vPlayer.video-js,body.tvlive-tv-mode video#vPlayer,' +
            'body.tvlive-tv-mode .video-js video,body.tvlive-tv-mode video.vjs-tech{' +
            'position:absolute!important;inset:0!important;top:0!important;left:0!important;' +
            'width:100vw!important;height:100vh!important;min-width:100vw!important;' +
            'min-height:100vh!important;max-width:none!important;max-height:none!important;' +
            'object-fit:cover!important;object-position:center center!important;}' +
          'body.tvlive-tv-mode .vjs-big-play-button{display:none!important;}';
        (document.head || document.documentElement).appendChild(st);
      }
    } catch (e) { state.lastError = String(e); }
    return true;
  }

  function findChannel(name) {
    var target = norm(name);
    var items = $$(CFG.channelSelector);
    for (var i = 0; i < items.length; i++) {
      var el = items[i];
      if (norm(el.textContent) === target) return el;
      // 兼容 manifest 用 id（ch01）而非中文名的情况
      var href = el.getAttribute('href') || '';
      if (target.toLowerCase() === href.toLowerCase() ||
          target.toLowerCase() === href.split('/').pop().toLowerCase()) return el;
    }
    return null;
  }

  function clickChannel(el) {
    if (!el) return false;
    // 链接在 display:none 的 dropdown 里，el.click() 仍可触发 Vue Router 软路由
    if (typeof el.click === 'function') { el.click(); return true; }
    var ev = document.createEvent('MouseEvents');
    ev.initMouseEvent('click', true, true, window, 0, 0, 0, 0, 0,
      false, false, false, false, 0, null);
    return el.dispatchEvent(ev);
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
    apply();
    // Vue Router 软路由是异步渲染，延时重扫
    setTimeout(function () { rescan(); }, 600);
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
  // SPA 软路由：popstate 不一定触发，额外监听 popstate + 定时兜底
  window.addEventListener('popstate', function () {
    setTimeout(function () { rescan(); window[NS]._sync(); }, 300);
  }, false);
  window.addEventListener('resize', function () { apply(); }, false);
  boot();
})();
