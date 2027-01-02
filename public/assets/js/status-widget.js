/*!
 * Beacon Monitor — 状态灯渲染器（独立脚本）
 * 由 /beacon.js 默认按需加载（内部请求 /status-widget.js），也可单独引入：
 *   <script src="https://你的状态页域名/status-widget.js" defer></script>
 *
 * 状态灯的颜色、文案、tooltip、跳转地址、刷新频率全部由 /api/summary.json 给出
 * （level / text / tooltip / href / refreshInterval）；这里只负责渲染与取数：
 *   - level → 颜色（ok / warn / danger / maintenance / unknown）
 *   - 轮询间隔由接口 refreshInterval 驱动；失败指数退避并保留上一次结果
 *   - 页面隐藏时暂停，回到前台立即刷新
 * 插入位置：优先 [data-beacon-status] 挂载位；否则插在触发它的脚本原位置
 * （经 /beacon.js 装配时即 beacon 脚本所在位置）；都没有则挂到 footer。
 */
(function () {
  'use strict';

  if (window.__bmStatusWidget) return;
  window.__bmStatusWidget = true;

  function findScript(re) {
    var all = document.getElementsByTagName('script');
    for (var i = all.length - 1; i >= 0; i -= 1) {
      if (re.test(all[i].src)) return all[i];
    }
    return null;
  }

  var script =
    document.currentScript ||
    findScript(/\/status-widget\.js(\?|$)/) ||
    findScript(/\/(?:api\/)?(?:beacon|status|s|b)\.js(\?|$)/);

  function attr(name) {
    return script ? script.getAttribute(name) : null;
  }

  var src = (script && script.src) || '';
  var selfUrl;
  try {
    selfUrl = new URL(src, location.href);
  } catch (e) {
    return;
  }
  if (!/^https?:/.test(selfUrl.protocol)) return;

  // 默认用脚本所在域名；反向代理挂子目录时可用 data-base 指定
  var base = (attr('data-base') || attr('data-server') || selfUrl.origin).replace(/\/+$/, '');

  var monitor = attr('data-monitor') || '';
  var explicitHref = attr('data-href') || '';
  var openSelf = attr('data-target') === 'self';

  // 字号默认 12px，可用 data-size="13" 跟随站点页脚字号（限 10–20）
  var sizeAttr = Number(attr('data-size'));
  var fontSize = sizeAttr >= 10 && sizeAttr <= 20 ? Math.round(sizeAttr) : 12;

  // 程序给语义 level，渲染器只负责把 level 画成颜色
  var THEME = {
    ok: { dot: '#22c55e', ring: 'rgba(34,197,94,.18)' },
    warn: { dot: '#f59e0b', ring: 'rgba(245,158,11,.18)' },
    danger: { dot: '#ef4444', ring: 'rgba(239,68,68,.22)' },
    maintenance: { dot: '#3b82f6', ring: 'rgba(59,130,246,.2)' },
    unknown: { dot: '#c2c7ce', ring: 'rgba(148,163,175,.18)' },
  };

  // 兼容旧接口：state / ok / allsite_status → 语义 level
  var LEGACY_LEVEL = {
    ok: 'ok',
    up: 'ok',
    operational: 'ok',
    normal: 'ok',
    slow: 'warn',
    degraded: 'warn',
    down: 'danger',
    error: 'danger',
    outage: 'danger',
    fail: 'danger',
    failed: 'danger',
    maintenance: 'maintenance',
    unknown: 'unknown',
  };

  // 只有「加载中」与「连不上接口」是渲染器自己的状态；业务文案一律由接口给
  var TEXT_PENDING = attr('data-text-pending') || '正在检测';
  var TEXT_OFFLINE = attr('data-text-unknown') || '状态未知';

  // 站长显式写的 data-text-* 覆盖接口文案（按 level 对应）
  var CUSTOM = {};
  var CUSTOM_TEXT = {};
  [
    ['ok', 'ok'],
    ['slow', 'warn'],
    ['down', 'danger'],
    ['maintenance', 'maintenance'],
    ['unknown', 'unknown'],
  ].forEach(function (pair) {
    var custom = attr('data-text-' + pair[0]);
    if (custom) {
      CUSTOM[pair[1]] = true;
      CUSTOM_TEXT[pair[1]] = custom;
    }
  });

  var anchor;
  var dotEl;
  var textEl;
  var mounted = false;
  var received = false;
  var hrefLocked = false;
  var baseInterval = 60; // 秒；接口返回 refreshInterval 后更新
  var timer = null;
  var failCount = 0;
  var loading = false;

  // ---------- 样式（全部 !important，避免被博客主题的 a / :hover 规则带偏） ----------

  var css = [
    '.bm-status{display:inline-flex!important;align-items:center!important;gap:6px!important;',
    'margin:0!important;padding:0!important;border:0!important;background:none!important;box-shadow:none!important;',
    'text-decoration:none!important;text-transform:none!important;letter-spacing:normal!important;text-shadow:none!important;',
    'font-family:inherit!important;font-size:' + fontSize + 'px!important;font-weight:400!important;line-height:1!important;',
    'color:inherit!important;vertical-align:middle!important;white-space:nowrap!important;width:auto!important;height:auto!important;',
    'min-width:0!important;opacity:.92;transition:opacity .2s ease}',
    '.bm-status:hover,.bm-status:focus{text-decoration:none!important;background:none!important;color:inherit!important;opacity:1}',
    '.bm-status:focus-visible{outline:2px solid currentColor!important;outline-offset:3px!important}',
    '.bm-status::before,.bm-status::after{content:none!important;display:none!important}',
    '.bm-status .bm-dot{display:inline-block!important;width:7px!important;height:7px!important;min-width:7px!important;',
    'margin:0!important;padding:0!important;border:0!important;border-radius:50%!important;flex:0 0 auto!important;',
    'background:#c2c7ce;box-shadow:0 0 0 3px rgba(148,163,175,.18);',
    'transition:background .35s ease,box-shadow .35s ease}',
    '.bm-status .bm-text{display:inline!important;margin:0!important;padding:0!important;border:0!important;background:none!important;',
    'font:inherit!important;color:inherit!important;line-height:1!important}',
    '@media (prefers-reduced-motion: reduce){.bm-status,.bm-status .bm-dot{transition:none!important}}',
  ].join('');

  var style = document.createElement('style');
  style.textContent = css;
  (document.head || document.documentElement).appendChild(style);

  // ---------- 骨架 ----------

  function build() {
    var a = document.createElement('a');
    a.className = 'bm-status';
    a.href = explicitHref || base + '/';
    if (!openSelf) {
      a.target = '_blank';
      a.rel = 'noopener';
    }
    a.setAttribute('aria-live', 'polite');

    var dot = document.createElement('span');
    dot.className = 'bm-dot';

    var txt = document.createElement('span');
    txt.className = 'bm-text';

    a.appendChild(dot);
    a.appendChild(txt);
    return { a: a, dot: dot, txt: txt };
  }

  // 没有挂载位时把状态灯插回触发脚本所在位置（贴哪渲染哪）
  function placeBefore() {
    var own = script && script.parentNode && script.parentNode !== document.head ? script : null;
    var trigger = own || findScript(/\/(?:api\/)?(?:beacon|status|s|b)\.js(\?|$)/);
    if (trigger && trigger.parentNode && trigger.parentNode !== document.head) return trigger;
    return null;
  }

  function setup() {
    if (mounted) return;
    mounted = true;

    var host = document.querySelector('[data-beacon-status]');
    if (host && host.tagName === 'A') {
      anchor = host;
      hrefLocked = true;
      if (!explicitHref && anchor.getAttribute('href')) anchor.href = anchor.getAttribute('href');
      else if (explicitHref) anchor.href = explicitHref;
      if (!openSelf && !anchor.target) {
        anchor.target = '_blank';
        anchor.rel = 'noopener';
      }
      anchor.classList.add('bm-status');
      anchor.innerHTML = '<span class="bm-dot"></span><span class="bm-text"></span>';
      dotEl = anchor.querySelector('.bm-dot');
      textEl = anchor.querySelector('.bm-text');
    } else {
      var parts = build();
      anchor = parts.a;
      dotEl = parts.dot;
      textEl = parts.txt;
      if (explicitHref) hrefLocked = true;

      if (host) host.appendChild(anchor);
      else {
        var ref = placeBefore();
        if (ref) ref.parentNode.insertBefore(anchor, ref);
        else (document.querySelector('footer') || document.body || document.documentElement).appendChild(anchor);
      }

      if (host && host !== anchor && !host.textContent.trim()) {
        // 占位元素本身可能带着博客的样式，清掉重复的间隔
        host.style.display = host.style.display || 'inline-flex';
      }
    }

    anchor.title = TEXT_PENDING;
    paint('unknown', TEXT_PENDING);

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) load();
    });

    load();
  }

  // ---------- 渲染 ----------

  function paint(level, text) {
    var theme = THEME[level] || THEME.unknown;
    dotEl.style.background = theme.dot;
    dotEl.style.boxShadow = '0 0 0 3px ' + theme.ring;
    if (textEl.textContent !== text) textEl.textContent = text;
  }

  function levelOf(data) {
    if (data && typeof data.level === 'string') {
      var mapped = LEGACY_LEVEL[data.level.toLowerCase()] || data.level.toLowerCase();
      if (THEME[mapped]) return mapped;
    }
    if (data && typeof data.state === 'string' && LEGACY_LEVEL[data.state.toLowerCase()]) {
      return LEGACY_LEVEL[data.state.toLowerCase()];
    }
    if (data && typeof data.ok === 'boolean') return data.ok ? 'ok' : 'danger';
    if (data && typeof data.allsite_status === 'boolean') return data.allsite_status ? 'ok' : 'danger';
    return 'unknown';
  }

  function apply(data) {
    if (!data) return;
    received = true;
    failCount = 0;

    var level = levelOf(data);
    var text;
    if (CUSTOM[level]) {
      text = CUSTOM_TEXT[level].replace(/\{n\}/g, String(data.down || 0));
    } else if (typeof data.text === 'string' && data.text) {
      text = data.text;
    } else {
      text = TEXT_OFFLINE;
    }
    paint(level, text);
    anchor.title = typeof data.tooltip === 'string' && data.tooltip ? data.tooltip : text;

    if (!hrefLocked && typeof data.href === 'string' && data.href) {
      anchor.href = data.href;
    }

    var seconds = Number(data.refreshInterval);
    if (isFinite(seconds) && seconds >= 15 && seconds <= 3600) baseInterval = Math.round(seconds);
    schedule(baseInterval * 1000);
  }

  function failed() {
    failCount += 1;
    // 首次就失败：退成「状态未知」，不要一直停在「正在检测」；之后失败保留上一次结果
    if (!received) {
      paint('unknown', TEXT_OFFLINE);
      anchor.title = TEXT_OFFLINE;
    }
    // 指数退避：interval → 2x → 4x … 上限 10 分钟
    var delay = Math.min(baseInterval * Math.pow(2, failCount - 1), 600);
    schedule(delay * 1000);
  }

  function schedule(ms) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(function () {
      if (document.hidden) {
        schedule(baseInterval * 1000);
        return;
      }
      load();
    }, Math.max(1000, ms));
  }

  function load() {
    if (loading) return;
    if (document.hidden && received) return; // 后台标签页不轮询；首次加载照常取一次
    if (typeof fetch !== 'function') {
      failed();
      return;
    }
    loading = true;
    var url = base + '/api/summary.json' + (monitor ? '?monitor=' + encodeURIComponent(monitor) : '');
    fetch(url, { cache: 'no-cache', credentials: 'omit' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (data) {
        loading = false;
        apply(data);
      })
      .catch(function () {
        loading = false;
        failed();
      });
  }

  window.StatusWidget = { version: '1.0.0' };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', setup);
  } else {
    setup();
  }
})();
