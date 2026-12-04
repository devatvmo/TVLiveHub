/*
 * verify_adapters.js —— 适配器契约离线冒烟测试
 *
 * 用途：不依赖 Android/浏览器，用最小 DOM mock 在 Node 里加载每个 adapter.js，
 *       验证统一契约（ready / switchTo / setMode / mute / lastError / rescan）是否齐全，
 *       并真实调用一遍，捕获立即抛出的异常。
 *
 * 这不是浏览器精确模拟：只能抓「契约缺失 / 语法错误 / 加载即崩」这类问题，
 * 真正的首帧/播放必须在真机或模拟器上验证。
 *
 * 运行：node tools/verify_adapters.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const ASSETS_DIR = path.join(ROOT, 'app/src/main/assets');
const MANIFEST = path.join(ASSETS_DIR, 'manifest.json');

function makeElement() {
  const el = {
    tagName: 'DIV',
    style: {
      setProperty(k, v) { this[k] = v; },
      removeProperty(k) { delete this[k]; },
      getPropertyValue(k) { return this[k] || ''; },
    },
    children: [],
    parentElement: null,
    classList: { add() {}, remove() {}, contains() { return false; } },
    dataset: {},
    attributes: {},
    setAttribute(k, v) { this.attributes[k] = v; },
    getAttribute(k) { return this.attributes[k] ?? null; },
    removeAttribute(k) { delete this.attributes[k]; },
    addEventListener() {},
    removeEventListener() {},
    appendChild(c) { this.children.push(c); c.parentElement = this; return c; },
    removeChild(c) { this.children = this.children.filter(x => x !== c); },
    remove() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { width: 1280, height: 720 }; },
    click() {},
    focus() {},
    get textContent() { return this._text || ''; },
    set textContent(v) { this._text = v; },
    get innerText() { return this._text || ''; },
    set innerText(v) { this._text = v; },
  };
  return el;
}

function makeDocument(channelName) {
  const name = channelName || '测试频道';
  const doc = {
    readyState: 'complete',
    documentElement: makeElement(),
    body: makeElement(),
    head: makeElement(),
    createElement(tag) { const e = makeElement(); e.tagName = String(tag).toUpperCase(); return e; },
    getElementById() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); },
    removeEventListener() {},
    _listeners: {},
    fire(type) { (this._listeners[type] || []).forEach(fn => { try { fn({ target: null }); } catch (e) {} }); },
  };
  // 一个可点击的测试频道元素：用于验证 legacy 脚本是否真的按名字点中了频道
  const item = makeElement();
  item.tagName = 'LI';
  item.textContent = name;
  item.clicked = 0;
  item.click = function () { this.clicked++; };
  const liveBox = makeElement();
  liveBox.querySelectorAll = function () { return [item]; };
  doc.querySelector = function (sel) { return sel === '.module_live' ? liveBox : null; };
  // 只给"频道列表类"选择器返回测试频道；Tab/视频/浮层等一律返回空。
  // 否则 cctv 切 Tab 时的点击会被误算成频道命中（假阳性）。
  const CHANNEL_SEL = /li|\.c-label|collapse-item|a,button/i;
  doc.querySelectorAll = function (sel) {
    return CHANNEL_SEL.test(String(sel || '')) ? [item] : [];
  };
  doc._testItem = item;
  return doc;
}

function makeSandbox(namespace, channelName) {
  const doc = makeDocument(channelName);
  const win = {
    document: doc,
    location: { href: 'https://example.com/live', host: 'example.com', protocol: 'https:' },
    navigator: { userAgent: 'Mozilla/5.0' },
    setTimeout() { return 0; },
    clearTimeout() {},
    setInterval() { return 0; },
    clearInterval() {},
    requestAnimationFrame() { return 0; },
    cancelAnimationFrame() {},
    console: { log() {}, warn() {}, error() {} },
    // 宿主桥：direct-url 模板与 in-page 首帧都会用
    main: { notifyPlaying() {}, setVideoSize() {}, schemeEnterFullscreen() {}, loadUrl() {} },
    TVLiveBridge: { onFirstFrame() {} },
    BTLive: undefined, NMLive: undefined,
    addEventListener() {}, removeEventListener() {},
    // 供 adapter 里 window[NS] = {...} 赋值
  };
  win.window = win;
  win.self = win;
  win.globalThis = win;
  return { win, doc, sandbox: win };
}

// 两类接口：
//  1) v4.3 原始脚本（cctv/btime/nmtv）：switchTo + setMode + rescan + lastError，
//     静音走内部 __muteForSwitch，无显式 mute/ready 属性；switchTo 签名也各异。
//  2) 统一契约脚本（其余 9 个）：ready/switchTo/setMode/mute/lastError(/rescan)。
const LEGACY_NS = new Set(['TVLive', 'BTLive', 'NMLive']);
// nmtv 用 info().errA/errF 代替 lastError，宿主也不读该字段，故不强制。
const REQUIRED_LEGACY = ['switchTo', 'setMode', 'rescan'];
const LEGACY_OPTIONAL_ERROR = new Set(['NMLive']);
const REQUIRED = ['ready', 'switchTo', 'setMode', 'mute', 'lastError'];
const OPTIONAL = ['rescan'];

/**
 * 陕西专项：manifest displayName 带「陕西」前缀，页面 li 只写频道名；
 * 宿主必须把 manifest 原始 id（data-num）传给 adapter 才能精确换台。
 * 这里按真实页面 DOM 重放 8 个频道，验证 id 精确匹配和名称兜底都不会落到默认台。
 */
function verifySnrtvChannels(manifest) {
  const platform = manifest.platforms.find(p => p.id === 'snrtv');
  if (!platform) return { pass: 0, fail: 1, lines: ['✗ snrtv 平台配置缺失'] };
  if (platform.passChannelIdToAdapter !== true) {
    return { pass: 0, fail: 1, lines: ['✗ snrtv 未声明 passChannelIdToAdapter，宿主仍会传 displayName 当 id'] };
  }

  const doc = makeDocument('陕西卫视');
  const video = makeElement();
  video.tagName = 'VIDEO';
  video.videoWidth = 1920;
  video.videoHeight = 1080;
  video.currentSrc = 'http://example.test/live.m3u8';
  video.currentTime = 12;
  video.paused = false;

  const clickedTags = [];
  const items = platform.channels.map(c => {
    const li = makeElement();
    li.tagName = 'LI';
    li.setAttribute('data-num', c.id);
    const label = makeElement();
    label.textContent = c.name; // 页面真实文本：新闻资讯 / 都市青春 / 银龄频道 ...
    li.querySelector = sel => (sel === 'div' ? label : null);
    li.click = function () { clickedTags.push(this.getAttribute('data-num')); };
    return li;
  });

  const videoBox = makeElement();
  doc.querySelector = sel => {
    if (/videoBox video|dplayer-video-wrap video|^video$/.test(String(sel))) return video;
    if (sel === '#videoBox') return videoBox;
    return null;
  };
  doc.querySelectorAll = sel => {
    if (/btnStream li\[data-num\]/.test(String(sel))) return items;
    if (String(sel) === 'video') return [video];
    return [];
  };

  const made = makeSandbox(platform.namespace, '陕西卫视');
  const ctx = made.sandbox;
  ctx.document = doc;
  const { win } = made;
  vm.createContext(ctx);
  const lines = [];
  let fail = 0, pass = 0;
  try {
    vm.runInContext(fs.readFileSync(path.join(ASSETS_DIR, platform.adapter), 'utf8'), ctx, {
      filename: platform.adapter, timeout: 3000,
    });
  } catch (e) {
    return { pass: 0, fail: 1, lines: [`✗ snrtv 加载异常: ${e.message}`] };
  }

  const api = win[platform.namespace];
  const cb = () => {};
  for (const c of platform.channels) {
    // 1) 修复后的宿主传法：id 为 manifest 原始 tag
    clickedTags.length = 0;
    api.switchTo({ id: c.id, name: c.displayName, displayName: c.displayName }, cb);
    if (clickedTags[clickedTags.length - 1] !== c.id) {
      lines.push(`✗ snrtv id 精确换台失败: ${c.displayName} -> ${clickedTags.join(',') || '未点击'}`);
      fail++;
    } else {
      pass++;
    }
    // 2) 旧宿主传法：id 也是 displayName，靠适配器前缀兜底
    clickedTags.length = 0;
    api.switchTo({ id: c.displayName, name: c.displayName, displayName: c.displayName }, cb);
    if (clickedTags[clickedTags.length - 1] !== c.id) {
      lines.push(`✗ snrtv 名称兜底换台失败: ${c.displayName} -> ${clickedTags.join(',') || '未点击'}`);
      fail++;
    } else {
      pass++;
    }
  }

  const style = doc.head.children.find(x => x.id === '__tvlive_style__');
  const css = style ? style.textContent : '';
  if (css.indexOf('position:fixed') >= 0 && css.indexOf('#videoBox') >= 0 && css.indexOf('.btnBox') >= 0) {
    pass++;
  } else {
    lines.push('✗ snrtv 缺少 TV 全屏布局 CSS（#videoBox / position:fixed / .btnBox）');
    fail++;
  }

  if (!fail) lines.push(`✓ snrtv 8 频道换台（id 精确 + 名称兜底）+ 全屏布局均通过`);
  return { pass, fail, lines };
}

/** 云南专项：确认 TV 模式全屏样式已注入，且频道条只视觉隐藏、DOM 未删。 */
function verifyYntvFullscreen(manifest) {
  const platform = manifest.platforms.find(p => p.id === 'yntv');
  if (!platform) return { pass: 0, fail: 1, lines: ['✗ yntv 平台配置缺失'] };
  const doc = makeDocument('云南卫视');
  const video = makeElement();
  video.tagName = 'VIDEO';
  doc.querySelector = sel => (/video/i.test(String(sel)) ? video : null);
  doc.querySelectorAll = sel => (String(sel) === 'video' ? [video] : []);
  const made = makeSandbox(platform.namespace, '云南卫视');
  const ctx = made.sandbox;
  ctx.document = doc;
  vm.createContext(ctx);
  try {
    vm.runInContext(fs.readFileSync(path.join(ASSETS_DIR, platform.adapter), 'utf8'), ctx, {
      filename: platform.adapter, timeout: 3000,
    });
  } catch (e) {
    return { pass: 0, fail: 1, lines: [`✗ yntv 加载异常: ${e.message}`] };
  }
  const style = doc.head.children.find(x => x.id === '__tvlive_style__');
  const css = style ? style.textContent : '';
  const need = ['position:fixed', '#live-video', '.pindao-main-bottom-le', '.pindao-main-topbox', 'zoom:1',
    '#ynws', '.common-box.category', '.pindao-lanm'];
  const missing = need.filter(k => css.indexOf(k) < 0);
  if (missing.length) {
    return { pass: 0, fail: 1, lines: [`✗ yntv 全屏样式缺少: ${missing.join(', ')}`] };
  }
  return { pass: 1, fail: 0, lines: ['✓ yntv TV 全屏布局 + 栏目残留区域已隐藏（频道条 DOM 保留）'] };
}

/** 通用 TV 全屏样式专项：贵州/吉林/山西的适配器必须把播放器祖先链铺满视口。 */
function verifyTvFullscreenAdapters(manifest) {
  const cases = [
    { id: 'gzstv', name: '贵州卫视', styleId: '__tvlive_style__',
      need: ['#vPlayer', '.videoplayer-wrap', 'position:fixed', '100vw', 'object-fit:contain', '.page-header', 'object-fit:cover', '100vh', 'object-position:center center'],
      desc: '播放器祖先链铺满 + 页头视觉隐藏' },
    { id: 'jlntv', name: '吉林卫视', styleId: '__tvlive_style__',
      need: ['#live-player', '.tv-wp', 'position:fixed', '100vw', 'object-fit:contain', '.list-wp'],
      desc: '覆盖固定 33rem 尺寸 + 频道列表仅视觉隐藏' },
    { id: 'sxrtv', name: '山西卫视', styleId: '__tvlive_style_sx__',
      need: ['#showplayerbox', '._tdp_poster', '._tdp_buffer', 'position:fixed', '100vw', 'object-fit:contain'],
      desc: '隐藏 tidePlayer 海报/缓冲遮罩（有声音没图像修复）' },
    { id: 'xjtvs', name: '新疆卫视', styleId: '__tvlive_style__',
      need: ['#dplayer', '.dplayer-video-wrap', 'position:fixed', '100vw', '100vh', 'object-fit:contain'],
      desc: '新疆 DPlayer 固定铺满视口，视频保持等比显示' },
  ];
  const lines = [];
  let pass = 0, fail = 0;
  for (const c of cases) {
    const platform = manifest.platforms.find(p => p.id === c.id);
    if (!platform) { lines.push(`✗ ${c.id} 平台配置缺失`); fail++; continue; }
    const doc = makeDocument(c.name);
    const video = makeElement();
    video.tagName = 'VIDEO';
    doc.querySelector = sel => (/video/i.test(String(sel)) ? video : null);
    doc.querySelectorAll = sel => (String(sel) === 'video' ? [video] : []);
    const made = makeSandbox(platform.namespace, c.name);
    const ctx = made.sandbox;
    ctx.document = doc;
    vm.createContext(ctx);
    try {
      vm.runInContext(fs.readFileSync(path.join(ASSETS_DIR, platform.adapter), 'utf8'), ctx, {
        filename: platform.adapter, timeout: 3000,
      });
    } catch (e) { lines.push(`✗ ${c.id} 加载异常: ${e.message}`); fail++; continue; }
    const style = doc.head.children.find(x => x.id === c.styleId);
    const css = style ? style.textContent : '';
    const missing = c.need.filter(k => css.indexOf(k) < 0);
    if (missing.length) { lines.push(`✗ ${c.id} TV 样式缺少: ${missing.join(', ')}`); fail++; }
    else { lines.push(`✓ ${c.id} ${c.desc}`); pass++; }
  }
  return { pass, fail, lines };
}

/** 山东 direct-url 专项：模板必须按 hideSelectors 配置隐藏页面黑遮罩（#mask），否则有声音没图像。 */

/** 山东与黑龙江 direct-url 独立适配器：确认宿主确实会加载专用 JS，且全屏/播放契约存在。 */
function verifyProvinceDirectUrlAdapters(manifest) {
  const cases = [
    { id: 'sdtv', file: 'adapters/sdtv.js',
      required: ['#player-id', '#mask', 'video.play()', '100vh', 'notifyPlaying'],
      label: '山东 TCPlayer/HLS 专用适配器（视频识别、播放启动、遮罩与全屏）' },
    { id: 'hljtv', file: 'adapters/hljtv.js',
      required: ['#mse', '100vh', 'object-fit', 'video.play()', 'notifyPlaying'],
      label: '黑龙江 VPlayer 专用适配器（动态 video 与全屏铺满）' }
  ];
  const lines = [];
  let pass = 0, fail = 0;
  const playback = fs.readFileSync(path.join(ROOT, 'app/src/main/java/tv/livehub/app/player/PlaybackSurface.kt'), 'utf8');
  if (playback.includes('customDirectAdapter') && playback.includes('readAsset(context, customDirectAdapter)')) {
    pass++; lines.push('✓ direct-url 模式支持按平台加载独立 JS');
  } else {
    fail++; lines.push('✗ direct-url 模式未接入平台独立 JS 加载逻辑');
  }
  for (const item of cases) {
    const platform = manifest.platforms.find(p => p.id === item.id);
    if (!platform || platform.playMode !== 'direct-url' || platform.adapter !== item.file) {
      fail++; lines.push('✗ ' + item.id + ' 未绑定正确的专用适配器'); continue;
    }
    const source = fs.readFileSync(path.join(ASSETS_DIR, item.file), 'utf8');
    const missing = item.required.filter(token => !source.includes(token));
    if (missing.length) {
      fail++; lines.push('✗ ' + item.id + ' 专用适配器缺少: ' + missing.join(', '));
    } else {
      pass++; lines.push('✓ ' + item.label);
    }
  }
  return { pass, fail, lines };
}

function verifyDirectUrlOverlayHiding(manifest) {
  const platform = manifest.platforms.find(p => p.id === 'sdtv');
  if (!platform) return { pass: 0, fail: 1, lines: ['✗ sdtv 平台配置缺失'] };
  let pass = 0, fail = 0;
  const lines = [];
  if (!platform.hideSelectors || platform.hideSelectors.indexOf('#mask') < 0) {
    lines.push('✗ sdtv manifest 未配置 hideSelectors: #mask'); fail++;
  } else { lines.push('✓ sdtv manifest 已配置 hideSelectors: #mask'); pass++; }

  // 按宿主 fillDirectTemplate 的规则替换占位符，再在 mock DOM 里执行模板
  const mask = makeElement();
  mask.id = 'mask';
  const video = makeElement();
  video.tagName = 'VIDEO';
  const doc = makeDocument('山东卫视');
  doc.querySelectorAll = sel => {
    if (String(sel) === '#mask') return [mask];
    if (String(sel) === 'video') return [video];
    return [];
  };
  doc.querySelector = sel => {
    if (String(sel) === '#player-id') return video;
    return null;
  };
  const made = makeSandbox('SdLive', '山东卫视');
  const ctx = made.sandbox;
  ctx.document = doc;
  let tpl = fs.readFileSync(path.join(ASSETS_DIR, 'templates/direct-url.template.js'), 'utf8');
  const hideJson = '[' + (platform.hideSelectors || '').split(',')
    .map(x => x.trim()).filter(Boolean).map(x => JSON.stringify(x)).join(',') + ']';
  // 宿主 Kotlin 的 String.replace 是全局替换，mock 这里也必须 split/join 全局替换，
  // 否则注释里重复出现的占位符会残留导致语法错误（假阴性）。
  const repl = (s, token, value) => s.split(token).join(value);
  // selector / namespace 在模板里已被单引号包裹，宿主填裸字符串（Kotlin 直接 .replace 原值）。
  tpl = repl(tpl, '%selector%', String(platform.selector || 'video').replace(/'/g, "\\'"));
  tpl = repl(tpl, '%enter_fullscreen_button%', 'null');
  tpl = repl(tpl, '%playing_check_enabled%', 'true');
  tpl = repl(tpl, '%namespace%', String(platform.namespace).replace(/'/g, "\\'"));
  tpl = repl(tpl, '%hide_selectors%', hideJson);
  vm.createContext(ctx);
  try {
    vm.runInContext(tpl, ctx, { filename: 'direct-url.template.js', timeout: 3000 });
  } catch (e) { lines.push(`✗ direct-url 模板执行异常: ${e.message}`); fail++; return { pass, fail, lines }; }
  // loop(0) 在加载时立即执行，应已调用 hideOverlays
  if (mask.style.display === 'none') { lines.push('✓ direct-url 模板已隐藏 #mask 黑遮罩'); pass++; }
  else { lines.push('✗ direct-url 模板未隐藏 #mask 黑遮罩'); fail++; }
  // 占位符必须全部替换，不能残留 %
  if (tpl.indexOf('%hide_selectors%') >= 0 || tpl.indexOf('%selector%') >= 0) {
    lines.push('✗ direct-url 模板占位符未替换干净'); fail++;
  } else { lines.push('✓ direct-url 模板占位符全部替换'); pass++; }
  return { pass, fail, lines };
}

/** 央视频专项：每个卫视频道都必须保留可见、可切换，不因另有省级来源而屏蔽。 */
function verifyCctvSatelliteAvailability(manifest) {
  const platform = manifest.platforms.find(p => p.id === 'cctv');
  const satellite = manifest.platforms.find(p => p.id === 'satellite');
  if (!platform || !satellite) return { pass: 0, fail: 1, lines: ['✗ cctv / satellite 平台配置缺失'] };

  const names = satellite.channels.map(c => c.name);
  const doc = makeDocument('CCTV-1 综合');
  const tabA = makeElement();
  const tabB = makeElement();
  const listHost = makeElement();
  listHost.appendChild = function (c) {
    this.children = this.children.filter(x => x !== c);
    this.children.push(c);
    c.parentElement = this;
    return c;
  };
  const cctvItem = makeElement();
  cctvItem.className = 'tv-main-con-r-list-item-imga';
  cctvItem.textContent = 'CCTV-1 综合';
  const itemByName = new Map();
  const allItems = [cctvItem];
  for (const name of names) {
    const item = makeElement();
    item.className = 'tv-main-con-r-list-item-imgb';
    item.textContent = name;
    itemByName.set(name, item);
    allItems.push(item);
  }
  listHost.children = allItems.slice();
  doc.querySelectorAll = sel => {
    const value = String(sel);
    if (value === '.tv-main-con-r-tab-img') return [tabA, tabB];
    if (/a,button,li,span,div/.test(value)) return listHost.children;
    return [];
  };
  doc.querySelector = sel => (String(sel) === '.tv-main-con-r-list-left' ? listHost : null);

  const made = makeSandbox(platform.namespace, 'CCTV-1 综合');
  made.sandbox.document = doc;
  vm.createContext(made.sandbox);
  try {
    vm.runInContext(fs.readFileSync(path.join(ASSETS_DIR, platform.adapter), 'utf8'), made.sandbox, {
      filename: platform.adapter, timeout: 3000,
    });
  } catch (e) {
    return { pass: 0, fail: 1, lines: [`✗ cctv 加载异常: ${e.message}`] };
  }

  const api = made.win[platform.namespace];
  const lines = [];
  let pass = 0, fail = 0;
  for (const name of names) {
    let result = null;
    try { result = api.switchTo({ id: name, name, displayName: name }, function () {}); }
    catch (e) { lines.push(`✗ cctv ${name} 换台异常: ${e.message}`); fail++; continue; }
    if (result && result.via !== 'satellite-disabled') pass++;
    else { lines.push(`✗ cctv 仍拒绝官方卫视 ${name}: ${JSON.stringify(result)}`); fail++; }
  }

  try { api.rescan && api.rescan(); }
  catch (e) { lines.push(`✗ cctv rescan 异常: ${e.message}`); fail++; }

  const invisible = names.filter(name => itemByName.get(name).style.display === 'none');
  if (!invisible.length) {
    pass++;
    lines.push(`✓ 央视频卫视列表 ${names.length} 个频道全部保留显示`);
  } else {
    fail++;
    lines.push(`✗ 央视频卫视仍被隐藏: ${invisible.join(', ')}`);
  }
  if (cctvItem.style.display !== 'none' && tabB.style.display !== 'none') {
    pass++;
    lines.push('✓ CCTV 频道项和卫视 Tab 未被误隐藏');
  } else {
    fail++;
    lines.push('✗ CCTV 频道项或卫视 Tab 被误隐藏');
  }

  if (!fail) lines.push('✓ 每个卫视频道均保留为可用官方来源，不因存在地方平台而屏蔽');
  return { pass, fail, lines };
}

/** 央视频单频道网页全屏专项：验证适配器能铺满播放器容器且不接管媒体流。 */
function verifyYangshipinFullscreenAdapter(manifest) {
  const ids = ['cctv', 'satellite'];
  const expected = 'adapters/yangshipin-fullscreen.js';
  const lines = [];
  let pass = 0, fail = 0;
  for (const id of ids) {
    const platform = manifest.platforms.find(p => p.id === id);
    if (platform && platform.webpageFullscreenAdapter === expected) {
      pass++; lines.push(`✓ ${id} 已登记央视频 H5 全屏适配器`);
    } else {
      fail++; lines.push(`✗ ${id} 未登记央视频 H5 全屏适配器`);
    }
  }
  const adapterPath = path.join(ASSETS_DIR, expected);
  if (!fs.existsSync(adapterPath)) {
    lines.push('✗ 央视频 H5 全屏适配器文件不存在');
    fail++;
    return { pass, fail, lines };
  }

  const doc = makeDocument('央视频测试页');
  const html = doc.documentElement, body = doc.body;
  html.tagName = 'HTML'; body.tagName = 'BODY';
  html.children = [body]; body.parentElement = html;
  const shell = makeElement();
  shell.tagName = 'DIV'; shell.className = 'video-js';
  shell.getBoundingClientRect = () => ({ width: 640, height: 360, left: 0, top: 0 });
  shell.parentElement = body; body.children = [shell];
  const middle = makeElement();
  middle.tagName = 'DIV'; middle.className = 'video-inner';
  middle.getBoundingClientRect = () => ({ width: 620, height: 348, left: 0, top: 0 });
  middle.parentElement = shell; shell.children = [middle];
  const video = makeElement();
  video.tagName = 'VIDEO'; video.videoWidth = 1920; video.videoHeight = 1080;
  video.paused = false; video.currentSrc = 'https://media.example.invalid/official-test';
  video.getBoundingClientRect = () => ({ width: 600, height: 337.5, left: 0, top: 0 });
  video.parentElement = middle; middle.children = [video];
  doc.querySelectorAll = sel => String(sel) === 'video' ? [video] : [];
  doc.querySelector = sel => String(sel) === 'video' ? video : null;

  const made = makeSandbox('YangshipinFullscreen', '央视频测试页');
  const win = made.win;
  win.innerWidth = 1280; win.innerHeight = 720; win.scrollTo = function () {};
  win.MutationObserver = function () {
    this.observe = function () {};
    this.disconnect = function () {};
  };
  win.setInterval = function () { return 1; }; win.clearInterval = function () {};
  const ctx = made.sandbox;
  ctx.document = doc; ctx.MutationObserver = win.MutationObserver;
  vm.createContext(ctx);
  try {
    vm.runInContext(fs.readFileSync(adapterPath, 'utf8'), ctx, { filename: expected, timeout: 3000 });
  } catch (e) {
    lines.push(`✗ 央视频 H5 全屏脚本执行异常: ${e.message}`);
    fail++;
    return { pass, fail, lines };
  }
  const checks = [
    [shell.style.getPropertyValue('position') === 'fixed', '播放器容器固定到视口'],
    [shell.style.getPropertyValue('width') === '100vw', '播放器容器宽度铺满视口'],
    [shell.style.getPropertyValue('height') === '100vh', '播放器容器高度铺满视口'],
    [middle.style.getPropertyValue('width') === '100%', '视频中间层宽度跟随容器'],
    [middle.style.getPropertyValue('height') === '100%', '视频中间层高度跟随容器'],
    [video.style.getPropertyValue('width') === '100%', '视频元素宽度跟随容器'],
    [video.style.getPropertyValue('height') === '100%', '视频元素高度跟随容器'],
    [video.style.getPropertyValue('object-fit') === 'contain', '视频保持等比显示'],
  ];
  for (const [ok, label] of checks) {
    if (ok) pass++; else { fail++; lines.push(`✗ ${label}`); }
  }
  const source = fs.readFileSync(adapterPath, 'utf8');
  if (!/\.play\s*\(/.test(source) && !/loadUrl\s*\(/.test(source) &&
      !/fetch\s*\(/.test(source) && !/XMLHttpRequest/.test(source)) {
    pass++; lines.push('✓ 全屏适配脚本仅处理布局，不接管播放或媒体请求');
  } else {
    fail++; lines.push('✗ 全屏适配脚本包含非布局播放/网络操作');
  }
  if (!fail) lines.push('✓ 央视频 H5 播放器容器与视频元素全屏布局检查通过');
  return { pass, fail, lines };
}

/**
 * 央视/卫视清单专项：
 * 央视保留 CCTV-1~17；央视频卫视恢复此前被隐藏的 15 个来源；
 * 天津、重庆按用户要求暂不纳入。切 Tab 后换台仍须同步补点一次。
 */
function verifyThreeTierClassification(manifest) {
  const lines = [];
  let pass = 0, fail = 0;
  const cctv = manifest.platforms.find(p => p.id === 'cctv');
  const sat = manifest.platforms.find(p => p.id === 'satellite');
  if (!cctv || !sat) {
    return { pass: 0, fail: 1, lines: ['✗ 央视/卫视平台配置缺失'] };
  }

  // 1a) 央视频逐频道打开官方 H5 直播页，不再依赖旧版页面 DOM 适配器。
  const yspUrlsValid = cctv.channels.every(c =>
    Array.isArray(c.urls) && c.urls.length === 1 &&
    /^https:\/\/www\.yangshipin\.cn\/tv\/home\?pid=\d+$/.test(c.urls[0])
  );
  if (cctv.playMode === 'webpage' && yspUrlsValid) {
    pass++; lines.push('✓ 央视频保留频道均指向独立官方 H5 直播页（WebView 原站播放）');
  } else {
    fail++; lines.push('✗ 央视频频道未全部配置为官方 H5 直播页');
  }

  // 1) 央视频 CCTV-1~17 + 13 个官方限免数字频道；央视网 tv.cctv.com Flash 页面整体移除。
  const ids = cctv.channels.map(c => c.id);
  const missingCctv = [];
  for (let i = 1; i <= 17; i++) if (!ids.includes('CCTV-' + i)) missingCctv.push('CCTV-' + i);
  const freeNames = ['第一剧场','风云剧场','怀旧剧场','世界地理','风云音乐','兵器科技','风云足球',
    '高尔夫·网球','女性时尚','央视文化精品','央视台球','电视指南','卫生健康'];
  const missingFree = freeNames.filter(n => !ids.some(id => id.endsWith('-' + n)));
  const premiumStart = ids.indexOf('CCTV-世界地理');
  const paidNames = ['世界地理','风云音乐','兵器科技','风云足球','高尔夫·网球','女性时尚','央视文化精品','央视台球','电视指南','卫生健康'];
  const paidStillPresent = paidNames.filter(n => ids.some(id => id.endsWith('-' + n)));
  if (cctv.channels.length === 20 && missingCctv.length === 0 &&
      freeNames.filter(n => !['世界地理','风云音乐','兵器科技','风云足球','高尔夫·网球','女性时尚','央视文化精品','央视台球','电视指南','卫生健康'].includes(n)).every(n => ids.some(id => id.endsWith('-' + n))) &&
      premiumStart === -1 && paidStillPresent.length === 0) {
    pass++; lines.push('✓ 央视仅保留 CCTV-1~17 与前三个数字频道，世界地理及其后付费频道已移除');
  } else {
    fail++; lines.push(`✗ 央视付费频道清理异常: ${cctv.channels.length} 个，仍有 ${paidStillPresent.join(',')}`);
  }
  const cctvWeb = manifest.platforms.find(p => p.id === 'cctv-web');
  const cctvWebUrls = JSON.stringify(manifest.platforms).match(/tv\.cctv\.com\/live\//g) || [];
  if (!cctvWeb && cctvWebUrls.length === 0) {
    pass++; lines.push('✓ 央视网 tv.cctv.com Flash 直播页已从清单整体移除');
  } else {
    fail++; lines.push(`✗ 仍残留央视网平台或 tv.cctv.com 链接: 平台=${!!cctvWeb}, 链接数=${cctvWebUrls.length}`);
  }

  // 2) Keep all listed official satellite sources; omit the two deferred regions.
  const requiredRestored = ['北京卫视','内蒙古卫视','云南卫视','贵州卫视','山东卫视','东南卫视',
    '山西卫视','吉林卫视','黑龙江卫视','海南卫视','湖北卫视','陕西卫视','甘肃卫视','新疆卫视','宁夏卫视'];
  const satNames = sat.channels.map(c => c.name);
  const missingRestored = requiredRestored.filter(n => !satNames.includes(n));
  const deferredPresent = satNames.filter(n => n === '天津卫视' || n === '重庆卫视');
  if (sat.channels.length === 30 && missingRestored.length === 0 && deferredPresent.length === 0) {
    pass++; lines.push('✓ 卫视清单恢复 15 个官方备选来源，且暂不包含天津、重庆');
  } else {
    fail++; lines.push(`✗ 卫视清单异常: ${sat.channels.length} 个，缺失 ${missingRestored.join(',')}，暂缓地区 ${deferredPresent.join(',')}`);
  }

  // 2b) 九个目录收录但暂未登记独立 pid 的卫视频道，恢复继承央视频卫视适配器。
  const restoredNames = ['山西卫视','内蒙古卫视','吉林卫视','云南卫视','西藏卫视','陕西卫视','甘肃卫视','青海卫视','宁夏卫视'];
  const restoredChannels = restoredNames.map(name => sat.channels.find(c => c.name === name));
  const noLocalOverrides = restoredChannels.every(c => c &&
    !c.sourcePlatformId && !c.sourceUrl && !c.sourcePlayMode && !c.sourceMatchHosts);
  const inheritedYangshipin = sat.playMode === 'in-page-switch' &&
    sat.adapter === 'adapters/cctv.js' && sat.namespace === 'TVLive' &&
    restoredChannels.every(c => !c.playMode && !c.urls);
  if (noLocalOverrides && inheritedYangshipin) {
    pass++; lines.push('✓ 九个卫视频道已恢复央视频优先，继承央视频卫视适配器，无地方台来源覆盖');
  } else {
    fail++; lines.push('✗ 九个卫视频道来源恢复异常：仍有地方来源覆盖或未继承央视频卫视适配器');
  }

  // 3) 央视频道不得混入卫视，卫视类不得混入 CCTV
  if (cctv.channels.every(c => /^CCTV-/.test(c.id)) && sat.channels.every(c => /卫视$/.test(c.id))) {
    pass++; lines.push('✓ 央视/卫视两类频道互不混入');
  } else {
    fail++; lines.push('✗ 央视/卫视两类频道混入对方内容');
  }

  // 4) 切 Tab 后同步补点：mock 一个只在 Tab2 可见的卫视项，切一次应直接命中
  const doc = makeDocument('CCTV-1 综合');
  const tabA = makeElement(), tabB = makeElement();
  tabB.clicks = 0;
  tabB.click = function () {
    this.clicks++;
    // 模拟 Vue 重渲染：切到 Tab2 后卫视项才可见（面积从 0 变正常），央视项隐藏
    weishItem.getBoundingClientRect = () => ({ width: 100, height: 60, top: 0, bottom: 60, left: 0, right: 100 });
    cctvItem.getBoundingClientRect = () => ({ width: 0, height: 0, top: 0, bottom: 0, left: 0, right: 0 });
  };
  const listHost = makeElement();
  const cctvItem = makeElement();
  cctvItem.className = 'tv-main-con-r-list-item-imga';
  cctvItem.textContent = 'CCTV-1 综合';
  const weishItem = makeElement();
  weishItem.className = 'tv-main-con-r-list-item-imgb';
  weishItem.textContent = '河北卫视';
  weishItem.clicks = 0;
  weishItem.click = function () { this.clicks++; };
  listHost.children = [cctvItem, weishItem];
  listHost.appendChild = function (c) {
    this.children = this.children.filter(x => x !== c);
    this.children.push(c);
    c.parentElement = this;
    return c;
  };
  // 默认 currentTab()=0：只有 -imga 有面积，-imgb 面积为 0
  cctvItem.getBoundingClientRect = () => ({ width: 100, height: 60, top: 0, bottom: 60, left: 0, right: 100 });
  weishItem.getBoundingClientRect = () => ({ width: 0, height: 0, top: 0, bottom: 0, left: 0, right: 0 });
  doc.querySelectorAll = sel => {
    const s = String(sel);
    if (s === '.tv-main-con-r-tab-img') return [tabA, tabB];
    if (s === 'a,button,li,span,div') return [cctvItem, weishItem];
    return [];
  };
  doc.querySelector = sel => (String(sel) === '.tv-main-con-r-list-left' ? listHost : null);

  const made = makeSandbox(cctv.namespace, 'CCTV-1 综合');
  made.sandbox.document = doc;
  vm.createContext(made.sandbox);
  let loadErr = null;
  try {
    vm.runInContext(fs.readFileSync(path.join(ASSETS_DIR, cctv.adapter), 'utf8'), made.sandbox, {
      filename: cctv.adapter, timeout: 3000,
    });
  } catch (e) { loadErr = e.message; }
  if (loadErr) { fail++; lines.push(`✗ cctv 切Tab测试加载异常: ${loadErr}`); return { pass, fail, lines }; }
  const api = made.win[cctv.namespace];
  let result = null;
  try { result = api.switchTo({ id: '河北卫视', name: '河北卫视', displayName: '河北卫视' }, function () {}); }
  catch (e) { fail++; lines.push(`✗ cctv 切Tab后补点抛异常: ${e.message}`); return { pass, fail, lines }; }
  if (result && (result.via === 'tab-click' || result.via === 'tab-click-id') && weishItem.clicks >= 1 && tabB.clicks === 1) {
    pass++; lines.push('✓ cctv 切到卫视 Tab 后同步补点命中目标频道（宿主单次调用即可换台）');
  } else {
    fail++; lines.push(`✗ cctv 切Tab后未同步补点: result=${JSON.stringify(result)} 卫视点击=${weishItem.clicks} Tab点击=${tabB.clicks}`);
  }

  return { pass, fail, lines };
}


/** Manifest security/completeness check: every published URL must match its broadcaster's declared official hosts. */
function verifyOfficialPlatformUrls(manifest) {
  const lines = [];
  let pass = 0, fail = 0;
  const bad = [];
  for (const platform of manifest.platforms) {
    const hosts = (platform.matchHosts || []).map(h => String(h).toLowerCase().replace(/^www\\./, ''));
    const urls = [platform.homeUrl, ...(platform.channels || []).flatMap(c => c.urls || [])]
      .filter(url => typeof url === 'string' && url.trim());
    if (!hosts.length && urls.length) {
      bad.push(`${platform.id}: no matchHosts declared`);
      continue;
    }
    for (const raw of urls) {
      let host = '';
      try { host = new URL(raw).hostname.toLowerCase().replace(/^www\\./, ''); }
      catch (e) { bad.push(`${platform.id}: invalid URL ${raw}`); continue; }
      const allowed = hosts.some(h => host === h || host.endsWith('.' + h));
      if (!allowed) bad.push(`${platform.id}: ${host} is outside matchHosts`);
    }
  }
  if (manifest.platforms.some(p => p.id === 'example-direct') ||
      JSON.stringify(manifest).includes('https://example.com/live/1')) {
    bad.push('production manifest still contains example.com demo source');
  }
  for (const c of (manifest.platforms.find(p => p.id === 'satellite')?.channels || [])) {
    for (const raw of [c.sourceUrl].filter(Boolean)) {
      let host=''; try { host=new URL(raw).hostname.toLowerCase().replace(/^www\\./,''); } catch(e) { bad.push('satellite: invalid sourceUrl '+raw); continue; }
      const allowed=(c.sourceMatchHosts||[]).some(h=>host===h||host.endsWith('.'+h));
      if(!allowed) bad.push('satellite: '+host+' is outside sourceMatchHosts');
    }
  }
  if (!bad.length) {
    pass++;
    lines.push('✓ 所有平台直播入口都匹配各自声明的官方域名，无 example.com 示例源');
  } else {
    fail += bad.length;
    lines.push(...bad.map(x => '✗ ' + x));
  }
  return { pass, fail, lines };
}

// 频道 pid 必须唯一：从 HTML 相邻文本提取 pid↔频道名会整体错位一格，
// 曾导致限免频道与卫视全部串台。此处防止重复 pid 再次混入。
function verifyUniqueChannelPids(manifest) {
  const lines = [];
  const seen = new Map();
  const dup = [];
  for (const platform of manifest.platforms) {
    for (const channel of platform.channels || []) {
      for (const url of channel.urls || []) {
        const m = String(url).match(/[?&]pid=(\d+)/);
        if (!m) continue;
        const pid = m[1];
        const key = `${platform.id}/${channel.name}`;
        if (seen.has(pid)) dup.push(`${pid}: ${seen.get(pid)} 与 ${key}`);
        else seen.set(pid, key);
      }
    }
  }
  if (!dup.length) {
    return { pass: 1, fail: 0, lines: [`✓ ${seen.size} 个央视频频道 pid 全部唯一（防串台）`] };
  }
  return { pass: 0, fail: dup.length, lines: dup.map(x => '✗ 频道 pid 重复: ' + x) };
}

function run() {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  const platforms = manifest.platforms.filter(p => p.playMode === 'in-page-switch');
  const TEST_NAME = '测试频道';
  let pass = 0, fail = 0;

  console.log(`适配器契约冒烟测试：${platforms.length} 个 in-page-switch 平台\n`);

  for (const p of platforms) {
    const adapterPath = path.join(ASSETS_DIR, p.adapter);
    const ns = p.namespace;
    if (!fs.existsSync(adapterPath)) {
      console.log(`✗ ${p.id.padEnd(10)} adapter 文件不存在: ${p.adapter}`);
      fail++; continue;
    }
    const { win, doc, sandbox } = makeSandbox(ns, TEST_NAME);
    let loadErr = null;
    try {
      vm.createContext(sandbox);
      vm.runInContext(fs.readFileSync(adapterPath, 'utf8'), sandbox, { filename: p.adapter, timeout: 3000 });
    } catch (e) {
      loadErr = e.message;
    }
    if (loadErr) {
      console.log(`✗ ${p.id.padEnd(10)} 加载即抛异常: ${loadErr}`);
      fail++; continue;
    }

    const obj = win[ns];
    if (!obj) {
      console.log(`✗ ${p.id.padEnd(10)} 未定义 window.${ns}`);
      fail++; continue;
    }
    const legacy = LEGACY_NS.has(ns);
    let required = legacy ? REQUIRED_LEGACY : REQUIRED;
    if (LEGACY_OPTIONAL_ERROR.has(ns)) required = required.filter(k => k !== 'lastError');
    const missing = required.filter(k => !(k in obj));
    const optional = OPTIONAL.filter(k => (k in obj));
    if (missing.length) {
      console.log(`✗ ${p.id.padEnd(10)} 契约方法缺失: ${missing.join(', ')}`);
      fail++; continue;
    }

    // 按宿主真实方式调用：所有平台一律传 {name,id,displayName} 对象 + callback
    const callErrors = [];
    try { obj.setMode && obj.setMode('tv'); } catch (e) { callErrors.push('setMode:' + e.message); }
    try { obj.mute && obj.mute(true); } catch (e) { callErrors.push('mute(true):' + e.message); }
    try { obj.mute && obj.mute(false); } catch (e) { callErrors.push('mute(false):' + e.message); }
    const clickedBefore = doc._testItem ? doc._testItem.clicked : 0;
    try {
      obj.switchTo(
        { id: TEST_NAME, name: TEST_NAME, displayName: TEST_NAME, stationId: TEST_NAME },
        function () {}
      );
    } catch (e) { callErrors.push('switchTo:' + e.message); }
    try { obj.rescan && obj.rescan(); } catch (e) { callErrors.push('rescan:' + e.message); }

    if (callErrors.length) {
      console.log(`✗ ${p.id.padEnd(10)} 调用抛异常: ${callErrors.join(' | ')}`);
      fail++; continue;
    }

    // legacy 三脚本必须证明：宿主对象参数已被归一化成频道名并真的点中了频道
    if (legacy) {
      const clicked = doc._testItem ? doc._testItem.clicked - clickedBefore : 0;
      if (!clicked) {
        console.log(`✗ ${p.id.padEnd(10)} 对象参数未触发频道点击（签名兼容失败）`);
        fail++; continue;
      }
    }

    const tag = legacy ? 'v4.3原生接口(对象参数已验证)' : '统一契约';
    console.log(`✓ ${p.id.padEnd(10)} ns=${ns.padEnd(9)} [${tag}] [${optional.join(',') || '无可选方法'}]`);
    pass++;
  }

  const snrtv = verifySnrtvChannels(manifest);
  snrtv.lines.forEach(line => console.log(line));
  pass += snrtv.pass;
  fail += snrtv.fail;

  const yntv = verifyYntvFullscreen(manifest);
  yntv.lines.forEach(line => console.log(line));
  pass += yntv.pass;
  fail += yntv.fail;

  const cctv = verifyCctvSatelliteAvailability(manifest);
  cctv.lines.forEach(line => console.log(line));
  pass += cctv.pass;
  fail += cctv.fail;

  const tvfs = verifyTvFullscreenAdapters(manifest);
  tvfs.lines.forEach(line => console.log(line));
  pass += tvfs.pass;
  fail += tvfs.fail;

  const yangshipinFullscreen = verifyYangshipinFullscreenAdapter(manifest);
  yangshipinFullscreen.lines.forEach(line => console.log(line));
  pass += yangshipinFullscreen.pass;
  fail += yangshipinFullscreen.fail;

  const provinceDirect = verifyProvinceDirectUrlAdapters(manifest);
  provinceDirect.lines.forEach(line => console.log(line));
  pass += provinceDirect.pass;
  fail += provinceDirect.fail;

  const direct = verifyDirectUrlOverlayHiding(manifest);
  direct.lines.forEach(line => console.log(line));
  pass += direct.pass;
  fail += direct.fail;

  const tiers = verifyThreeTierClassification(manifest);
  tiers.lines.forEach(line => console.log(line));
  pass += tiers.pass;
  fail += tiers.fail;

  const officialUrls = verifyOfficialPlatformUrls(manifest);
  officialUrls.lines.forEach(line => console.log(line));
  pass += officialUrls.pass;
  fail += officialUrls.fail;

  const pids = verifyUniqueChannelPids(manifest);
  pids.lines.forEach(line => console.log(line));
  pass += pids.pass;
  fail += pids.fail;

  // 回归检查：首页按键兜底分发与网页全屏窗口级挂载。
  const playbackSource = fs.readFileSync(path.join(ROOT, 'app/src/main/java/tv/livehub/app/player/PlaybackSurface.kt'), 'utf8');
  const mainActivityForKeyCheck = fs.readFileSync(path.join(ROOT, 'app/src/main/java/tv/livehub/app/MainActivity.kt'), 'utf8');
  if (mainActivityForKeyCheck.includes('onKey?.invoke(keyCode) ?: dispatchHome(keyCode)')) {
    pass++; console.log('✓ 首页遥控器有直接兜底分发路径');
  } else {
    fail++; console.log('✗ 首页遥控器缺少直接兜底分发路径');
  }
  if (playbackSource.includes('windowRoot') && playbackSource.includes('root.addView(fullscreenLayer') &&
      playbackSource.includes('mountFullscreenView(pending)')) {
    pass++; console.log('✓ 网页全屏层挂载到窗口根视图并处理待挂载画面');
  } else {
    fail++; console.log('✗ 网页全屏层未配置窗口级挂载');
  }

  // 遥控器全局按键归一化：部分电视盒子把实体上下键报告为 Android PageUp/PageDown (92/93)。
  if (mainActivityForKeyCheck.includes('KeyEvent.KEYCODE_PAGE_UP -> KeyEvent.KEYCODE_DPAD_UP') &&
      mainActivityForKeyCheck.includes('KeyEvent.KEYCODE_PAGE_DOWN -> KeyEvent.KEYCODE_DPAD_DOWN') &&
      mainActivityForKeyCheck.includes('normalizeRemoteKey(event.keyCode)')) {
    pass++; console.log('✓ Activity 入口统一将实体遥控器 92/93 映射为上下键，覆盖直播、频道列表及首页');
  } else {
    fail++; console.log('✗ 遥控器 92/93 未在 Activity 入口统一映射');
  }
  if (mainActivityForKeyCheck.includes('drawerColumnIndex = (drawerColumnIndex + delta).coerceIn(0, 1)') &&
      mainActivityForKeyCheck.includes('KeyEvent.KEYCODE_DPAD_UP -> { moveDrawerFocus(-1); true }') &&
      mainActivityForKeyCheck.includes('KeyEvent.KEYCODE_DPAD_DOWN -> { moveDrawerFocus(1); true }')) {
    pass++; console.log('✓ 频道列表两列均有上下移动逻辑，焦点范围与两列布局一致');
  } else {
    fail++; console.log('✗ 频道列表上下移动或两列焦点范围异常');
  }
  if (mainActivityForKeyCheck.includes('.fillMaxWidth(0.38f)') &&
      !mainActivityForKeyCheck.includes('Modifier.fillMaxSize().background(Color(0x99000000)).zIndex(5f)') &&
      !mainActivityForKeyCheck.includes('// 3. 官方节目单栏')) {
    pass++; console.log('✓ 频道列表限制在左侧 38%，移除全屏遮罩和第三列节目单');
  } else {
    fail++; console.log('✗ 频道列表仍占用全屏或保留第三列');
  }

  // 统一透明控制层回归：按键在 Activity 窗口层先处理，网页播放器仍保留触摸/全屏能力。
  const dispatchStart = mainActivityForKeyCheck.indexOf('override fun dispatchKeyEvent(event: KeyEvent)');
  const dispatchSuper = mainActivityForKeyCheck.indexOf('return super.dispatchKeyEvent(event)', dispatchStart);
  const dispatchControl = mainActivityForKeyCheck.indexOf('remoteController.dispatch(routedKeyCode)', dispatchStart);
  if (dispatchStart >= 0 && dispatchControl > dispatchStart && dispatchSuper > dispatchControl &&
      mainActivityForKeyCheck.includes('private class LiveControlLayer')) {
    pass++; console.log('✓ Android 窗口级透明控制层先接管遥控器，未创建遮挡网页的透明 View');
  } else {
    fail++; console.log('✗ Android 窗口级统一控制层接管顺序或类定义异常');
  }
  if (playbackSource.includes('isFocusable = false') &&
      playbackSource.includes('isFocusableInTouchMode = false') &&
      playbackSource.includes('root.addView(fullscreenLayer') &&
      playbackSource.includes('onShowCustomView') &&
      playbackSource.includes('onHideCustomView')) {
    pass++; console.log('✓ 官网播放器保持原生交互，网页全屏由 WebChromeClient 与窗口层协同');
  } else {
    fail++; console.log('✗ 官网原生播放器/全屏协同条件不完整');
  }
  const nmtvPlatform = JSON.parse(fs.readFileSync(MANIFEST, 'utf8')).platforms.find(p => p.id === 'nmtv');
  const playbackSurfaceForNmtv = fs.readFileSync(path.join(ROOT, 'app/src/main/java/tv/livehub/app/player/PlaybackSurface.kt'), 'utf8');
  if (playbackSurfaceForNmtv.includes('channel.namespace == "NMLive"') &&
      playbackSurfaceForNmtv.includes('"switchToRetry"') &&
      playbackSurfaceForNmtv.includes('__TVLiveLastSwitchResult')) {
    pass++; console.log('✓ 内蒙古频道切换等待官网频道列表就绪，并记录实际切换结果');
  } else {
    fail++; console.log('✗ 内蒙古频道切换缺少延迟重试或结果记录');
  }
  if (nmtvPlatform && nmtvPlatform.playMode === 'in-page-switch' &&
      nmtvPlatform.adapter === 'adapters/nmtv.js' &&
      nmtvPlatform.homeUrl === 'https://www.nmtv.cn/liveTv') {
    pass++; console.log('✓ 内蒙古试点继续使用官网 Video.js 播放器及原站频道页，不切换到 Media3');
  } else {
    fail++; console.log('✗ 内蒙古试点未保留官网原生播放器入口');
  }

  // 央视频卫视频道与内蒙古一样，频道列表由网页异步渲染，宿主必须调用 switchToRetry。
  if (playbackSurfaceForNmtv.includes('channel.namespace == "NMLive" || channel.namespace == "TVLive"') &&
      playbackSurfaceForNmtv.includes('val switchMethod = if') &&
      playbackSurfaceForNmtv.includes('"switchToRetry"')) {
    pass++; console.log('✓ 央视频卫视与内蒙古适配器均等待频道列表渲染后再切台');
  } else {
    fail++; console.log('✗ 央视频卫视未启用频道列表延迟重试');
  }

  // 所有播放模式必须遮住网页直到真实视频首帧，不能把网页加载完成当作播放就绪。
  if (mainActivityForKeyCheck.includes('val waitingForSurface = !firstFrame') &&
      !mainActivityForKeyCheck.includes('val waitingForSurface = if (selectedChannel.playMode == "webpage")') &&
      mainActivityForKeyCheck.includes('if (!firstFrame && playbackError == null) noContentHint = true')) {
    pass++; console.log('✓ 所有直播模式均等待视频首帧，超时仍保留等待提示');
  } else {
    fail++; console.log('✗ 网页模式仍可能在视频首帧前露出网页内容');
  }

  // 启动流程回归：当前测试版本直接进入直播页，返回键不再导航回首页。
  if (mainActivityForKeyCheck.includes('else -> exitConfirmOpen = true') &&
      mainActivityForKeyCheck.includes('BackHandler(onBack = handleBack)') &&
      mainActivityForKeyCheck.includes('KeyEvent.KEYCODE_BACK -> { handleBack(); true }')) {
    pass++; console.log('✓ 直播页返回键进入退出确认，先关闭频道列表/设置');
  } else {
    fail++; console.log('✗ 直播页返回键处理不符合临时跳过首页方案');
  }

  // 直播遥控器回归：网页播放模式和原生播放模式都必须覆盖常见遥控器换台键；不显示底部常驻提示。
  const channelKeyChecks = [
    'KeyEvent.KEYCODE_PAGE_UP, KeyEvent.KEYCODE_MEDIA_PREVIOUS -> { switchChannel(-1); true }',
    'KeyEvent.KEYCODE_PAGE_DOWN, KeyEvent.KEYCODE_MEDIA_NEXT -> { switchChannel(1); true }'
  ];
  if (channelKeyChecks.every(x => mainActivityForKeyCheck.includes(x))) {
    pass++; console.log('✓ 直播页支持方向键、频道键、翻页键和媒体上一首/下一首换台');
  } else {
    fail++; console.log('✗ 直播页缺少完整的遥控器换台键映射');
  }
  if (!mainActivityForKeyCheck.includes('方向键/确定：官网操作') &&
      !mainActivityForKeyCheck.includes('↑↓ 换台    OK/← 频道列表')) {
    pass++; console.log('✓ 直播画面不再显示底部常驻操作提示');
  } else {
    fail++; console.log('✗ 直播画面仍残留底部常驻操作提示');
  }

  // 首页版本标识须与 build.gradle.kts 版本名一致，且显示平台/频道数供真机确认新包。
  const gradle = fs.readFileSync(path.join(ROOT, 'app/build.gradle.kts'), 'utf8');
  const versionName = (gradle.match(/versionName\s*=\s*"([^"]+)"/) || [])[1] || '';
  const mainActivity = fs.readFileSync(path.join(ROOT, 'app/src/main/java/tv/livehub/app/MainActivity.kt'), 'utf8');
  const labelMatch = mainActivity.match(/APP_VERSION_LABEL\s*=\s*"([^"]+)"/);
  const homeLabel = labelMatch ? labelMatch[1] : '';
  const hasCounts = mainActivity.includes('个平台') && mainActivity.includes('个频道');
  if (versionName && homeLabel === 'v' + versionName && hasCounts) {
    pass++; console.log('✓ 首页版本标识与 gradle 版本一致，且显示平台/频道数');
  } else {
    fail++; console.log(`✗ 首页标识异常: gradle=${versionName}, 首页=${homeLabel}, 计数标识=${hasCounts}`);
  }

  console.log(`\n结果：通过 ${pass} / 失败 ${fail}`);
  process.exit(fail ? 1 : 0);
}

run();
