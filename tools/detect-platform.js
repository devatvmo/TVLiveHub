/*
 * detect-platform.js —— 直播页内核自动探测器
 *
 * 用法：在电脑 Chrome 打开目标省级台的直播页 → F12 控制台 →
 *       把本文件全文粘进去回车 → 自动生成该站的 manifest 配置片段。
 *
 * 它做四件事：
 *   1. 识别播放内核（Video.js / TCPlayer / 快手 / hls.js / flv.js / 原生 video）
 *   2. 找出真正的 <video>（排除缩略图/隐藏视频）
 *   3. 扫描候选频道项（可点击 + 带频道名文本）
 *   4. 输出可直接贴进 manifest.json 的平台配置片段
 *
 * 探测结果会同时：console.log（可复制）+ 页面右下角浮层（方便截图）。
 */
(function () {
  'use strict';

  function $$(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel || '*'));
  }

  // ---------- 1. 识别播放内核 ----------
  function detectEngine() {
    var w = window;
    var signals = [];

    // 全局对象信号
    if (w.videojs || w.videojs === 0) signals.push('Video.js');
    if (w.VideoJs || w.videoJs) signals.push('Video.js');
    if (w.TCPlayer || w.tcplayer) signals.push('TCPlayer(腾讯云)');
    if (w.Hls || w.Hls) signals.push('hls.js');
    if (w.flvjs || w.FlvPlayer) signals.push('flv.js');
    if (w.KwaiPlayer || w.kwaiPlayer || w.KsPlayer) signals.push('快手播放器');
    if (w.Aliplayer || w.AliPlayer) signals.push('阿里云播放器');
    if (w.CKPlayer) signals.push('CKPlayer');
    if (w.jwplayer) signals.push('JW Player');

    // DOM class 信号
    if (document.querySelector('.video-js')) signals.push('Video.js');
    if (document.querySelector('[class*=tc-player],[class*=tcplayer]')) signals.push('TCPlayer(腾讯云)');
    if (document.querySelector('.videoKS,.kwai-player')) signals.push('快手播放器');
    if (document.querySelector('.vjs-tech')) signals.push('Video.js');

    // 脚本 src 信号
    var scripts = $$('script').map(function (s) { return s.src || ''; }).join(' ');
    if (/video\.?js|vjs/i.test(scripts)) signals.push('Video.js');
    if (/tcplayer|qcloud|tencent/i.test(scripts)) signals.push('TCPlayer(腾讯云)');
    if (/kwai|kuaishou/i.test(scripts)) signals.push('快手播放器');
    if (/hls\.js|hls\.min/i.test(scripts)) signals.push('hls.js');
    if (/flv\.js/i.test(scripts)) signals.push('flv.js');
    if (/aliplayer|aliyun/i.test(scripts)) signals.push('阿里云播放器');
    if (/lzcloud|videoclip/i.test(scripts)) signals.push('荔枝云自研');

    // 去重
    var uniq = [];
    signals.forEach(function (s) { if (uniq.indexOf(s) < 0) uniq.push(s); });
    return uniq.length ? uniq : ['原生 video / 未识别'];
  }

  // ---------- 2. 找真正的 video ----------
  function findVideos() {
    return $$('video').map(function (v, i) {
      var rect = v.getBoundingClientRect();
      var style = window.getComputedStyle(v);
      var hidden = style.display === 'none' || style.visibility === 'hidden' || rect.width < 50 || rect.height < 30;
      return {
        index: i,
        id: v.id || '',
        cls: (v.className || '').toString().slice(0, 80),
        size: Math.round(rect.width) + 'x' + Math.round(rect.height),
        hidden: hidden,
        src: (v.currentSrc || v.src || '').slice(0, 120),
        selector: makeSelector(v)
      };
    });
  }

  // 生成相对唯一的 CSS 选择器
  function makeSelector(el) {
    if (!el) return '';
    if (el.id) return '#' + el.id;
    var parts = [];
    var cur = el;
    for (var depth = 0; depth < 3 && cur && cur !== document.body; depth++) {
      var tag = cur.tagName.toLowerCase();
      var seg = tag;
      if (cur.id) { parts.unshift('#' + cur.id); break; }
      var cls = (cur.className || '').toString().trim().split(/\s+/).filter(Boolean);
      if (cls.length) seg += '.' + cls.slice(0, 2).join('.');
      parts.unshift(seg);
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  }

  // ---------- 3. 扫描频道项候选 ----------
  function findChannelCandidates() {
    var sels = [
      '.c-label', '.pindao-lmlist-item', '.dropdown-menu-item a[href^="/tv/ch"]',
      '[class*=channel] li', '[class*=channel] a', '[class*=channel] span',
      '[class*=tab] li', '[class*=tab] a', '[class*=list] li',
      'li', 'a', 'span'
    ];
    var found = [];
    var seen = new Set();

    sels.forEach(function (sel) {
      $$(sel).forEach(function (el) {
        var text = (el.textContent || '').trim();
        // 频道名特征：2-12 字，含"卫视/频道/台"或不带标点的短词
        if (text.length < 2 || text.length > 12) return;
        if (/[，。！？、；：]/.test(text)) return;
        var rect = el.getBoundingClientRect();
        if (rect.width < 20 || rect.height < 10) return;
        if (seen.has(text)) return;
        seen.add(text);
        var key = makeSelector(el);
        found.push({
          text: text,
          selector: key,
          tag: el.tagName.toLowerCase(),
          href: el.getAttribute('href') || '',
          onclick: (el.getAttribute('onclick') || '').slice(0, 60),
          count: $$(key).length
        });
      });
    });

    // 单一选择器能覆盖 >=3 个频道的，优先（说明是列表项）
    var tally = {};
    found.forEach(function (f) { tally[f.selector] = (tally[f.selector] || 0) + 1; });
    found.sort(function (a, b) { return (tally[b.selector] || 0) - (tally[a.selector] || 0); });
    return found.slice(0, 30);
  }

  // ---------- 4. 生成结果 ----------
  function build() {
    var videos = findVideos();
    var mainVideo = null;
    for (var i = 0; i < videos.length; i++) {
      if (!videos[i].hidden) { mainVideo = videos[i]; break; }
    }
    if (!mainVideo && videos.length) mainVideo = videos[0];

    var engines = detectEngine();
    var channels = findChannelCandidates();
    var host = location.hostname;
    var idGuess = host.replace(/^www\./, '').split('.')[0];

    var manifest = {
      id: idGuess,
      name: (document.title || idGuess).slice(0, 20),
      playMode: 'in-page-switch',
      homeUrl: location.href.split('?')[0],
      matchHosts: [host],
      adapter: 'adapters/' + idGuess + '.js',
      namespace: idGuess.charAt(0).toUpperCase() + idGuess.slice(1) + 'Live',
      icon: location.origin + '/favicon.ico',
      needLogin: !!document.querySelector('[class*=login],[class*=qrcode]'),
      engineDetected: engines,
      selector: mainVideo ? mainVideo.selector : 'video',
      channelSelector: channels.length ? channels[0].selector : '',
      channels: channels.slice(0, 20).map(function (c, i) {
        return { id: 'ch' + (i + 1), name: c.text, displayName: c.text };
      })
    };

    var report = {
      url: location.href,
      title: document.title,
      engines: engines,
      videos: videos,
      recommendedVideoSelector: mainVideo ? mainVideo.selector : null,
      channelCandidates: channels,
      manifestSnippet: manifest
    };

    return report;
  }

  // ---------- 输出 ----------
  var result = build();
  var json = JSON.stringify(result, null, 2);
  console.log('===== 直播页内核探测结果 =====');
  console.log(json);

  // 页面浮层（方便截图/复制）
  var old = document.getElementById('__detect_panel__');
  if (old) old.remove();
  var panel = document.createElement('div');
  panel.id = '__detect_panel__';
  panel.style.cssText = 'position:fixed;right:16px;bottom:16px;width:520px;max-height:70vh;overflow:auto;' +
    'background:#111;color:#0f0;font:12px monospace;padding:14px;z-index:2147483647;' +
    'border:2px solid #0f0;border-radius:8px;white-space:pre-wrap;';
  panel.textContent = '内核: ' + result.engines.join(' / ') + '\n' +
    'video选择器: ' + result.recommendedVideoSelector + '\n' +
    '频道候选: ' + result.channelCandidates.length + ' 个\n\n' +
    '=== manifest 片段 ===\n' + JSON.stringify(result.manifestSnippet, null, 2);
  document.body.appendChild(panel);

  return result;
})();
