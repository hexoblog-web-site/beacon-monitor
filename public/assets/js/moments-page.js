/*!
 * Beacon 在线朋友圈页面 — 1:1 复刻安知鱼主题 fcircle 页
 * 头图来自 /api/e/moments.json（Banner 配置），文章流来自自建分页接口
 * /api/e/moments/articles（offset / limit / q / friend），触底自动续拉直到没有更多
 */
(function () {
  'use strict';

  var API = '/api/e/moments.json';
  var API_ARTICLES = '/api/e/moments/articles';
  var API_COVER = '/api/e/moments/cover';
  var PREVIEW = /\/static-html\//.test(location.pathname) || location.protocol === 'file:';
  // 列表样式：第一项为默认卡片样式，第二项 list 为 thyuu.com 风格图文列表（与后台「列表样式」单选一致）
  var LIST_STYLES = ['card', 'list', 'split', 'compact', 'minimal'];
  var PAGE_SIZE = 12;
  var SCROLL_AHEAD = 320;
  var SCROLL_AHEAD_FAST = 900;
  var SKELETON_COUNT = 6;
  var SKELETON_MORE = 3;
  var DEMO_PAGE_COUNT = 96;
  var DEMO_LATENCY = 480;
  var DEFAULT_BG = 'assets/images/moments-banner.jpg';
  var CHECK_SVG =
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m20 6-11 11-5-5"/></svg>';
  var RETRY_SVG =
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>';
  var CHEVRON_SVG =
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  var ARROW_SVG =
    '<svg viewBox="0 0 512 512" width="1em" height="1em" fill="currentColor"><path d="M256 8c137 0 248 111 248 248S393 504 256 504 8 393 8 256 119 8 256 8zm-28.9 143.6 75.5 72.8H120c-13.3 0-24 10.7-24 24v16c0 13.3 10.7 24 24 24h182.6l-75.5 72.8c-9.7 9.3-9.9 24.8-.4 34.3l11 10.9c9.4 9.4 24.6 9.4 33.9 0L404.3 273c9.4-9.4 9.4-24.6 0-33.9L271.6 106.3c-9.4-9.4-24.6-9.4-33.9 0l-11 10.9c-9.5 9.6-9.3 25.1.4 34.4z"/></svg>';
  var CLOCK_SVG =
    '<svg viewBox="0 0 512 512" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M256 0a256 256 0 1 1 0 512A256 256 0 1 1 256 0zM232 120V256c0 8 4 15.5 10.7 20l96 64c11 7.4 25.9 4.4 33.3-6.7s4.4-25.9-6.7-33.3L280 243.2V120c0-13.3-10.7-24-24-24s-24 10.7-24 24z"/></svg>';
  var EXTERNAL_SVG =
    '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7"/><path d="M9 7h8v8"/></svg>';
  var DEFAULT_AVATAR =
    'data:image/svg+xml,' +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="#dfe4ee"/><circle cx="40" cy="31" r="15" fill="#fff"/><path d="M12 74c4-15 15-22 28-22s24 7 28 22" fill="#fff"/></svg>'
    );
  window.__MP_AVATAR = DEFAULT_AVATAR;

  var DEFAULT_BANNER = {
    kicker: '友链',
    title: '朋友圈',
    desc: '订阅友链最新文章',
    button_text: '友情链接',
    button_icon: '',
    button_url: '/apply',
    bg: '',
    fishing_title: '🎣 钓鱼',
    fishing_more_text: '全部友链',
    fishing_more_url: '/apply',
    pond_title: '🐟 鱼塘',
  };

  // 钓鱼文案（取自安知鱼主题 random_friends_post.js）
  var TIPS = [
    '钓到了绝世好文！',
    '在河边打了个喷嚏，吓跑了',
    '你和小伙伴抢夺着',
    '你击败了巨龙，在巢穴中发现了',
    '在路边闲逛的时候随手买了一个',
    '考古学家近日发现了',
    '从图书馆顶层的隐秘角落里发现了闪着金光的',
    '师傅说练武要先炼心，然后让我好生研读',
    '科考队在南极大陆发现了被冰封的',
    '今年的高考满分作文是',
    '种下一篇文章就会产生很多很多文章，我种下了',
    '踏破铁血无觅处，得来全靠',
    '这区区迷阵岂能难得住我？其实能走出来多亏了',
    '如果你有梦想的话，就要努力去看',
    '你抽到了传说文章！它是',
    '哇！金色传说！你抽到了金色传说文章，它是',
    '请问你的梦想是什么？我的梦想是能读到',
    '走人生的路就像爬山一样，看起来走了许多冤枉的路，崎岖的路，但终究需要读完',
  ];

  var state = {
    banner: DEFAULT_BANNER,
    friends: [],
    articles: [],
    updatedAt: 0,
    total: 0,
    hasMore: true,
    loading: false,
    failed: false,
    demo: false,
    pool: [],
    observer: null,
    randomReady: false,
    randomTimes: 0,
    randomClicks: 0,
    lastFishId: null,
    spinning: false,
    friendUrls: Object.create(null),
    cache: Object.create(null), // offset -> Promise<page>，空闲时预取下一页
    ahead: SCROLL_AHEAD,
    lastScrollY: 0,
    lastScrollT: 0,
    scrollRaf: 0,
  };

  function $(id) {
    return document.getElementById(id);
  }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /** 允许 http(s)、根路径、相对路径；拒绝 javascript: 等危险协议 */
  function safeUrl(raw, fallback) {
    var v = String(raw == null ? '' : raw).trim();
    if (!v) return fallback || '#';
    if (/[\s"'<>\\]/.test(v)) return fallback || '#';
    if (/^https?:\/\/[^/]/i.test(v)) return v;
    if (/^(\/|\.{1,2}\/|[A-Za-z0-9_-]+\/)[A-Za-z0-9._~\-\/%?=&]*$/.test(v)) return v;
    return fallback || '#';
  }

  /** 图片地址：仅接受安全地址，否则回退默认图 */
  function safeImg(raw) {
    var v = safeUrl(raw, '');
    return v === '#' ? DEFAULT_AVATAR : v;
  }

  /** 把字符串散列成 0-359 的色相，用于无封面时的渐变占位块 */
  function hueOf(text) {
    var hash = 0;
    var str = String(text || '');
    for (var i = 0; i < str.length; i += 1) hash = (hash * 31 + str.charCodeAt(i)) % 360;
    return hash;
  }

  function firstChar(text) {
    var str = String(text || '').trim();
    if (!str) return '·';
    return typeof Array.from === 'function' ? Array.from(str)[0] : str.charAt(0);
  }

  function pad(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function fmtDate(ts) {
    var n = Number(ts);
    if (!n) return '';
    var d = new Date(n);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function loadNum(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      var n = parseInt(raw, 10);
      return isNaN(n) || n < 0 ? fallback : n;
    } catch (e) {
      return fallback;
    }
  }

  function saveNum(key, value) {
    try {
      localStorage.setItem(key, String(value));
    } catch (e) {
      /* 隐私模式下忽略 */
    }
  }

  /* ---------------- 头图 Banner ---------------- */

  function renderBanner() {
    var b = state.banner || DEFAULT_BANNER;
    var hero = $('mpHero');
    if (!hero) return;

    $('mpHeroKicker').textContent = b.kicker || DEFAULT_BANNER.kicker;
    $('mpHeroTitle').textContent = b.title || DEFAULT_BANNER.title;
    $('mpHeroDesc').textContent = b.desc || '';
    $('mpHeroBtnText').textContent = b.button_text || DEFAULT_BANNER.button_text;

    var btn = $('mpHeroBtn');
    var url = safeUrl(b.button_url, DEFAULT_BANNER.button_url);
    btn.setAttribute('href', url);
    if (/^https?:\/\//i.test(url)) {
      btn.setAttribute('target', '_blank');
      btn.setAttribute('rel', 'noopener');
    } else {
      btn.removeAttribute('target');
      btn.removeAttribute('rel');
    }

    var icon = String(b.button_icon == null ? '' : b.button_icon).trim();
    var icoBox = $('mpHeroIco');
    if (icon && Array.from(icon).length <= 4) {
      icoBox.textContent = icon;
    } else {
      icoBox.innerHTML = ARROW_SVG;
    }

    var bg = String(b.bg == null ? '' : b.bg).trim();
    if (bg === 'none') {
      hero.classList.add('is-gradient');
      hero.style.removeProperty('background');
    } else {
      var src = bg ? safeUrl(bg, '') : '';
      if (src === '#') src = '';
      if (!src) src = DEFAULT_BG;
      hero.classList.remove('is-gradient');
      hero.style.background = 'url("' + src.replace(/["\\]/g, '\\$&') + '") left 28% / cover no-repeat';
    }

    // 钓鱼 / 鱼塘标题与「全部友链」链接
    var fTitle = $('fishingTitle');
    if (fTitle) fTitle.textContent = b.fishing_title || DEFAULT_BANNER.fishing_title;
    var pTitle = $('pondTitle');
    if (pTitle) pTitle.textContent = b.pond_title || DEFAULT_BANNER.pond_title;
    var more = $('fishingMore');
    if (more) {
      more.textContent = b.fishing_more_text || DEFAULT_BANNER.fishing_more_text;
      var moreUrl = safeUrl(b.fishing_more_url, DEFAULT_BANNER.fishing_more_url);
      more.setAttribute('href', moreUrl);
      if (/^https?:\/\//i.test(moreUrl)) {
        more.setAttribute('target', '_blank');
        more.setAttribute('rel', 'noopener');
      } else {
        more.removeAttribute('target');
        more.removeAttribute('rel');
      }
    }

    document.title = (b.title || DEFAULT_BANNER.title) + ' · ' + (b.desc || '订阅友链最新文章');
  }

  /* ---------------- 钓鱼（随机文章） ---------------- */

  function levelOf(times) {
    if (times > 10000) return '愿者上钩';
    if (times > 1000) return '俯览天下';
    if (times > 100) return '绝世渔夫';
    if (times > 75) return '钓鱼王者';
    if (times > 50) return '钓鱼宗师';
    if (times > 20) return '钓鱼专家';
    if (times > 5) return '钓鱼高手';
    return '钓鱼新手';
  }

  function loadingText() {
    var n = state.randomTimes;
    if (n >= 5) return '钓鱼中... （Lv.' + n + ' 当前称号：' + levelOf(n) + '）';
    return '钓鱼中...';
  }

  function pickRandomArticle() {
    var list = state.articles;
    if (!list.length) return null;
    if (list.length === 1) return list[0];
    var pick = list[Math.floor(Math.random() * list.length)];
    if (pick.id === state.lastFishId) {
      pick = list[(list.indexOf(pick) + 1 + Math.floor(Math.random() * (list.length - 1))) % list.length];
    }
    state.lastFishId = pick.id;
    return pick;
  }

  function showRandomPost() {
    var box = $('random-post');
    if (!box) return;
    var post = pickRandomArticle();
    if (!post) {
      box.innerHTML = '<span class="mp-fishing">还没有可钓的文章，等友链更新后再来~</span>';
      return;
    }
    var tip = TIPS[Math.floor(Math.random() * TIPS.length)];
    var author = post.author || '朋友';
    box.innerHTML =
      esc(tip) +
      '来自友链 <b>' +
      esc(author) +
      '</b> 的文章：<a class="random-friends-post" href="' +
      esc(post.link) +
      '" target="_blank" rel="external nofollow noopener">' +
      esc(post.title) +
      '</a>';
  }

  function initRandom() {
    var start = $('randomPostStart');
    if (!start) return;
    start.style.transform = 'rotate(' + state.randomTimes * 360 + 'deg)';
    if (!state.articles.length) {
      $('random-post').innerHTML = '<span class="mp-fishing">还没有可钓的文章~</span>';
      return;
    }
    $('random-post').innerHTML = '<span class="mp-fishing">钓鱼中...</span>';
    window.setTimeout(showRandomPost, 420);
  }

  function spinRandom() {
    var start = $('randomPostStart');
    if (!start || state.spinning) return;
    if (!state.articles.length) {
      $('random-post').innerHTML = '<span class="mp-fishing">还没有可钓的文章~</span>';
      return;
    }
    state.spinning = true;
    state.randomTimes += 1;
    saveNum('fcircle_random_times', state.randomTimes);
    start.style.opacity = '0.2';
    start.style.transform = 'rotate(' + state.randomTimes * 360 + 'deg)';
    $('random-post').innerHTML = '<span class="mp-fishing">' + esc(loadingText()) + '</span>';
    var wait = 700 + Math.floor(Math.random() * 900);
    window.setTimeout(function () {
      showRandomPost();
      start.style.opacity = '1';
      state.spinning = false;
    }, wait);
  }

  /* ---------------- 鱼塘卡片 ---------------- */

  function buildArticles(posts) {
    var urls = Object.create(null);
    return (posts || []).map(function (p, i) {
      var f = p.friend || {};
      var author = String(f.name || '佚名');
      if (f.url && !urls[author]) urls[author] = f.url;
      var id = p.id != null ? p.id : 'p' + i;
      var img = String(p.image == null ? '' : p.image).trim();
      var cover = img ? safeUrl(img, '') : '';
      if (cover === '#') cover = '';
      // 线上没有存到封面的文章：走 /api/e/moments/cover 按需解析（静态预览没有后端，用占位块）
      if (!cover && !state.demo && /^\d+$/.test(String(id))) cover = API_COVER + '?id=' + encodeURIComponent(id);
      return {
        id: id,
        title: String(p.title || '无标题'),
        link: safeUrl(p.url, '#'),
        avatar: f.avatar ? safeImg(f.avatar) : DEFAULT_AVATAR,
        author: author,
        friendUrl: safeUrl(f.url || '', ''),
        summary: String(p.summary == null ? '' : p.summary).replace(/\s+/g, ' ').trim(),
        ts: Number(p.publishedAt) || 0,
        createdText: fmtDate(p.publishedAt),
        cover: cover,
        hue: hueOf(author),
        initial: firstChar(author),
      };
    });
  }

  function cardHtml(a) {
    var summary = a.summary ? '<div class="moment-summary">' + esc(a.summary) + '</div>' : '';
    var thumbImg = a.cover
      ? '<img src="' + esc(a.cover) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" ' +
        'onerror="this.parentNode.classList.add(\'is-empty\');this.remove()">'
      : '';
    return (
      '<div class="moment-item">' +
        '<div class="moment-card">' +
          '<div class="ml-head">' +
            '<button type="button" class="moment-author ml-author" aria-label="查看 ' + esc(a.author) + ' 更多文章" data-author="' + esc(a.author) + '">' +
              '<img class="ml-avatar" src="' + esc(a.avatar) + '" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.onerror=null;this.src=window.__MP_AVATAR">' +
              '<span class="ml-author-name">' + esc(a.author) + '</span>' +
            '</button>' +
            '<span class="ml-date">' + esc(a.createdText) + '</span>' +
            '<a class="ml-go" href="' + esc(a.link) + '" target="_blank" rel="noopener nofollow" aria-label="打开原文" title="打开原文">' + EXTERNAL_SVG + '</a>' +
          '</div>' +
          '<div class="moment-main">' +
            '<a class="moment-title" href="' + esc(a.link) + '" target="_blank" rel="noopener nofollow" data-title="' + esc(a.title) + '">' + esc(a.title) + '</a>' +
            summary +
            '<figure class="ml-thumb' + (a.cover ? '' : ' is-empty') + '" style="--ml-hue:' + esc(String(a.hue)) + '">' +
              '<span class="ml-thumb-ph" aria-hidden="true">' + esc(a.initial) + '</span>' +
              thumbImg +
            '</figure>' +
          '</div>' +
          '<div class="moment-bottom">' +
            '<img class="moment-avatar" src="' + esc(a.avatar) + '" alt="' + esc(a.author) + '" loading="lazy" referrerpolicy="no-referrer" ' +
            'onerror="this.onerror=null;this.src=window.__MP_AVATAR">' +
            '<button type="button" class="moment-author" aria-label="查看 ' + esc(a.author) + ' 更多文章" data-author="' + esc(a.author) + '">' + esc(a.author) + '</button>' +
            '<span class="moment-time">' + CLOCK_SVG + esc(a.createdText) + '</span>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function appendArticles(items) {
    if (!items || !items.length) return;
    var group = $('cfArticleGroup');
    var html = items
      .map(function (a, i) {
        return cardHtml(a).replace('class="moment-item"', 'class="moment-item is-new" style="--enter-i:' + i + '"');
      })
      .join('');
    if (!state.articles.length) group.innerHTML = html;
    else group.insertAdjacentHTML('beforeend', html);
    state.articles = state.articles.concat(items);
  }

  /* ---------------- 骨架屏 ---------------- */

  function skeletonCardHtml() {
    // list 样式是「顶部信息行 + 左侧文字 + 右侧方形缩略图」，骨架屏也跟着换布局
    if (document.body.getAttribute('data-mp-style') === 'list') {
      return (
        '<div class="moment-item is-skeleton" aria-hidden="true">' +
          '<div class="moment-card">' +
            '<div class="ml-sk-head">' +
              '<span class="sk sk-avatar"></span>' +
              '<span class="sk sk-pill"></span>' +
              '<span class="sk sk-date"></span>' +
            '</div>' +
            '<div class="ml-sk-body">' +
              '<div class="sk sk-title"></div>' +
              '<div class="sk sk-line"></div>' +
              '<div class="sk sk-line sk-short"></div>' +
            '</div>' +
            '<span class="sk sk-thumb"></span>' +
          '</div>' +
        '</div>'
      );
    }
    return (
      '<div class="moment-item is-skeleton" aria-hidden="true">' +
        '<div class="moment-card">' +
          '<div class="sk sk-title"></div>' +
          '<div class="sk sk-line"></div>' +
          '<div class="sk sk-line sk-short"></div>' +
          '<div class="moment-bottom">' +
            '<span class="sk sk-avatar"></span>' +
            '<span class="sk sk-pill"></span>' +
            '<span class="sk sk-date"></span>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function showSkeletons(n) {
    var box = $('cfSkeleton');
    if (!box) return;
    var html = '';
    for (var i = 0; i < n; i += 1) html += skeletonCardHtml();
    box.innerHTML = html;
    box.hidden = false;
  }

  function clearSkeletons() {
    var box = $('cfSkeleton');
    if (!box) return;
    box.hidden = true;
    box.innerHTML = '';
  }

  /* ---------------- 分页 / 滚动加载 ---------------- */

  function updateMore() {
    var more = $('cfMoreContainer');
    if (!more) return;
    var group = $('cfArticleGroup');
    if (group && group.setAttribute) group.setAttribute('aria-busy', state.loading ? 'true' : 'false');
    if (state.failed) {
      more.hidden = false;
      more.innerHTML =
        '<div class="cf-status cf-retry" id="cfRetry" role="button" tabindex="0">' +
        RETRY_SVG +
        '<span>加载失败了，点击重试</span></div>';
    } else if (state.loading) {
      more.hidden = false;
      more.innerHTML =
        '<div class="cf-status cf-loading" role="status" aria-live="polite">' +
        '<span class="cf-dots" aria-hidden="true"><i></i><i></i><i></i></span>' +
        '<span>正在加载更多动态</span></div>';
    } else if (!state.hasMore) {
      if (state.articles.length) {
        more.hidden = false;
        more.innerHTML =
          '<div class="cf-status cf-end"><span class="cf-end-line"></span>' +
          '<span class="cf-end-text">' + CHECK_SVG + '没有更多了喔</span>' +
          '<span class="cf-end-line"></span></div>';
      } else {
        more.hidden = true;
        more.innerHTML = '';
      }
    } else {
      more.hidden = false;
      more.innerHTML =
        '<div class="cf-status cf-scroll-hint"><span class="cf-hint-chevron">' +
        CHEVRON_SVG +
        '</span><span>继续下滑，自动加载更多</span></div>';
    }
    var sentinel = $('cfSentinel');
    if (sentinel) sentinel.hidden = !state.hasMore || state.failed;
  }

  function buildPage(data) {
    return {
      items: buildArticles(Array.isArray(data.items) ? data.items : []),
      total: Number(data.total) || 0,
      hasMore: !!data.hasMore,
    };
  }

  function fetchPage(offset, limit) {
    var url = API_ARTICLES + '?offset=' + offset + '&limit=' + limit + '&_=' + Date.now();
    return fetch(url, { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('http ' + res.status);
        return res.json();
      })
      .then(buildPage);
  }

  function requestPage(offset, limit) {
    if (state.demo) {
      var items = state.pool.slice(offset, offset + limit);
      var page = {
        items: items,
        total: state.pool.length,
        hasMore: offset + items.length < state.pool.length,
      };
      // 静态预览没有真实请求，模拟一点往返延迟，让骨架屏与加载动画可见
      return new Promise(function (resolve) {
        window.setTimeout(function () {
          resolve(page);
        }, DEMO_LATENCY);
      });
    }
    var cached = state.cache[offset];
    if (cached) {
      delete state.cache[offset];
      return cached;
    }
    return fetchPage(offset, limit);
  }

  /** 空闲时预取下一页，滚到底直接就位；失败静默并清掉缓存 */
  function prefetchNext() {
    if (state.demo || state.loading || !state.hasMore || state.failed) return;
    var next = state.articles.length;
    if (state.cache[next]) return;
    var task = fetchPage(next, PAGE_SIZE);
    state.cache[next] = task;
    task.then(null, function () {
      if (state.cache[next] === task) delete state.cache[next];
    });
  }

  function schedulePrefetch() {
    if (state.demo || state.loading || !state.hasMore || state.failed) return;
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(prefetchNext, { timeout: 1500 });
    } else {
      window.setTimeout(prefetchNext, 420);
    }
  }

  function nearBottom() {
    var sentinel = $('cfSentinel');
    if (!sentinel) return false;
    var rect = sentinel.getBoundingClientRect();
    var vh = window.innerHeight || document.documentElement.clientHeight || 0;
    return rect.top <= vh + state.ahead;
  }

  function loadMore() {
    if (state.loading || !state.hasMore || state.failed) return;
    state.loading = true;
    showSkeletons(state.articles.length ? SKELETON_MORE : SKELETON_COUNT);
    updateMore();
    var offset = state.articles.length;
    requestPage(offset, PAGE_SIZE)
      .then(function (page) {
        state.loading = false;
        clearSkeletons();
        if (page && page.total != null) state.total = page.total;
        appendArticles(page.items);
        state.hasMore = !!page.hasMore && page.items.length > 0;
        if (!state.hasMore) state.total = Math.max(state.total, state.articles.length);
        if (!state.articles.length) {
          state.hasMore = false;
          $('cfArticleGroup').innerHTML = '<div class="empty-data" style="width:100%"><div class="empty">暂无朋友圈内容</div></div>';
        }
        if (!state.randomReady) {
          state.randomReady = true;
          initRandom();
        }
        updateMore();
        if (state.hasMore) {
          queueCheck();
          schedulePrefetch();
        }
      })
      .catch(function () {
        state.loading = false;
        clearSkeletons();
        if (!state.articles.length) {
          state.hasMore = false;
          $('cfArticleGroup').innerHTML = '<div class="empty-data" style="width:100%"><div class="empty">暂时无法加载朋友动态，请稍后刷新重试</div></div>';
          updateMore();
          $('random-post').innerHTML = '<span class="mp-fishing">暂时没有可展示的朋友动态，稍后再来试试</span>';
          return;
        }
        state.failed = true;
        updateMore();
      });
  }

  /** 追加一页后哨兵仍在视口附近时（超长屏 / 短内容）继续拉下一页 */
  function queueCheck() {
    if (!state.hasMore || state.loading || state.failed) return;
    var run = function () {
      if (nearBottom()) loadMore();
    };
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(function () {
        window.setTimeout(run, 0);
      });
    } else {
      window.setTimeout(run, 0);
    }
  }

  /* ---------------- 进度条 / 回顶 / 滚动速度自适应 ---------------- */

  function scrollMetrics() {
    var doc = document.documentElement || {};
    var y = typeof window.pageYOffset === 'number' ? window.pageYOffset : doc.scrollTop || 0;
    var vh = window.innerHeight || doc.clientHeight || 0;
    var max = Math.max(0, (doc.scrollHeight || 0) - vh);
    var ratio = max > 0 ? Math.min(1, Math.max(0, y / max)) : 0;
    return { y: y, ratio: ratio };
  }

  function toggleClass(el, name, on) {
    if (!el || !el.classList) return;
    if (on) el.classList.add(name);
    else el.classList.remove(name);
  }

  function updateScrollUi() {
    var m = scrollMetrics();
    var bar = $('mpProgressBar');
    if (bar) bar.style.transform = 'scaleX(' + m.ratio.toFixed(4) + ')';
    toggleClass($('mpProgress'), 'is-on', m.y > 24 && m.ratio < 0.999);
    var ring = $('mpBackTopRing');
    if (ring) {
      var len = 2 * Math.PI * 19;
      ring.style.strokeDasharray = len.toFixed(1);
      ring.style.strokeDashoffset = (len * (1 - m.ratio)).toFixed(2);
    }
    toggleClass($('mpBackTop'), 'is-on', m.y > 560);
  }

  function onFrame() {
    state.scrollRaf = 0;
    updateScrollUi();
    if (nearBottom()) loadMore();
  }

  function onScroll() {
    var now = Date.now();
    var y = typeof window.pageYOffset === 'number' ? window.pageYOffset : (document.documentElement && document.documentElement.scrollTop) || 0;
    var dt = now - state.lastScrollT;
    if (dt > 0 && state.lastScrollT) {
      var speed = Math.abs(y - state.lastScrollY) / dt; // px/ms，快速滚动时提前预加载
      var target = speed > 1.4 ? SCROLL_AHEAD_FAST : SCROLL_AHEAD;
      state.ahead += (target - state.ahead) * 0.35;
    }
    state.lastScrollY = y;
    state.lastScrollT = now;
    if (state.scrollRaf) return;
    if (typeof window.requestAnimationFrame === 'function') {
      state.scrollRaf = window.requestAnimationFrame(onFrame) || 1;
    } else {
      onFrame();
    }
  }

  function initInfiniteScroll() {
    var sentinel = $('cfSentinel');
    if (sentinel && typeof window.IntersectionObserver === 'function') {
      state.observer = new IntersectionObserver(
        function (entries) {
          for (var i = 0; i < entries.length; i += 1) {
            if (entries[i].isIntersecting) {
              loadMore();
              break;
            }
          }
        },
        { rootMargin: SCROLL_AHEAD + 'px 0px' }
      );
      state.observer.observe(sentinel);
    }
    // 滚动 / 视口变化兜底（旧浏览器或 observer 未触发时），同时驱动进度条与速度自适应
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    var backTop = $('mpBackTop');
    if (backTop && backTop.addEventListener) {
      backTop.addEventListener('click', function () {
        var reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (typeof window.scrollTo === 'function') {
          try {
            window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
          } catch (e) {
            window.scrollTo(0, 0);
          }
        }
      });
    }
    updateScrollUi();
  }

  function resetFeed() {
    state.articles = [];
    state.total = 0;
    state.hasMore = true;
    state.loading = false;
    state.failed = false;
    state.ahead = SCROLL_AHEAD;
    state.cache = Object.create(null);
    state.lastFishId = null;
    state.randomReady = false;
    $('cfArticleGroup').innerHTML = '';
    clearSkeletons();
    loadMore();
  }

  /* ---------------- 作者浮层 ---------------- */

  function friendInfoOf(name) {
    var info = { name: name, url: '', avatar: '', posts: [] };
    var found = null;
    (state.friends || []).forEach(function (f) {
      if (!found && f.name === name) found = f;
    });
    var fallback = null;
    state.articles.forEach(function (a) {
      if (!fallback && a.author === name) fallback = a;
    });
    if (found) {
      info.url = safeUrl(found.url, '');
      info.avatar = found.avatar ? safeImg(found.avatar) : DEFAULT_AVATAR;
      if (found.posts && found.posts.length) {
        info.posts = found.posts.map(function (p) {
          return { title: p.title || '无标题', link: safeUrl(p.url, '#'), time: fmtDate(p.ts) };
        });
      }
    } else if (fallback) {
      info.avatar = fallback.avatar;
      info.url = fallback.friendUrl;
    }
    if (!info.posts.length) {
      info.posts = state.articles
        .filter(function (a) {
          return a.author === name;
        })
        .map(function (a) {
          return { title: a.title, link: a.link, time: a.createdText };
        });
    }
    if (info.url === '#') info.url = '';
    return info;
  }

  function openOverlay(name) {
    var info = friendInfoOf(name);
    var html = '<div class="cf-overshow">';
    html +=
      '<div class="cf-overshow-head">' +
      '<img class="cf-img-avatar avatar" src="' + esc(info.avatar) + '" alt="avatar" onerror="this.onerror=null;this.src=window.__MP_AVATAR">' +
      (info.url
        ? '<a href="' + esc(info.url) + '" target="_blank" rel="noopener nofollow">' + esc(name) + '</a>'
        : '<a>' + esc(name) + '</a>') +
      '</div>';
    if (info.posts.length) {
      html +=
        '<div class="cf-overshow-content">' +
        info.posts
          .map(function (p) {
            return (
              '<p><a class="cf-article-title" href="' + esc(p.link) + '" target="_blank" rel="noopener nofollow" data-title="' + esc(p.title) + '">' +
              esc(p.title) + '</a><span>' + esc(p.time) + '</span></p>'
            );
          })
          .join('') +
        '</div>';
    }
    html += '</div>';
    $('cfOvershowCard').innerHTML = html;
    $('cf-overlay').classList.add('cf-show-now');
    $('cf-overshow').classList.add('cf-show-now');
    document.body.classList.add('mp-show-overlay');
  }

  function closeOverlay() {
    $('cf-overlay').classList.remove('cf-show-now');
    $('cf-overshow').classList.remove('cf-show-now');
    document.body.classList.remove('mp-show-overlay');
  }

  /* ---------------- 数据装载 ---------------- */

  function applyShell(data) {
    state.banner = data.banner || DEFAULT_BANNER;
    state.friends = Array.isArray(data.friends) ? data.friends : [];
    state.updatedAt = Number(data.updatedAt) || Date.now();
    state.friendUrls = Object.create(null);
    state.friends.forEach(function (f) {
      if (f && f.name) state.friendUrls[f.name] = safeUrl(f.url, '');
    });
    var style = String(data.listStyle || '').trim();
    if (LIST_STYLES.indexOf(style) < 0) style = LIST_STYLES[0];
    document.body.setAttribute('data-mp-style', style);
    renderBanner();
  }

  /** 静态预览无后端时的演示数据，仅用于展示版式与滚动加载 */
  function previewDemo() {
    var now = Date.now();
    var hour = 3600 * 1000;
    var seeds = [
      ['安知鱼', 'https://anzhiy.cn/', '记录生活与折腾的博客'],
      ['张洪Heo', 'https://blog.zhheo.com/', '设计、产品与前端'],
      ['林木木', 'https://immmmm.com/', '热爱生活，记录点滴'],
      ['杜老师说', 'https://dushuo.net/', '一个爱折腾的老师'],
      ['市民小杨', 'https://yang.xx/', '前端路上的学习者'],
      ['晓轩', 'https://xiaoxuan.xx/', '代码与咖啡'],
    ];
    var titles = [
      '用 Astro 重构博客的一些记录与踩坑',
      '聊聊前端性能优化：从首屏到交互',
      '我的 2026 年度总结与新年计划',
      '如何在 VPS 上优雅地部署多个服务',
      'CSS 容器查询实战：组件级响应式',
      '读《代码整洁之道》有感',
      '从零实现一个轻量的状态管理',
      '周末骑行：城市边缘的落日',
      'Docker Compose 编排博客全家桶',
      '为什么我又双叒换了一套评论系统',
      '树莓派家庭服务器折腾小记',
      '浅色与深色模式的配色经验',
      '用 Beacon 监控博客可用性',
      '自建 RSS 阅读器：找回阅读的乐趣',
      '前端动画的十二个基本原则',
      '把博客图片迁移到对象存储',
      '我常用的 10 个效率工具',
      '从友链到朋友圈：博客生态小记',
    ];
    var friends = seeds.map(function (s, i) {
      return { id: i + 1, name: s[0], url: s[1], avatar: '', desc: s[2], posts: [], latestAt: 0 };
    });
    var summaries = [
      '这是一段用于预览版式的文章摘要，真实内容来自已通过友链的 RSS 抓取。',
      '记录一次折腾的过程与踩过的坑，希望能给同样在搭建博客的朋友一点参考。',
      '从需求拆解到实现细节，把零散的经验整理成可以复用的方法。',
      '生活不只有代码，还有路上的风景和偶尔慢下来的片刻。',
    ];
    var posts = [];
    var sortedTitles = titles.slice().sort(function () {
      return Math.random() - 0.5;
    });
    for (var i = 0; i < DEMO_PAGE_COUNT; i += 1) {
      var f = friends[i % friends.length];
      var ts = now - (i * 3 + 1) * hour - Math.floor(Math.random() * hour);
      var baseTitle = sortedTitles[i % sortedTitles.length];
      var round = Math.floor(i / sortedTitles.length);
      var title = round ? baseTitle + '（' + (round + 1) + '）' : baseTitle;
      var post = {
        id: i + 1,
        title: title,
        url: f.url,
        summary: summaries[i % summaries.length],
        // 演示封面：4 张本地渐变封面轮流用，每 4 条留 1 条无图用来展示占位块
        image: i % 4 === 3 ? '' : 'assets/images/moments-cover-' + (i % 4 + 1) + '.svg',
        publishedAt: ts,
        friend: { name: f.name, url: f.url, avatar: '' },
      };
      posts.push(post);
      if (f.posts.length < 3) {
        f.posts.push({ id: post.id, title: title, url: f.url, summary: post.summary, ts: ts });
        f.latestAt = ts;
      }
    }
    friends.sort(function (a, b) {
      return b.latestAt - a.latestAt;
    });
    return {
      banner: {
        kicker: '友链',
        title: '朋友圈',
        desc: '订阅友链最新文章',
        button_text: '友情链接',
        button_icon: '',
        button_url: '/apply',
        bg: '',
        fishing_title: '🎣 钓鱼',
        fishing_more_text: '全部友链',
        fishing_more_url: '/apply',
        pond_title: '🐟 鱼塘',
      },
      friends: friends,
      posts: posts,
      updatedAt: now,
      listStyle: 'card',
    };
  }

  function load() {
    fetch(API + '?per=3&limit=60&posts=1&_=' + Date.now(), { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('http ' + res.status);
        return res.json();
      })
      .then(function (data) {
        state.demo = false;
        state.pool = [];
        applyShell(data);
        resetFeed();
      })
      .catch(function () {
        if (PREVIEW) {
          var demo = previewDemo();
          state.demo = true;
          state.pool = buildArticles(demo.posts);
          applyShell(demo);
          resetFeed();
          return;
        }
        state.demo = false;
        state.pool = [];
        state.hasMore = false;
        state.total = 0;
        applyShell({ banner: DEFAULT_BANNER, friends: [], updatedAt: Date.now() });
        $('cfArticleGroup').innerHTML = '<div class="empty-data" style="width:100%"><div class="empty">暂时无法加载朋友动态，请稍后刷新重试</div></div>';
        updateMore();
        $('random-post').innerHTML = '<span class="mp-fishing">暂时没有可展示的朋友动态，稍后再来试试</span>';
      });
  }

  /* ---------------- 事件绑定 ---------------- */

  state.randomTimes = loadNum('fcircle_random_times', 0);
  state.randomClicks = loadNum('fcircle_random_clicks', 0);

  $('randomPostStart').addEventListener('click', function (e) {
    e.preventDefault();
    spinRandom();
  });

  $('random-post').addEventListener('click', function (e) {
    var target = e.target && e.target.closest ? e.target.closest('.random-friends-post') : null;
    if (!target) return;
    state.randomClicks += 1;
    saveNum('fcircle_random_clicks', state.randomClicks);
  });

  $('cfArticleGroup').addEventListener('click', function (e) {
    var authorBtn = e.target && e.target.closest ? e.target.closest('.moment-author') : null;
    if (!authorBtn) return;
    openOverlay(authorBtn.getAttribute('data-author') || authorBtn.textContent || '');
  });

  // 加载失败后的重试入口（滚动加载不提供"查看更多"按钮）
  $('cfMoreContainer').addEventListener('click', function (e) {
    var retry = e.target && e.target.closest ? e.target.closest('#cfRetry') : null;
    if (!retry) return;
    state.failed = false;
    loadMore();
  });
  $('cfMoreContainer').addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var retry = e.target && e.target.closest ? e.target.closest('#cfRetry') : null;
    if (!retry) return;
    e.preventDefault();
    state.failed = false;
    loadMore();
  });

  $('cf-overlay').addEventListener('click', closeOverlay);
  $('cfOvershowClose').addEventListener('click', closeOverlay);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeOverlay();
  });

  initInfiniteScroll();
  load();
})();
