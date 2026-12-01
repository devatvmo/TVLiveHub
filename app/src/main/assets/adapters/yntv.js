/*
 * yntv.js —— 云南广播电视台 / 云南网络广播电视台（yntv.cn）适配器
 *
 * 实测技术栈（2026-12-01 抓取 player.js + 页面确认）：
 *   - Video.js 7.10.2（video.min.js），播放器 <video id="live-video" class="video-js">
 *   - 换台 = 点 .pindao-lmlist-item → player.js 的 jmd3(pdname)
 *     → AJAX https://yntv-api.yntv.cn/index/jmd/getRq 拿 wsSecret 签名
 *     → player.src('https://tvlive.yntv.cn/live/<name>/...m3u8?wsSecret=..&wsTime=..')
 *   - 流带动态签名，必须让页面自己算，不能抓 URL 存配置。
 *   - 免登录。
 *
 * 频道注意：页面只有 4 个 <li> 有效，云南娱乐/云南少儿/生活资讯被 HTML 注释掉了。
 * 契约见 docs/空壳播放器接入规范.md：window.YNLive.{ready,switchTo,rescan,setMode,mute,lastError}
 *
 * 铁律：TV 模式只给播放器祖先链改定位（fixed/absolute），绝不 display:none 任何一层（黑屏头号原因）；
 *       频道条等兄弟节点才做视觉隐藏，DOM 保留供适配器点击。
 */
(function () {
  'use strict';

  var NS = 'YNLive';
  if (window['__ADAPTER_' + NS + '__']) {
    try { window[NS].rescan(); } catch (e) {}
    return;
  }
  window['__ADAPTER_' + NS + '__'] = true;

  var CFG = {
    playerSelectors: [
      '#live-video',
      '.video-js video',
      '.vjs-tech',
      'video'
    ],
    channelSelector: '.pindao-lmlist-item'
  };

  var state = { ready: false, lastError: '', mode: 'tv' };

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }
  // 页面频道名可能带空白/换行，比较时归一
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
    // TV 全屏：把播放器祖先链钉满视口（不 display:none，避免黑屏），
    // 只隐藏频道条/右侧资讯/页头页脚等播放器兄弟节点；频道条 DOM 保留供 el.click() 换台。
    try {
      document.body.classList.add('tvlive-tv-mode');
      if (!$('#__tvlive_style__')) {
        var st = document.createElement('style');
        st.id = '__tvlive_style__';
        st.textContent =
          'html,body.tvlive-tv-mode{margin:0!important;padding:0!important;width:100%!important;' +
            'height:100%!important;overflow:hidden!important;background:#000!important;zoom:1!important;}' +
          'body.tvlive-tv-mode .header,body.tvlive-tv-mode .footer,' +
            'body.tvlive-tv-mode .pindao-main-topbox,body.tvlive-tv-mode .pindao-main-bottom-ri,' +
            'body.tvlive-tv-mode .pindao-lanm,body.tvlive-tv-mode .common-box.category,' +
            'body.tvlive-tv-mode #ynws{display:none!important;}' +
          'body.tvlive-tv-mode .pindao-main-box,body.tvlive-tv-mode .pindao-main-bottom,' +
            'body.tvlive-tv-mode .pindao-main-bottom-le{position:fixed!important;' +
            'inset:0!important;top:0!important;left:0!important;right:0!important;bottom:0!important;' +
            'width:100vw!important;height:100vh!important;max-width:none!important;max-height:none!important;' +
            'margin:0!important;padding:0!important;overflow:hidden!important;background:#000!important;' +
            'box-sizing:border-box!important;float:none!important;z-index:10!important;}' +
          'body.tvlive-tv-mode #live-video,body.tvlive-tv-mode .video-js,' +
            'body.tvlive-tv-mode .vjs-tech{position:absolute!important;inset:0!important;' +
            'top:0!important;left:0!important;width:100%!important;height:100%!important;' +
            'padding-top:0!important;max-width:none!important;max-height:none!important;background:#000!important;}' +
          'body.tvlive-tv-mode video{object-fit:contain!important;}' +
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
      if (norm(items[i].textContent) === target) return items[i];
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
    // jmd3 是 AJAX 异步换流，延时重扫让 ready 反映真实 video 状态
    setTimeout(function () { rescan(); }, 500);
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
    setTimeout(function () { rescan(); window[NS]._sync(); }, 250);
  }, false);
  window.addEventListener('resize', function () { apply(); }, false);
  boot();
})();
