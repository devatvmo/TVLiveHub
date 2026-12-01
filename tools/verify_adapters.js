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
    style: {},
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

function makeDocument() {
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
  return doc;
}

function makeSandbox(namespace) {
  const doc = makeDocument();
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

function run() {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  const platforms = manifest.platforms.filter(p => p.playMode === 'in-page-switch');
  let pass = 0, fail = 0;

  console.log(`适配器契约冒烟测试：${platforms.length} 个 in-page-switch 平台\n`);

  for (const p of platforms) {
    const adapterPath = path.join(ASSETS_DIR, p.adapter);
    const ns = p.namespace;
    if (!fs.existsSync(adapterPath)) {
      console.log(`✗ ${p.id.padEnd(10)} adapter 文件不存在: ${p.adapter}`);
      fail++; continue;
    }
    const { win, sandbox } = makeSandbox(ns);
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

    // 真实调用一遍，抓立即异常
    const callErrors = [];
    try { obj.setMode && obj.setMode('tv'); } catch (e) { callErrors.push('setMode:' + e.message); }
    try { obj.mute && obj.mute(true); } catch (e) { callErrors.push('mute(true):' + e.message); }
    try { obj.mute && obj.mute(false); } catch (e) { callErrors.push('mute(false):' + e.message); }
    try {
      if (legacy) {
        // v4.3 原始签名：cctv 用 (sid,name,displayName)，btime/nmtv 用 (name,cb)
        obj.switchTo('测试频道', function () {});
      } else {
        obj.switchTo({ id: p.id, name: '测试频道', displayName: '测试频道' }, function () {});
      }
    } catch (e) { callErrors.push('switchTo:' + e.message); }
    try { obj.rescan && obj.rescan(); } catch (e) { callErrors.push('rescan:' + e.message); }

    if (callErrors.length) {
      console.log(`✗ ${p.id.padEnd(10)} 调用抛异常: ${callErrors.join(' | ')}`);
      fail++; continue;
    }

    const tag = legacy ? 'v4.3原生接口' : '统一契约';
    console.log(`✓ ${p.id.padEnd(10)} ns=${ns.padEnd(9)} [${tag}] [${optional.join(',') || '无可选方法'}]`);
    pass++;
  }

  console.log(`\n结果：通过 ${pass} / 失败 ${fail}`);
  process.exit(fail ? 1 : 0);
}

run();
