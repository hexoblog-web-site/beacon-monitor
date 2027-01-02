'use strict';

/**
 * 独立状态灯渲染器（public/assets/js/status-widget.js）的行为回归：
 * 用最小 DOM 桩在 vm 里执行真实脚本，覆盖展示契约（level/text/tooltip/href/refreshInterval）、
 * 插入位置、失败兜底、退避轮询、可见性暂停与 data-* 参数。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const WIDGET = fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'js', 'status-widget.js'), 'utf8');

class El {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attrs = {};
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

  contains(node) {
    return node === this || this.children.some((c) => c.contains(node));
  }

  setAttribute(name, value) {
    this.attrs[name] = String(value);
  }

  getAttribute(name) {
    return name in this.attrs ? this.attrs[name] : null;
  }

  hasAttribute(name) {
    return name in this.attrs;
  }

  matches(sel) {
    if (sel.startsWith('.')) return this.className.split(/\s+/).includes(sel.slice(1));
    if (sel === '[data-beacon-status]') return 'data-beacon-status' in this.attrs;
    return this.tagName === sel.toUpperCase();
  }

  querySelector(sel) {
    for (const child of this.children) {
      if (child.matches(sel)) return child;
      const found = child.querySelector(sel);
      if (found) return found;
    }
    return null;
  }

  get classList() {
    const self = this;
    return {
      add(cls) {
        const set = new Set(self.className.split(/\s+/).filter(Boolean));
        set.add(cls);
        self.className = [...set].join(' ');
      },
    };
  }
}

const OK = {
  apiVersion: 1,
  total: 3,
  up: 3,
  down: 0,
  slow: 0,
  state: 'ok',
  level: 'ok',
  text: '所有业务正常',
  tooltip: '所有业务正常 · 更新于 13:28',
  href: 'https://status.example.com/',
  refreshInterval: 60,
  title: '站点服务状态',
  updatedAt: 1,
};

function makeEnv(opts = {}) {
  const { attrs = {}, data = OK, fail = false, inHead = false, readyState = 'complete', host = null, beaconInFooter = false } = opts;

  const head = new El('head');
  const body = new El('body');
  const footer = new El('footer');
  body.appendChild(footer);

  const script = new El('script');
  script.src = 'https://status.example.com/status-widget.js';
  for (const [k, v] of Object.entries(attrs)) script.setAttribute(k, v);
  if (inHead) head.appendChild(script);
  else footer.appendChild(script);

  let beaconScript = null;
  if (beaconInFooter) {
    beaconScript = new El('script');
    beaconScript.src = 'https://status.example.com/beacon.js';
    footer.appendChild(beaconScript);
  }

  const listeners = {};
  const document = {
    currentScript: script,
    readyState,
    hidden: false,
    head,
    body,
    documentElement: new El('html'),
    createElement: (tag) => new El(tag),
    getElementsByTagName: () => (beaconScript ? [beaconScript, script] : [script]),
    addEventListener: (ev, fn) => {
      (listeners[ev] = listeners[ev] || []).push(fn);
    },
    querySelector: (sel) => {
      if (sel === '[data-beacon-status]') return host;
      if (sel === 'footer') return footer;
      return null;
    },
  };

  const state = { fail, data };
  const fetched = [];
  const win = {
    fetch: (url) => {
      fetched.push(String(url));
      if (state.fail) return Promise.reject(new Error('network down'));
      return Promise.resolve({ ok: true, json: () => Promise.resolve(state.data) });
    },
  };
  win.window = win;

  const timers = [];
  let timerSeq = 0;
  const sandbox = {
    window: win,
    document,
    location: { href: 'https://blog.example.com/post/1' },
    URL,
    fetch: win.fetch,
    setTimeout: (fn, ms) => {
      timerSeq += 1;
      timers.push({ id: timerSeq, fn, ms, cleared: false });
      return timerSeq;
    },
    clearTimeout: (id) => {
      const t = timers.find((x) => x.id === id);
      if (t) t.cleared = true;
    },
  };

  vm.runInNewContext(WIDGET, sandbox, { filename: 'status-widget.js' });

  // 等 Promise 链跑完（fetch → json → apply / catch）
  const flush = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  };
  const fire = (ev) => (listeners[ev] || []).slice().forEach((fn) => fn());
  const activeTimer = () => timers.filter((t) => !t.cleared).slice(-1)[0] || null;
  const fireTimer = async () => {
    const t = activeTimer();
    assert.ok(t, '应有待触发的定时器');
    t.cleared = true;
    t.fn();
    await flush();
  };

  return { head, footer, script, beaconScript, listeners, timers, fetched, flush, fire, activeTimer, fireTimer, state, document };
}

test('粘贴在页脚：在脚本位置插入状态灯，先「正在检测」再按接口契约渲染', async () => {
  const env = makeEnv();
  const anchor = env.footer.children[0];
  assert.equal(anchor.tagName, 'A');
  assert.equal(anchor.className, 'bm-status');
  assert.equal(anchor.href, 'https://status.example.com/');
  assert.equal(anchor.target, '_blank');
  assert.equal(anchor.querySelector('.bm-text').textContent, '正在检测');
  assert.equal(anchor.querySelector('.bm-dot').style.background, '#c2c7ce');

  await env.flush();
  assert.equal(env.fetched[0], 'https://status.example.com/api/summary.json');
  assert.equal(anchor.querySelector('.bm-text').textContent, '所有业务正常');
  assert.equal(anchor.querySelector('.bm-dot').style.background, '#22c55e');
  assert.equal(anchor.title, '所有业务正常 · 更新于 13:28');
  assert.equal(anchor.href, 'https://status.example.com/');
  // 轮询间隔由接口的 refreshInterval 决定
  assert.equal(env.activeTimer().ms, 60000);
});

test('样式表用 !important 压住主题的 a / :hover 规则', () => {
  const env = makeEnv();
  const style = env.head.children.find((c) => c.tagName === 'STYLE');
  assert.ok(style, '应注入样式表');
  assert.match(style.textContent, /\.bm-status\{[^}]*text-decoration:none!important/);
  assert.match(style.textContent, /\.bm-status:hover[^{]*\{[^}]*text-decoration:none!important/);
  assert.match(style.textContent, /\.bm-status::before,\.bm-status::after\{content:none!important/);
});

test('data-size / data-text-ok / data-href / data-target="self" 生效', async () => {
  const env = makeEnv({
    attrs: {
      'data-size': '14',
      'data-text-ok': '全站运行正常',
      'data-href': 'https://blog.example.com/status',
      'data-target': 'self',
    },
  });
  const anchor = env.footer.children[0];
  assert.equal(anchor.href, 'https://blog.example.com/status');
  assert.equal(anchor.target, '');
  const style = env.head.children.find((c) => c.tagName === 'STYLE');
  assert.match(style.textContent, /font-size:14px!important/);

  await env.flush();
  assert.equal(anchor.querySelector('.bm-text').textContent, '全站运行正常');
  // 显式 data-href 不被接口 href 覆盖
  assert.equal(anchor.href, 'https://blog.example.com/status');
});

test('data-size 越界回退 12px', () => {
  const env = makeEnv({ attrs: { 'data-size': '40' } });
  const style = env.head.children.find((c) => c.tagName === 'STYLE');
  assert.match(style.textContent, /font-size:12px!important/);
});

test('level 驱动颜色：warn / danger / maintenance / unknown', async () => {
  const cases = [
    ['warn', '#f59e0b', '部分服务较慢'],
    ['danger', '#ef4444', '1 项服务异常'],
    ['maintenance', '#3b82f6', '计划维护中'],
    ['unknown', '#c2c7ce', '状态未知'],
  ];
  for (const [level, color, text] of cases) {
    const env = makeEnv({ data: { ...OK, level, text, tooltip: text + ' · 更新于 13:28' } });
    await env.flush();
    assert.equal(env.footer.querySelector('.bm-text').textContent, text);
    assert.equal(env.footer.querySelector('.bm-dot').style.background, color, level);
  }
});

test('旧接口（只有 state）仍可回退映射 level', async () => {
  const down = makeEnv({ data: { state: 'down', text: '1 项服务异常', down: 1 } });
  await down.flush();
  assert.equal(down.footer.querySelector('.bm-dot').style.background, '#ef4444');

  const slow = makeEnv({ data: { state: 'slow', text: '部分服务较慢' } });
  await slow.flush();
  assert.equal(slow.footer.querySelector('.bm-dot').style.background, '#f59e0b');
});

test('首次请求失败：退成「状态未知」，不会一直停在「正在检测」', async () => {
  const env = makeEnv({ fail: true });
  await env.flush();
  const anchor = env.footer.children[0];
  assert.equal(anchor.querySelector('.bm-text').textContent, '状态未知');
  assert.equal(anchor.title, '状态未知');
  assert.equal(anchor.querySelector('.bm-dot').style.background, '#c2c7ce');
});

test('已有结果后失败：保留上一次结果，并指数退避（60→120→240 秒）', async () => {
  const env = makeEnv();
  await env.flush();
  const anchor = env.footer.children[0];
  assert.equal(anchor.querySelector('.bm-text').textContent, '所有业务正常');
  assert.equal(env.activeTimer().ms, 60000);

  env.state.fail = true;
  await env.fireTimer();
  assert.equal(anchor.querySelector('.bm-text').textContent, '所有业务正常');
  assert.equal(anchor.title, '所有业务正常 · 更新于 13:28');
  assert.equal(env.activeTimer().ms, 60000, '第一次失败按原间隔重试');

  await env.fireTimer();
  assert.equal(env.activeTimer().ms, 120000, '连续失败开始指数退避');

  await env.fireTimer();
  assert.equal(env.activeTimer().ms, 240000);

  // 恢复后重置退避
  env.state.fail = false;
  await env.fireTimer();
  assert.equal(env.activeTimer().ms, 60000);
});

test('refreshInterval 由接口决定：120 秒 → 120000ms', async () => {
  const env = makeEnv({ data: { ...OK, refreshInterval: 120 } });
  await env.flush();
  assert.equal(env.activeTimer().ms, 120000);
});

test('页面隐藏时定时器不请求，回到前台立即刷新', async () => {
  const env = makeEnv();
  await env.flush();
  const before = env.fetched.length;

  env.document.hidden = true;
  await env.fireTimer();
  assert.equal(env.fetched.length, before, '隐藏时不应发请求');
  assert.ok(env.activeTimer(), '隐藏时应继续排期');

  env.document.hidden = false;
  env.fire('visibilitychange');
  await env.flush();
  assert.equal(env.fetched.length, before + 1, '回到前台立即刷新');
});

test('data-monitor 只反映单个监控项', async () => {
  const env = makeEnv({ attrs: { 'data-monitor': '2' } });
  await env.flush();
  assert.equal(env.fetched[0], 'https://status.example.com/api/summary.json?monitor=2');
});

test('占位 <span data-beacon-status> 优先使用占位元素', async () => {
  const host = new El('span');
  const env = makeEnv({ host });
  env.footer.appendChild(host);
  assert.equal(host.children[0].className, 'bm-status');
  assert.equal(host.style.display, 'inline-flex');
});

test('经 /beacon.js 调度加载（脚本在 head）时插回 beacon 脚本原位', async () => {
  // 真实页面：footer 里有 beacon.js，head 里是动态插入的 status-widget.js
  const env = makeEnv({ inHead: true, beaconInFooter: true });
  const idx = env.footer.children.indexOf(env.beaconScript);
  const anchor = env.footer.children[idx - 1];
  assert.ok(anchor && anchor.className === 'bm-status', '状态灯插在 beacon.js 原位');
  assert.equal(env.footer.children.indexOf(env.script), -1, 'widget 脚本在 head');
  await env.flush();
  assert.equal(anchor.querySelector('.bm-text').textContent, '所有业务正常');
});

test('粘在 <head> 时等 DOM 就绪后挂到页脚，不插进 head', async () => {
  const env = makeEnv({ inHead: true, readyState: 'loading' });
  assert.equal(env.head.children.some((c) => c.className === 'bm-status'), false);
  assert.equal(env.footer.children.some((c) => c.className === 'bm-status'), false);
  assert.equal((env.listeners.DOMContentLoaded || []).length, 1);

  env.fire('DOMContentLoaded');
  await env.flush();
  const anchor = env.footer.children.find((c) => c.className === 'bm-status');
  assert.ok(anchor, '应挂到 footer');
  assert.equal(anchor.querySelector('.bm-text').textContent, '所有业务正常');
});
