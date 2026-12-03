/*
 * 央视频单频道 H5 页面全屏布局适配器
 *
 * 只调整官方页面中真实 HTMLVideoElement 所在播放器容器的尺寸，
 * 让播放器铺满 Android TV WebView 视口。保留网站自己的播放器、控制条、
 * 登录逻辑和媒体请求；不提取、不代理、不下载视频流，也不主动触发播放。
 *
 * 适配页面：yangshipin.cn/tv/home?pid=...
 * 播放器可能在页面加载后由脚本动态创建，因此监听 DOM 变化并持续轮询。
 */
(function () {
  'use strict';
  var KEY = '__TVLIVE_YANGSHIPIN_FULLSCREEN_V1__';
  if (window[KEY]) {
    try { window[KEY].apply(); } catch (e) {}
    return;
  }
  var HIGH_Z = '2147483000';
  var observer = null;
  var timer = null;
  var lastPlayer = null;

  function setStyle(node, property, value) {
    if (!node || !node.style) return;
    try {
      if (node.style.getPropertyValue(property) !== String(value)) {
        node.style.setProperty(property, String(value), 'important');
      }
    } catch (e) {}
  }
  function rect(node) {
    try {
      var r = node.getBoundingClientRect();
      return { width: r.width || 0, height: r.height || 0, area: (r.width || 0) * (r.height || 0) };
    } catch (e) { return { width: 0, height: 0, area: 0 }; }
  }
  function viewportArea() {
    var w = Math.max(window.innerWidth || 0, document.documentElement ? document.documentElement.clientWidth : 0, 1);
    var h = Math.max(window.innerHeight || 0, document.documentElement ? document.documentElement.clientHeight : 0, 1);
    return w * h;
  }
  function findVideo() {
    var videos = document.querySelectorAll('video');
    if (!videos || !videos.length) return null;
    var best = null, bestScore = -1;
    for (var i = 0; i < videos.length; i++) {
      var video = videos[i];
      var r = rect(video);
      var score = r.area;
      try {
        if (video.videoWidth > 0 && video.videoHeight > 0) score += 1000000;
        if (!video.paused) score += 10000000;
        if (video.currentSrc || video.src) score += 1000;
      } catch (e) {}
      if (score > bestScore) { best = video; bestScore = score; }
    }
    return best;
  }
  function findPlayerShell(video) {
    if (!video) return null;
    var vr = rect(video), screenArea = viewportArea();
    var best = null, node = video.parentElement, depth = 0;
    // 选包住 video 的最大播放器祖先，但不把 body/html 当播放器容器。
    while (node && depth < 8) {
      var tag = String(node.tagName || '').toLowerCase();
      if (tag === 'body' || tag === 'html') break;
      var r = rect(node);
      var wraps = r.width >= vr.width * 0.98 && r.height >= vr.height * 0.98;
      if (!wraps) break;
      best = node;
      if (r.area >= screenArea * 0.8) break;
      node = node.parentElement;
      depth++;
    }
    if (!best) {
      var parent = video.parentElement;
      var name = String(parent && parent.tagName || '').toLowerCase();
      if (parent && name !== 'body' && name !== 'html') best = parent;
    }
    return best;
  }
  function fill(node, width, height) {
    setStyle(node, 'width', width);
    setStyle(node, 'height', height);
    setStyle(node, 'max-width', 'none');
    setStyle(node, 'max-height', 'none');
    setStyle(node, 'min-width', '0');
    setStyle(node, 'min-height', '0');
    setStyle(node, 'margin', '0');
    setStyle(node, 'padding', '0');
    setStyle(node, 'transform', 'none');
    setStyle(node, 'display', 'block');
  }
  function apply() {
    try {
      var video = findVideo();
      if (!video) return { ok: false, reason: 'video-not-found' };
      var shell = findPlayerShell(video);
      if (!shell) return { ok: false, reason: 'player-container-not-found' };

      // 最外层播放器容器占满整个 WebView 视口。
      setStyle(shell, 'position', 'fixed');
      setStyle(shell, 'top', '0');
      setStyle(shell, 'left', '0');
      setStyle(shell, 'right', '0');
      setStyle(shell, 'bottom', '0');
      fill(shell, '100vw', '100vh');
      setStyle(shell, 'overflow', 'visible');
      setStyle(shell, 'background', '#000');
      setStyle(shell, 'z-index', HIGH_Z);

      // 将 video 到 shell 之间的每一层撑开，避免中间固定宽高限制画面。
      var node = video.parentElement, depth = 0;
      while (node && node !== shell && depth < 8) {
        setStyle(node, 'position', 'static');
        fill(node, '100%', '100%');
        setStyle(node, 'overflow', 'visible');
        node = node.parentElement;
        depth++;
      }
      // video 本身按容器等比显示，避免拉伸画面。
      setStyle(video, 'position', 'static');
      fill(video, '100%', '100%');
      setStyle(video, 'object-fit', 'contain');
      setStyle(video, 'background', '#000');

      // 清除播放器外层裁剪/变换上下文，避免 fixed 子项仍受页面容器限制。
      node = shell.parentElement;
      depth = 0;
      while (node && node !== document.body &&
             String(node.tagName || '').toLowerCase() !== 'html' && depth < 6) {
        setStyle(node, 'overflow', 'visible');
        setStyle(node, 'transform', 'none');
        setStyle(node, 'filter', 'none');
        setStyle(node, 'perspective', 'none');
        setStyle(node, 'contain', 'none');
        node = node.parentElement;
        depth++;
      }
      if (document.documentElement) setStyle(document.documentElement, 'background', '#000');
      if (document.body) setStyle(document.body, 'background', '#000');
      try { if (window.scrollTo) window.scrollTo(0, 0); } catch (e) {}

      lastPlayer = shell;
      return {
        ok: true,
        videoWidth: video.videoWidth || 0,
        videoHeight: video.videoHeight || 0,
        containerWidth: rect(shell).width,
        containerHeight: rect(shell).height
      };
    } catch (e) {
      return { ok: false, reason: String(e) };
    }
  }
  function start() {
    try {
      if (window.MutationObserver && document.documentElement) {
        observer = new window.MutationObserver(function () { apply(); });
        observer.observe(document.documentElement, { childList: true, subtree: true });
      }
    } catch (e) {}
    try { timer = window.setInterval(function () { apply(); }, 1000); } catch (e) {}
    try { window.addEventListener('resize', apply, false); } catch (e) {}
    try { window.addEventListener('orientationchange', apply, false); } catch (e) {}
    apply();
  }
  window[KEY] = {
    apply: apply,
    info: function () {
      return {
        active: !!lastPlayer,
        containerTag: lastPlayer ? String(lastPlayer.tagName || '') : '',
        containerClass: lastPlayer ? String(lastPlayer.className || '') : ''
      };
    }
  };
  start();
})();