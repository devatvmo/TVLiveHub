/*
 * sdtv.js —— 山东广播电视台 / 齐鲁网官方直播专用适配器
 * 适配 v.iqilu.com/live/ 下的山东卫视及 8 个地方频道。
 * 兼容 #player-id 本身为 video 或作为 TCPlayer 容器两种结构。
 * 不提取、代理或改写媒体地址；保留官网播放器、HLS 请求与频道页面。
 */
(function () {
  'use strict';
  var NS = 'SdLive';
  if (window['__ADAPTER_' + NS + '__']) {
    try { window[NS].rescan(); } catch (e) {}
    return;
  }
  window['__ADAPTER_' + NS + '__'] = true;
  var state = { ready: false, lastError: '', video: null };
  var lastNotify = 0;
  function $(selector) { try { return document.querySelector(selector); } catch (e) { return null; } }
  function $$(selector) { try { return Array.prototype.slice.call(document.querySelectorAll(selector)); } catch (e) { return []; } }
  function callBridge(name) {
    try { var fn = window.main && window.main[name]; if (typeof fn === 'function') fn.call(window.main); } catch (e) {}
  }
  function findVideo() {
    var root = $('#player-id');
    if (root && String(root.tagName).toUpperCase() === 'VIDEO') return root;
    if (root && root.querySelector) {
      var nested = root.querySelector('video');
      if (nested) return nested;
    }
    var selectors = ['#player-id video', '.tcplayer video', '.vjs-tech', '.video-js video', 'video'];
    for (var i = 0; i < selectors.length; i++) {
      var video = $(selectors[i]);
      if (video && String(video.tagName).toUpperCase() === 'VIDEO') return video;
    }
    return null;
  }
  function installStyle() {
    if ($('#__sdtv_tv_fullscreen_style__')) return;
    var style = document.createElement('style');
    style.id = '__sdtv_tv_fullscreen_style__';
    style.textContent =
      'html,body{width:100%!important;height:100%!important;margin:0!important;padding:0!important;overflow:hidden!important;background:#000!important;}' +
      '#player-id,.tcplayer,.video-js,.tcplayer-dimensions{position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;max-width:none!important;max-height:none!important;margin:0!important;padding:0!important;background:#000!important;z-index:2147483000!important;}' +
      'video#player-id,#player-id video,.tcplayer video,.video-js video,.vjs-tech{position:absolute!important;inset:0!important;width:100%!important;height:100%!important;min-width:100%!important;min-height:100%!important;max-width:none!important;max-height:none!important;object-fit:fill!important;object-position:center center!important;background:#000!important;}' +
      '#mask{display:none!important;visibility:hidden!important;opacity:0!important;pointer-events:none!important;}';
    (document.head || document.documentElement).appendChild(style);
  }
  function hideMask() {
    var masks = $$('#mask');
    for (var i = 0; i < masks.length; i++) {
      masks[i].style.setProperty('display', 'none', 'important');
      masks[i].style.setProperty('visibility', 'hidden', 'important');
      masks[i].style.setProperty('pointer-events', 'none', 'important');
    }
  }
  function reportPlaying(video) {
    if (!video || video.videoWidth <= 0 || video.videoHeight <= 0 || video.currentTime <= 0) return;
    var now = Date.now();
    if (now - lastNotify < 800) return;
    lastNotify = now;
    callBridge('notifyPlaying');
  }
  function startVideo(video) {
    if (!video || video.__sdtvSetup) return;
    video.__sdtvSetup = true;
    video.autoplay = true;
    video.playsInline = true;
    video.addEventListener('playing', function () { reportPlaying(video); }, false);
    video.addEventListener('timeupdate', function () { reportPlaying(video); }, false);
    video.addEventListener('loadeddata', function () { reportPlaying(video); }, false);
    video.addEventListener('canplay', function () {
      try {
        var result = video.play();
        if (result && typeof result.catch === 'function') result.catch(function (error) {
          state.lastError = '网页播放器未允许自动播放: ' + String(error);
        });
      } catch (error) { state.lastError = String(error); }
    }, false);
    if (video.readyState >= 2) {
      try {
        var result = video.play();
        if (result && typeof result.catch === 'function') result.catch(function (error) {
          state.lastError = '网页播放器未允许自动播放: ' + String(error);
        });
      } catch (error) { state.lastError = String(error); }
    }
  }
  function rescan() {
    installStyle();
    hideMask();
    var video = findVideo();
    if (video) {
      state.video = video;
      state.ready = true;
      startVideo(video);
      reportPlaying(video);
    } else {
      state.video = null;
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
