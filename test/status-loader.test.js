'use strict';

/**
 * 统一接入脚本（public/assets/js/beacon.js）的调度行为回归：
 * beacon 只做调度（状态灯交给独立的 status-widget.js），验证按页面元素装配模块、开关、属性透传与旧名兼容。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const LOADER = fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'js', 'beacon.js'), 'utf8');

class El {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attrs = {};
    this.src = '';
    this.style = {};
    this.textContent = '';
    this.className = '';
    this.href = '';
    this.target = '';
    this.rel = '';
    this.title = '';
  }
  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  insertBefore(child, ref) {
    child.parentNode = this;
    const idx = this.children.indexOf(ref);
    if (idx === -1) this.children.push(child);
    else this.children.splice(idx, 0, child);
    return child;
  }
  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx !== -1) this.children.splice(idx, 1);
    child.parentNode = null;
    return child;
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value);
    if (name === 'src') this.src = String(value);
  }
  getAttribute(name) {
    return name in this.attrs ? this.attrs[name] : null;
  }
  hasAttribute(name) {
    return name in this.attrs;
  }
}

const OK = {
  level: 'ok',
  text: '所有业务正常',
  tooltip: '所有业务正常 · 更新于 13:28',
  href: 'https://status.example.com/',
  refreshInterval: 60,
  down: 0,
};

function makeEnv(opts = {}) {
  const { attrs = {}, inHead = false, readyState = 'complete', hooks = {}, existing = {}, src, noCurrentScript = false, preWin = {} } = opts;
  const head = new El('head');
  const body = new El('body');
  const footer = new El('footer');
  body.appendChild(footer);

  const script = new El('script');
  script.src = src || 'https://status.example.com/beacon.js';
  for (const [k, v] of Object.entries(attrs)) script.setAttribute(k, v);
  if (inHead) head.appendChild(script);
  else footer.appendChild(script);

  const listeners = {};
  const document = {
    currentScript: noCurrentScript ? null : script,
    readyState,
    hidden: false,
    head,
    body,
    documentElement: new El('html'),
    createElement: (tag) => new El(tag),
    getElementsByTagName: () => [script],
    addEventListener: (ev, fn) => {
      (listeners[ev] = listeners[ev] || []).push(fn);
    },
    querySelector: (sel) => {
      if (sel === 'script[src*="/t.js"], script[src*="/traffic.js"]') return existing.trafficScript || null;
      if (sel === 'footer') return footer;
      if (sel in hooks) return hooks[sel];
      return null;
    },
  };

  const fetched = [];
  const timers = [];
  let seq = 0;
  const winObj = Object.assign({}, preWin);
  const sandbox = {
    window: winObj,
    document,
    location: { origin: 'https://blog.example.com', href: 'https://blog.example.com/' },
    URL,
    console,
    fetch: (url) => {
      fetched.push(String(url));
      return Promise.resolve({ ok: true, json: () => Promise.resolve(OK) });
    },
    setTimeout: (fn, ms) => {
      seq += 1;
      timers.push({ id: seq, fn, ms });
      return seq;
    },
    clearTimeout: () => {},
  };
  winObj.window = winObj;
  vm.runInNewContext(LOADER, sandbox, { filename: 'beacon.js' });

  const fire = (ev) => (listeners[ev] || []).slice().forEach((fn) => fn());
  const modules = () => head.children.filter((c) => c.tagName === 'SCRIPT' && c.getAttribute('data-beacon-module'));
  const mod = (key) => modules().find((s) => s.getAttribute('data-beacon-module') === key) || null;
  const anchors = () => footer.children.filter((c) => c.className === 'bm-status');
  const flush = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  };
  return { head, body, footer, script, modules, mod, anchors, fetched, fire, listeners, windowObj: winObj, document, flush };
}

test('默认：加载状态灯模块 /status-widget.js（不内联渲染），并装配 engage / traffic', () => {
  const env = makeEnv();
  const status = env.mod('status');
  assert.ok(status, '应加载 status 模块');
  assert.equal(status.src, 'https://status.example.com/status-widget.js');
  assert.equal(status.getAttribute('data-server'), 'https://status.example.com');
  assert.equal(env.anchors().length, 0, 'beacon 自身不再渲染状态灯');

  const engage = env.mod('engage');
  const traffic = env.mod('traffic');
  assert.ok(engage && traffic, 'engage 与 traffic 都应加载');
  assert.equal(engage.src, 'https://status.example.com/e.js');
  assert.equal(engage.getAttribute('data-no-traffic'), '1');
  assert.equal(traffic.src, 'https://status.example.com/t.js');
  assert.equal(env.windowObj.Beacon.server, 'https://status.example.com');
  assert.equal(env.windowObj.Status, env.windowObj.Beacon);
});

test('页面已单独引入 status-widget.js 时不重复加载状态灯模块', () => {
  const env = makeEnv({ preWin: { StatusWidget: { version: '1.0.0' } } });
  assert.equal(env.mod('status'), null);
  assert.ok(env.mod('engage') && env.mod('traffic'));
});

test('开关：data-no-status / data-no-engage / data-no-traffic 可分别关闭', () => {
  const none = makeEnv({ attrs: { 'data-no-status': '', 'data-no-engage': '', 'data-no-traffic': '' } });
  assert.equal(none.modules().length, 0);
  assert.equal(none.footer.children.some((c) => c.className === 'bm-status'), false);
  assert.ok(none.windowObj.Beacon);

  const noStatus = makeEnv({ attrs: { 'data-no-status': '' } });
  assert.equal(noStatus.mod('status'), null);
  assert.ok(noStatus.mod('engage') && noStatus.mod('traffic'));

  const noTraffic = makeEnv({ attrs: { 'data-no-traffic': '' } });
  assert.equal(noTraffic.mod('traffic'), null);
  assert.ok(noTraffic.mod('engage') && noTraffic.mod('status'));
});

test('关掉 engage 后，友链/朋友圈/申请由入口按页面元素按需加载', () => {
  const env = makeEnv({
    attrs: { 'data-no-engage': '' },
    hooks: {
      '[data-friends]': new El('div'),
      '[data-moments],[data-fcircle],#fcircle,.fcircle': new El('div'),
    },
  });
  assert.equal(env.mod('engage'), null);
  assert.ok(env.mod('friends'));
  assert.ok(env.mod('moments'));
  assert.equal(env.mod('apply'), null);
  assert.ok(env.mod('status'));
});

test('页面已有 t.js / __bmTraffic 时不重复加载流量', () => {
  const env = makeEnv({ existing: { trafficScript: new El('script') } });
  assert.equal(env.mod('traffic'), null);
  assert.ok(env.mod('engage') && env.mod('status'));
});

test('属性透传：状态灯参数透传给 status-widget.js，流量参数透传给 t.js', () => {
  const env = makeEnv({
    attrs: {
      'data-monitor': '2',
      'data-size': '13',
      'data-href': 'https://blog.example.com/status',
      'data-target': 'self',
      'data-text-ok': '全站正常',
      'data-text-down': '{n} 项异常',
      'data-traffic-results': '.search-result',
    },
  });
  const status = env.mod('status');
  assert.equal(status.getAttribute('data-monitor'), '2');
  assert.equal(status.getAttribute('data-size'), '13');
  assert.equal(status.getAttribute('data-href'), 'https://blog.example.com/status');
  assert.equal(status.getAttribute('data-target'), 'self');
  assert.equal(status.getAttribute('data-text-ok'), '全站正常');
  assert.equal(status.getAttribute('data-text-down'), '{n} 项异常');
  assert.equal(env.mod('traffic').getAttribute('data-results-selector'), '.search-result');
});

test('旧名兼容：脚本 src 为 /status.js 等旧入口且 currentScript 缺失时仍能识别自身', () => {
  for (const src of [
    'https://status.example.com/status.js',
    'https://status.example.com/s.js',
    'https://status.example.com/api/status.js',
    'https://status.example.com/b.js',
    'https://status.example.com/api/beacon.js',
  ]) {
    const env = makeEnv({ src, noCurrentScript: true });
    assert.ok(env.mod('status'), src);
    assert.ok(env.mod('engage') && env.mod('traffic'), src);
  }
});

test('脚本在 head 且页面未就绪：等 DOMContentLoaded 再渲染与装配', async () => {
  const env = makeEnv({ inHead: true, readyState: 'loading' });
  assert.equal(env.modules().length, 0);
  assert.equal((env.listeners.DOMContentLoaded || []).length, 1);

  env.fire('DOMContentLoaded');
  await env.flush();
  assert.ok(env.mod('status'), 'DOM 就绪后应加载状态灯模块');
  assert.ok(env.mod('engage') && env.mod('traffic'));
});

test('重复引入不重复初始化', () => {
  const env = makeEnv();
  const before = env.modules().length;
  const runtime = vm.runInNewContext(LOADER, {
    window: env.windowObj,
    document: env.document,
    location: { origin: 'https://blog.example.com' },
    URL,
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve(OK) }),
    setTimeout: () => 1,
    clearTimeout: () => {},
  });
  assert.equal(runtime, undefined);
  assert.equal(env.modules().length, before);
});
