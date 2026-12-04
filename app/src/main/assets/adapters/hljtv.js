/*
 * hljtv.js —— 黑龙江广播电视台 / 东北网直播专用全屏适配器
 * 官网各频道使用独立直播页，VPlayer + HLS 在 #mse 内动态创建 video。
 * 只调整播放器容器和 video 尺寸，不替换官网播放器、不改直播地址。
 */
(function () {
  'use strict';
  var NS = 'HljLive';
  if (window['__ADAPTER_' + NS + '__']) {
    try { window[NS].rescan(); } catch (e) {}
    return;
  }
  window['__ADAPTER_' + NS + '__'] = true;
  var state = { ready: false, lastError: '' };
  var lastNotify = 0;
  function $(selector) { try { return document.querySelector(selector); } catch (e) { return null; } }
  function $$(selector) { try { return Array.prototype.slice.call(document.querySelectorAll(selector)); } catch (e) { return []; } }
  function findVideo() {
    var selectors = ['#mse video', '#mse .vplayer video', '.vplayer video', 'video'];
    for (var i = 0; i < selectors.length; i++) {
      var video = $(selectors[i]);
      if (video && String(video.tagName).toUpperCase() === 'VIDEO') return video;
    }
    return null;
  }
  function installStyle() {
    if ($('#__hljtv_fullscreen_style__')) return;
    var style = document.createElement('style');
    style.id = '__hljtv_fullscreen_style__';
    style.textContent =
      'html,body{width:100%!important;height:100%!important;margin:0!important;padding:0!important;overflow:hidden!important;background:#000!important;}' +
      '#mse{position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;min-width:100vw!important;min-height:100vh!important;max-width:none!important;max-height:none!important;margin:0!important;padding:0!important;overflow:hidden!important;background:#000!important;z-index:2147483000!important;}' +
      '#mse video,#mse canvas,#mse .vplayer{position:absolute!important;inset:0!important;width:100%!important;height:100%!important;min-width:100%!important;min-height:100%!important;max-width:none!important;max-height:none!important;margin:0!important;padding:0!important;background:#000!important;}' +
      '#mse video{object-fit:fill!important;object-position:center center!important;}video{max-width:none!important;max-height:none!important;}';
    (document.head || document.documentElement).appendChild(style);
  }
  function notifyPlaying(video) {
    if (!video || video.videoWidth <= 0 || video.videoHeight <= 0 || video.currentTime <= 0) return;
    var now = Date.now();
    if (now - lastNotify < 800) return;
    lastNotify = now;
    try { if (window.main && typeof window.main.notifyPlaying === 'function') window.main.notifyPlaying(); } catch (e) {}
  }
  function bindVideo(video) {
    if (!video || video.__hljtvBound) return;
    video.__hljtvBound = true;
    video.autoplay = true;
    video.playsInline = true;
    video.addEventListener('playing', function () { notifyPlaying(video); }, false);
    video.addEventListener('timeupdate', function () { notifyPlaying(video); }, false);
    video.addEventListener('loadeddata', function () { notifyPlaying(video); }, false);
    video.addEventListener('canplay', function () {
      try {
        var result = video.play();
        if (result && typeof result.catch === 'function') result.catch(function (e) { state.lastError = String(e); });
      } catch (e) { state.lastError = String(e); }
    }, false);
    if (video.readyState >= 2) {
      try {
        var result = video.play();
        if (result && typeof result.catch === 'function') result.catch(function (e) { state.lastError = String(e); });
      } catch (e) { state.lastError = String(e); }
    }
  }
  function rescan() {
    installStyle();
    var container = $('#mse');
    if (container) {
      container.style.setProperty('position', 'fixed', 'important');
      container.style.setProperty('inset', '0', 'important');
      container.style.setProperty('width', '100vw', 'important');
      container.style.setProperty('height', '100vh', 'important');
      container.style.setProperty('z-index', '2147483000', 'important');
    }
    var video = findVideo();
    if (video) {
      video.style.setProperty('position', 'absolute', 'important');
      video.style.setProperty('inset', '0', 'important');
      video.style.setProperty('width', '100%', 'important');
      video.style.setProperty('height', '100%', 'important');
      video.style.setProperty('max-width', 'none', 'important');
      video.style.setProperty('max-height', 'none', 'important');
      video.style.setProperty('object-fit', 'fill', 'important');
      bindVideo(video);
      state.ready = true;
      notifyPlaying(video);
    } else {
      state.ready = false;
    }
    return state.ready;
  }
  function mute(value) {
    var videos = $$('video');
    for (var i = 0; i < videos.length; i++) videos[i].muted = !!value;
  }
  window[NS] = {
    ready: false, lastError: '', rescan: rescan,
    setMode: function () { rescan(); }, mute: mute,
    _sync: function () { this.ready = state.ready; this.lastError = state.lastError; }
  };
  function boot() { rescan(); window[NS]._sync(); }
  document.addEventListener('DOMContentLoaded', boot, false);
  window.addEventListener('load', boot, false);
  window.addEventListener('pageshow', boot, false);
  window.addEventListener('resize', boot, false);
  if (window.MutationObserver && document.documentElement) {
    try { new MutationObserver(function () { rescan(); }).observe(document.documentElement, { childList: true, subtree: true }); } catch (e) {}
  }
  window.setInterval(boot, 1000);
  boot();
})();
