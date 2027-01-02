/*!
 * Beacon Traffic 1.0.0 — Hexo 博客流量统计埋点脚本（零依赖，约 16KB）
 *
 * 一行引入（放在所有页面 </body> 前，或主题 footer 里）：
 *   <script src="https://你的状态页域名/t.js" data-server="https://你的状态页域名" defer></script>
 *
 * 可选属性：
 *   data-server            Beacon Monitor 地址；不写时取脚本 src 的 origin
 *   data-results-selector  搜索结果条目选择器（用于判断「无结果」与结果数），例如 "#search-result .post"
 *   data-search-params     追加的搜索参数名（逗号分隔），默认已含 q,s,wd,keyword,kw,search,query,keys,word
 *   data-ignore            这些路径前缀不上报（逗号分隔，例如 /admin,/preview）
 *   data-debug             在控制台输出调试日志
 *
 * 主题/开发者手动接口：
 *   window.__bmTraffic.search(keyword, results)  主题自己的本地搜索（Hexo 下拉搜索框）出结果后调用，results 为结果条数
 *   window.__bmTraffic.page(path, title)          SPA 手动补报一次浏览
 *
 * 采集内容：
 *   浏览（arrive）、停留时长与最大滚动深度（engage）、外链点击与文件下载（event）、
 *   站内搜索关键词（URL 参数 / 搜索框回车 / 搜索框停顿 / 手动接口）。
 * 与互动统计共用同一个浏览器访客标识（localStorage: bm_vid），不写 Cookie、不阻塞页面。
 */
(function () {
  'use strict';

  if (window.__bmTraffic) return;

  var script =
    document.currentScript ||
    (function () {
      var all = document.getElementsByTagName('script');
      for (var i = all.length - 1; i >= 0; i -= 1) {
        if (/(^|\/)t(raffic)?\.js(\?|$)/.test(all[i].src)) return all[i];
      }
      return null;
    })();

  var attr = function (name) {
    return (script && script.getAttribute(name)) || '';
  };

  var SERVER =
    attr('data-server') ||
    (script && script.src ? new URL(script.src, location.href).origin : '') ||
    location.origin;
  var ENDPOINT = SERVER.replace(/\/$/, '') + '/api/t/beacon';
  var DEBUG = attr('data-debug') !== '';
  var RESULT_SELECTOR = attr('data-results-selector').trim();
  var DEFAULT_PARAMS = ['q', 's', 'wd', 'keyword', 'kw', 'search', 'query', 'keys', 'word'];
  var SEARCH_PARAMS = DEFAULT_PARAMS.concat(
    attr('data-search-params')
      .split(',')
      .map(function (s) {
        return s.trim().toLowerCase();
      })
      .filter(Boolean)
  );
  var IGNORE = attr('data-ignore')
    .split(',')
    .map(function (s) {
      return s.trim();
    })
    .filter(Boolean);

  var DOWNLOAD_RE = /\.(zip|rar|7z|tar|gz|tgz|pdf|docx?|xlsx?|pptx?|mp3|m4a|mp4|webm|apk|exe|msi|dmg|epub|mobi|csv)(\?|#|$)/i;
  var SEARCH_INPUT_SEL =
    'input[type="search"], input[name="q"], input[name="s"], input[name="wd"], input[name="keyword"], input[name="kw"], input[name="search"], input[name="query"], input[name="keys"], #local-search-input, .local-search-input, .search-input input, .search-input-wrap input, .search-form input';

  function log() {
    if (!DEBUG || !window.console) return;
    try {
      console.log.apply(console, ['[bm-traffic]'].concat(Array.prototype.slice.call(arguments)));
    } catch (e) {
      /* ignore */
    }
  }

  // ---------- 访客标识（与 e.js / engage.js 共用 bm_vid） ----------

  var memVid = '';
  function vid() {
    try {
      var saved = localStorage.getItem('bm_vid');
      if (saved) return saved;
      var fresh =
        window.crypto && crypto.randomUUID
          ? crypto.randomUUID().replace(/-/g, '')
          : Math.random().toString(36).slice(2) + Date.now().toString(36);
      localStorage.setItem('bm_vid', fresh);
      return fresh;
    } catch (err) {
      if (!memVid) memVid = Math.random().toString(36).slice(2) + Date.now().toString(36);
      return memVid;
    }
  }

  // ---------- 发送 ----------

  function beacon(payload) {
    payload.vid = vid();
    var body = JSON.stringify(payload);
    try {
      if (navigator.sendBeacon) {
        var blob = new Blob([body], { type: 'text/plain;charset=UTF-8' });
        if (navigator.sendBeacon(ENDPOINT, blob)) return;
      }
    } catch (err) {
      /* fallthrough */
    }
    try {
      fetch(ENDPOINT, {
        method: 'POST',
        body: body,
        keepalive: true,
        mode: 'cors',
        headers: { 'content-type': 'text/plain;charset=UTF-8' },
      }).catch(function () {});
    } catch (err) {
      /* ignore */
    }
  }

  function currentPath() {
    var base = location.pathname + location.search;
    var hash = location.hash;
    if (!hash || hash.length <= 1) return base;
    if (hash.slice(0, 2) === '#/') return base + hash; // hash 路由（如 #/posts/...）
    var id = hash.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch (err) {
      /* 保留原样 */
    }
    // 页面内锚点（目录 / 标题跳转）不算新页面，避免一次 PV 被拆成多次
    return document.getElementById(id) ? base : base + hash;
  }

  function ignored(path) {
    for (var i = 0; i < IGNORE.length; i += 1) {
      if (path.indexOf(IGNORE[i]) === 0) return true;
    }
    return false;
  }

  // ---------- 页面状态 ----------

  var page = null; // { path, title, startAt, key, maxScroll, lastSentAt }

  function resultCount() {
    if (!RESULT_SELECTOR) return undefined;
    try {
      return document.querySelectorAll(RESULT_SELECTOR).length;
    } catch (err) {
      return undefined;
    }
  }

  function scrollPercent() {
    var doc = document.documentElement;
    var body = document.body || doc;
    var height = Math.max(doc.scrollHeight, body.scrollHeight || 0);
    var view = window.innerHeight || doc.clientHeight || 0;
    if (height <= view) return 100;
    var y = window.pageYOffset || doc.scrollTop || body.scrollTop || 0;
    var pct = ((y + view) / height) * 100;
    if (!isFinite(pct)) return 0;
    return Math.max(0, Math.min(100, Math.round(pct)));
  }

  function finishEngage() {
    if (!page || !page.key) return;
    var now = Date.now();
    if (page.lastSentAt && now - page.lastSentAt < 1000) return;
    page.lastSentAt = now;
    var dwell = Math.min(Math.max(now - page.startAt, 1000), 1800000);
    // 服务端按 MAX 合并：切回标签页继续阅读后离开，可再次上报更长的停留
    beacon({
      a: 'engage',
      k: page.key,
      d: dwell,
      s: page.maxScroll || scrollPercent(),
    });
  }

  function startPage(path, title, referer) {
    if (ignored(path)) {
      page = null;
      return;
    }
    var ref = referer;
    if (ref === undefined || ref === null) ref = document.referrer || '';
    var row = {
      path: path,
      title: (title || document.title || '').slice(0, 200),
      startAt: Date.now(),
      key: '',
      maxScroll: 0,
      lastSentAt: 0,
    };
    page = row;
    row.maxScroll = scrollPercent();

    fetch(ENDPOINT, {
      method: 'POST',
      body: JSON.stringify({
        a: 'arrive',
        u: path,
        t: row.title,
        r: ref,
        h: location.hostname,
        vid: vid(),
      }),
      keepalive: true,
      mode: 'cors',
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
    })
      .then(function (res) {
        return res.json();
      })
      .then(function (data) {
        if (data && data.ok && data.k) {
          if (page === row) row.key = data.k;
          else {
            // 已经切到下一页：给上一页补一次停留上报
            beacon({ a: 'engage', k: data.k, d: Math.min(Date.now() - row.startAt, 1800000), s: row.maxScroll });
          }
          log('arrive ok', path, data.s || '');
        } else {
          log('arrive skipped', path, data && data.e);
        }
      })
      .catch(function (err) {
        log('arrive failed', err && err.message);
      });

    // 落地页搜索词（Hexo 主题常见：/search/?keyword=xxx、/search.html?q=xxx、/?s=xxx）
    setTimeout(function () {
      detectUrlSearch(path);
    }, 700);
  }

  // ---------- 搜索词捕获 ----------

  var searchCache = {}; // kw -> 上次上报时间，减少重复

  function normalizeKw(raw) {
    var s = String(raw == null ? '' : raw)
      .replace(/[\r\n\t]/g, ' ')
      .replace(/\u3000/g, ' ')
      .replace(/ {2,}/g, ' ')
      .trim();
    return s.slice(0, 80);
  }

  function reportSearch(rawKw, results, pageNo) {
    var kw = normalizeKw(rawKw);
    if (!kw) return;
    var p = Math.max(1, parseInt(pageNo, 10) || 1);
    if (p > 1) return; // 搜索结果翻页不重复计数
    var now = Date.now();
    if (searchCache[kw] && now - searchCache[kw] < 25000) return;
    // 偶尔清理过期缓存，避免长时间 SPA 浏览无限增长
    if (Object.keys(searchCache).length > 200) {
      for (var key in searchCache) {
        if (now - searchCache[key] > 60000) delete searchCache[key];
      }
    }
    searchCache[kw] = now;
    var payload = { a: 'search', q: kw, p: 1 };
    if (typeof results === 'number' && isFinite(results) && results >= 0) payload.n = Math.round(results);
    beacon(payload);
    log('search', kw, payload.n);
  }

  function detectUrlSearch(path) {
    try {
      var url = new URL(path, location.origin);
      var kw = '';
      for (var i = 0; i < SEARCH_PARAMS.length; i += 1) {
        var key = SEARCH_PARAMS[i];
        if (!url.searchParams.has(key)) continue;
        var val = url.searchParams.get(key);
        if (!val) continue;
        // 普通参数 s / q 仅当路径像搜索页或值非纯数字时才当作搜索词
        var isGeneric = key === 's' || key === 'q';
        if (isGeneric && !/search|\/so\b|\/s\b/i.test(url.pathname) && /^[\d\s-]+$/.test(val)) continue;
        kw = val;
        break;
      }
      if (!kw) return;
      var pageParam = parseInt(url.searchParams.get('page') || url.searchParams.get('p') || '1', 10);
      var count = resultCount();
      if (RESULT_SELECTOR && count === 0) {
        // Hexo 本地搜索可能异步渲染，稍等再数一次
        setTimeout(function () {
          var later = resultCount();
          reportSearch(kw, typeof later === 'number' ? later : count, pageParam);
        }, 1200);
        return;
      }
      reportSearch(kw, count, pageParam);
    } catch (err) {
      /* ignore */
    }
  }

  var composing = false;

  function looksLikeSearchInput(el) {
    if (!el || !el.tagName) return false;
    if (el.tagName !== 'INPUT') return false;
    try {
      if (el.matches && el.matches(SEARCH_INPUT_SEL)) return true;
    } catch (err) {
      /* 选择器不兼容时退回下面的启发式判断 */
    }
    var type = (el.getAttribute('type') || 'text').toLowerCase();
    var name = (el.getAttribute('name') || '').toLowerCase();
    var idcls = ((el.id || '') + ' ' + (el.className || '')).toLowerCase();
    if (type === 'search') return true;
    if (SEARCH_PARAMS.indexOf(name) >= 0) return true;
    return /search/.test(idcls) && !/search-btn|search-icon/.test(idcls);
  }

  // 搜索框：回车 / 停顿输入（覆盖 Hexo 本地搜索无跳转的场景）
  document.addEventListener(
    'compositionstart',
    function () {
      composing = true;
    },
    true
  );
  document.addEventListener(
    'compositionend',
    function () {
      composing = false;
    },
    true
  );

  var inputTimer = null;
  document.addEventListener(
    'input',
    function (e) {
      if (composing || e.isComposing) return;
      var el = e.target;
      if (!looksLikeSearchInput(el)) return;
      clearTimeout(inputTimer);
      inputTimer = setTimeout(function () {
        var val = normalizeKw(el.value);
        if (!val) return;
        if (val.length < 2 && !/[\u4e00-\u9fff]/.test(val)) return;
        if (document.activeElement !== el) return; // 已经失焦离开，不再记
        reportSearch(val, resultCount());
      }, 1000);
    },
    true
  );

  document.addEventListener(
    'keydown',
    function (e) {
      if (e.isComposing) return;
      if (e.key !== 'Enter' && e.keyCode !== 13) return;
      var el = e.target;
      if (!looksLikeSearchInput(el)) return;
      var val = normalizeKw(el.value);
      if (!val) return;
      clearTimeout(inputTimer);
      // 回车后本地搜索还要渲染，稍等再数结果
      setTimeout(function () {
        reportSearch(val, resultCount());
      }, 500);
    },
    true
  );

  // 表单提交兜底（主题搜索表单跳转到搜索页时也能记到）
  document.addEventListener(
    'submit',
    function (e) {
      var form = e.target;
      if (!form || form.tagName !== 'FORM') return;
      var inputs = form.querySelectorAll('input');
      for (var i = 0; i < inputs.length; i += 1) {
        if (!looksLikeSearchInput(inputs[i])) continue;
        var val = normalizeKw(inputs[i].value);
        if (val) reportSearch(val, resultCount());
        break;
      }
    },
    true
  );

  // ---------- 外链点击 / 下载 ----------

  document.addEventListener(
    'click',
    function (e) {
      var el = e.target;
      while (el && el !== document && !(el.tagName === 'A' && el.href)) el = el.parentNode;
      if (!el || el === document || !el.href) return;
      var href = el.href;
      if (!/^https?:\/\//i.test(href)) return;
      if (!page) return;
      var isDownload = el.hasAttribute('download') || DOWNLOAD_RE.test(href);
      if (isDownload) {
        beacon({ a: 'event', e: 'dl', u: page.path, t: href.slice(0, 250) });
        return;
      }
      var host = '';
      try {
        host = new URL(href).hostname.toLowerCase();
      } catch (err) {
        return;
      }
      var self = location.hostname.toLowerCase();
      if (host === self || host === 'www.' + self || 'www.' + host === self) return;
      beacon({ a: 'event', e: 'out', u: page.path, t: href.slice(0, 250) });
    },
    true
  );

  // ---------- 停留 / 滚动 ----------

  var scrollTick = null;
  window.addEventListener(
    'scroll',
    function () {
      if (scrollTick) return;
      scrollTick = setTimeout(function () {
        scrollTick = null;
        if (page) page.maxScroll = Math.max(page.maxScroll || 0, scrollPercent());
      }, 200);
    },
    { passive: true }
  );

  window.addEventListener('pagehide', finishEngage);
  window.addEventListener('beforeunload', finishEngage);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') finishEngage();
  });

  // ---------- PJAX / SPA 路由切换 ----------

  function handleRouteChange() {
    var next = currentPath();
    if (!page || page.path !== next) {
      var prevPath = page ? page.path : '';
      finishEngage();
      setTimeout(function () {
        if (currentPath() !== next) next = currentPath();
        var referer = prevPath ? location.origin + prevPath : document.referrer || '';
        startPage(currentPath(), document.title, prevPath ? referer : undefined);
      }, 60);
    }
  }

  try {
    var wrap = function (name) {
      var orig = history[name];
      if (typeof orig !== 'function') return;
      history[name] = function () {
        var ret = orig.apply(this, arguments);
        setTimeout(handleRouteChange, 30);
        return ret;
      };
    };
    wrap('pushState');
    wrap('replaceState');
  } catch (err) {
    /* ignore */
  }

  window.addEventListener('popstate', function () {
    setTimeout(handleRouteChange, 30);
  });
  window.addEventListener('hashchange', function () {
    setTimeout(handleRouteChange, 30);
  });
  ['pjax:end', 'pjax:complete', 'swup:contentReplaced', 'swup:pageView', 'turbolinks:load'].forEach(function (evt) {
    document.addEventListener(evt, function () {
      setTimeout(handleRouteChange, 60);
    });
  });

  // 轮询兜底：个别主题用自己的方式改 URL 或只换内容不换地址
  var lastHref = location.href;
  setInterval(function () {
    if (location.href !== lastHref) {
      lastHref = location.href;
      handleRouteChange();
    }
  }, 900);

  // ---------- 启动 ----------

  function boot() {
    var path = currentPath();
    // 同一页面刷新：replaceState 等不触发新浏览，交给服务端去重窗口处理
    startPage(path, document.title, undefined);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  window.__bmTraffic = {
    version: '1.0.0',
    server: SERVER,
    vid: vid,
    search: function (kw, results) {
      reportSearch(kw, typeof results === 'number' ? results : resultCount(), 1);
    },
    page: function (path, title) {
      finishEngage();
      var next = path || currentPath();
      startPage(next, title || document.title, location.origin + (page ? page.path : '/'));
    },
  };
})();
