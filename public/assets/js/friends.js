/*!
 * Beacon 友链墙 0.14.0 — 渲染后台里的友链，按「近一年发文数」自动分组；
 * 头图文案（小字 / 大标题 / 两个按钮的文字与申请链接）、头像走马灯开关与头图背景图读后台友链墙配置
 * （wall.hero_kicker / hero_title / hero_random_text / hero_apply_text / hero_apply_url / hero_avatars / hero_bg）；
 * 顶部是安知鱼风头图（背景图 + 渐变遮罩 + 标题 + 随机访问 / 申请友链 + 两排头像滚动墙），下面是「🎣 钓鱼」随机友链文章
 * （标题旁有刷新按钮与「全部友链」入口，后者跳博客的朋友圈页 /friends/；点刷新先转圈显示「钓鱼中…」，约 0.65s 后换一篇、换一句开场白），
 * 再往下是带 emoji 与副文案的分组卡片，页尾是内嵌的申请表单
 *
 * 设计原则：DOM 与主题的友链模板逐字对齐（mint / Butterfly 5.7.2 的 flink.ejs），
 * 所以样式、hover、暗色、响应式全部由主题的 flink.css 接管，这里一行样式都不重复写。
 * 只有确认页面上没有任何 flink 样式时，才注入一份等价兜底；角标/小黑屋/钓鱼/头图/申请按钮的样式单独注入。
 *
 * 用法（放在友情链接页正文里）：
 *   <div data-friends data-apply></div>
 * 上面那一行 beacon.js 会自动发现并渲染。
 *
 * 可选参数：
 *   data-apply              （头图右上角加「申请友链」按钮，并在友链墙底部渲染申请表单；点按钮滚动到表单）
 *   data-apply-link         （只加按钮，按钮打开独立的 /apply 页面，不在页内渲染表单）
 *   data-title="..."        头图大标题，默认「与数百名博主无限进步」
 *   data-kicker="..."       头图小字，默认「友情链接」；写 data-kicker=" " 可隐藏
 *   data-no-hero            不要顶部头图（只渲染分组卡片，恢复旧版朴素样式）
 *   data-no-avatars         头图里不显示两排头像走马灯（后台「友链墙分组标准」里也有同样开关）
 *   data-no-fishing         不要「🎣 钓鱼」随机友链文章区块
 *   data-limit="60"         最多显示几个（不含小黑屋）
 *   data-layout="card"      16:9 封面卡版式（默认 list 横条卡）
 *   data-theme-css="/css/layout/flink.css"  强制引入某份主题样式表
 *   data-palette="#E6F1FB,#FBEAF0|#E1F5EE,#E6F1FB"  覆盖首字渐变配色
 *
 * 分组规则（默认值，后台「友链巡检 → 友链墙分组标准」可改，接口 /api/e/friends.json 的 wall 下发）：
 *   近 365 天发文数 ≥ 20 / ≥ 10 / ≥ 5 / ≥ 1 / = 0 → 五档组名 + emoji + 副文案
 *   在线但拿不到 RSS（或 RSS 超过 7 天没抓成功）→ 周游列国中 🌍
 *   连续失联超过 hole_days（默认 7 天）→ 进小黑屋（页底折叠区）；未满的小黑屋天数留在原组，角标显示「失联 N 天」
 *   卡片右上角：可访问的显示测速结果（<500ms 绿 / <1500ms 橙 / 更慢 红）
 */
(function () {
  'use strict';

  if (window.BeaconFriends) return;

  var script =
    document.currentScript ||
    (function () {
      var all = document.getElementsByTagName('script');
      for (var i = all.length - 1; i >= 0; i -= 1) {
        if (/\/e\/friends\.js(\?|$)/.test(all[i].src)) return all[i];
      }
      return null;
    })();

  var DATA = script && script.getAttribute('data-server');
  var SERVER = DATA
    ? DATA.replace(/\/+$/, '')
    : script && script.src
      ? new URL(script.src).origin
      : location.origin;

  var TARGET = (script && script.getAttribute('data-target')) || '[data-friends]';
  var EXTRA_STYLE_ID = 'beacon-friends-extra-style';

  /* 默认分组标准，与 server/friends.js 的 WALL_DEFAULT 保持一致（接口未下发时兜底） */
  var WALL_DEFAULT = {
    tiers: [
      { min: 20, name: '生产队的驴', emoji: '🐴', desc: '劳模级更新，值得常来' },
      { min: 10, name: '稳定输出中', emoji: '⚙️', desc: '稳定产出，内容常新' },
      { min: 5, name: '间歇性发作', emoji: '⚡', desc: '灵感来了就更一篇' },
      { min: 1, name: '诈尸式更新', emoji: '🧟', desc: '常年潜水，偶尔冒泡' },
      { min: 0, name: '已金盆洗手', emoji: '🧼', desc: '已经封笔，江湖再见' },
    ],
    roam: '周游列国中',
    roam_emoji: '🌍',
    roam_desc: '暂时取不到 RSS，去向成谜',
    hole_emoji: '👻',
    hole_days: 7,
    hero_kicker: '友情链接',
    hero_title: '与数百名博主无限进步',
    hero_random_text: '随机访问',
    hero_apply_text: '申请友链',
    hero_apply_icon: '',
    hero_apply_url: '#bf-apply',
    hero_avatars: true,
    hero_bg: '',
  };

  /* 「🎣 钓鱼」区块：标题下一张卡片，随机推荐一篇友链文章；点刷新先显示「钓鱼中…」，随后换一篇、换一句开场白。
   * 每句都以「它是 / 看了 / 读 / 发现了…」这类动词或判断收尾，后面直接接统一后缀「来自友链 X 的文章：标题」 */
  var FISHING_TITLE = '🎣 钓鱼';
  var FISHING_ALL_TEXT = '全部友链';
  var FISHING_ALL_HREF = '/friends/';
  var FISHING_LOADING_TEXT = '钓鱼中…';
  var FISHING_DELAY = 650;
  var FISHING_LINES = [
    '今日被一篇文章顶上了微博热搜，它是',
    '你真正是谁并不重要，重要的是你看没看过',
    '今年的高考满分作文是',
    '考古队在秦始皇陵旁边挖出了',
    '外星人学习地球文化，落地时被你塞了',
    '隔壁家的孩子数学考了满分，都是因为看了',
    '从图书馆顶层的角落里发现了闪着金光的',
    '修炼渡劫成功，还好提前看了',
    '科考队在南极大陆发现了被冰封的',
    '新版语文书拟增加一篇熟读并背诵的',
    '三十年河东，三十年河西，莫欺我没有看过',
    '踏破铁鞋无觅处，得来全靠',
    '人生无常，大肠包小肠，小肠包住了',
    '请问你的梦想是什么？我的梦想是能读到',
    '读什么才能增智慧？当然是读',
    '你抽到了传说文章！它是',
    '熬夜刷博客的人，多半刷到过',
    '朋友问我最近在忙什么，我说在研读',
  ];
  var REFRESH_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v5h-5"/></svg>';

  /* 顶部头图文案默认值（可用容器上的 data-title / data-kicker 覆盖，data-no-hero 关掉整个头图） */
  var HERO_TITLE_DEFAULT = '与数百名博主无限进步';
  var HERO_KICKER_DEFAULT = '友情链接';
  var HERO_RANDOM_DEFAULT = '随机访问';
  var HERO_APPLY_DEFAULT = '申请友链';
  /* 头图默认背景图（后台未配置 wall.hero_bg 时使用；hero_bg='none' 则回到白底渐变卡片） */
  var HERO_BG_DEFAULT = '/assets/images/friends-hero.jpg';
  var PLANE_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.4 20.4l17.45-7.48a1 1 0 0 0 0-1.84L3.4 3.6a.993.993 0 0 0-1.39.91L2 9.12c0 .5.37.93.87.99L17 12 2.87 13.88c-.5.07-.87.5-.87 1l.01 4.61c0 .71.73 1.2 1.39.91z"/></svg>';

  /* 主题 cover.palette 的默认值（低饱和双色，按站名哈希取一组） */
  var PALETTE = [
    ['#E6F1FB', '#FBEAF0'],
    ['#E1F5EE', '#E6F1FB'],
    ['#FBEAF0', '#FAEEDA'],
    ['#E6F1FB', '#E1F5EE'],
    ['#FAEEDA', '#E1F5EE'],
    ['#EEEDFE', '#E6F1FB'],
  ];

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /** 校验接口下发的分组标准；任何一项不合格就整体退回默认 */
  function normalizeWall(raw) {
    var fallback = {
      tiers: WALL_DEFAULT.tiers.map(function (t) {
        return { min: t.min, name: t.name, emoji: t.emoji, desc: t.desc };
      }),
      roam: WALL_DEFAULT.roam,
      roam_emoji: WALL_DEFAULT.roam_emoji,
      roam_desc: WALL_DEFAULT.roam_desc,
      hole_emoji: WALL_DEFAULT.hole_emoji,
      hole_days: WALL_DEFAULT.hole_days,
      hero_kicker: WALL_DEFAULT.hero_kicker,
      hero_title: WALL_DEFAULT.hero_title,
      hero_random_text: WALL_DEFAULT.hero_random_text,
      hero_apply_text: WALL_DEFAULT.hero_apply_text,
      hero_apply_icon: WALL_DEFAULT.hero_apply_icon,
      hero_apply_url: WALL_DEFAULT.hero_apply_url,
      hero_avatars: WALL_DEFAULT.hero_avatars,
      hero_bg: WALL_DEFAULT.hero_bg,
    };
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.tiers) || raw.tiers.length !== WALL_DEFAULT.tiers.length) {
      return fallback;
    }
    var tiers = [];
    for (var i = 0; i < raw.tiers.length; i += 1) {
      var t = raw.tiers[i] || {};
      var name = String(t.name == null ? '' : t.name).trim();
      var min = Math.round(Number(t.min));
      if (!name || !isFinite(min) || min < 0) return fallback;
      var emoji = String(t.emoji == null ? '' : t.emoji).trim() || WALL_DEFAULT.tiers[i].emoji;
      var desc = t.desc == null ? WALL_DEFAULT.tiers[i].desc : String(t.desc).replace(/\s+/g, ' ').trim();
      if (desc.length > 40) desc = desc.slice(0, 40);
      tiers.push({ min: min, name: name, emoji: emoji, desc: desc });
    }
    for (var j = 0; j < tiers.length - 1; j += 1) {
      if (tiers[j].min <= tiers[j + 1].min) return fallback;
    }
    var roam = String(raw.roam == null ? '' : raw.roam).trim() || WALL_DEFAULT.roam;
    var roamEmoji = String(raw.roam_emoji == null ? '' : raw.roam_emoji).trim() || WALL_DEFAULT.roam_emoji;
    var roamDesc = raw.roam_desc == null ? WALL_DEFAULT.roam_desc : String(raw.roam_desc).replace(/\s+/g, ' ').trim();
    if (roamDesc.length > 40) roamDesc = roamDesc.slice(0, 40);
    var holeEmoji = String(raw.hole_emoji == null ? '' : raw.hole_emoji).trim() || WALL_DEFAULT.hole_emoji;
    var hole = Math.round(Number(raw.hole_days));
    if (!isFinite(hole) || hole < 1) hole = WALL_DEFAULT.hole_days;
    var heroKicker = raw.hero_kicker == null ? WALL_DEFAULT.hero_kicker : String(raw.hero_kicker).replace(/\s+/g, ' ').trim() || WALL_DEFAULT.hero_kicker;
    if (heroKicker.length > 16) heroKicker = heroKicker.slice(0, 16);
    var heroTitle = raw.hero_title == null ? WALL_DEFAULT.hero_title : String(raw.hero_title).replace(/\s+/g, ' ').trim() || WALL_DEFAULT.hero_title;
    if (heroTitle.length > 30) heroTitle = heroTitle.slice(0, 30);
    var heroRandomText = raw.hero_random_text == null ? WALL_DEFAULT.hero_random_text : String(raw.hero_random_text).replace(/\s+/g, ' ').trim() || WALL_DEFAULT.hero_random_text;
    if (heroRandomText.length > 10) heroRandomText = heroRandomText.slice(0, 10);
    var heroApplyText = raw.hero_apply_text == null ? WALL_DEFAULT.hero_apply_text : String(raw.hero_apply_text).replace(/\s+/g, ' ').trim() || WALL_DEFAULT.hero_apply_text;
    if (heroApplyText.length > 10) heroApplyText = heroApplyText.slice(0, 10);
    var heroApplyIcon = raw.hero_apply_icon == null ? '' : String(raw.hero_apply_icon).trim();
    if (Array.from(heroApplyIcon).length > 4) heroApplyIcon = '';
    var heroApplyUrl = raw.hero_apply_url == null ? WALL_DEFAULT.hero_apply_url : String(raw.hero_apply_url).trim();
    if (heroApplyUrl && (heroApplyUrl.length > 300 || !/^(https?:\/\/[^\s]+|\/[^\s]*|#[^\s]+)$/i.test(heroApplyUrl))) heroApplyUrl = '';
    var heroAvatars = raw.hero_avatars !== false;
    var heroBg = raw.hero_bg == null ? '' : String(raw.hero_bg).trim();
    if (heroBg !== 'none' && heroBg && !/^(https?:\/\/|\/)[^\s"'<>\\]+$/i.test(heroBg)) heroBg = '';
    if (heroBg.length > 600) heroBg = '';
    return {
      tiers: tiers,
      roam: roam,
      roam_emoji: roamEmoji,
      roam_desc: roamDesc,
      hole_emoji: holeEmoji,
      hole_days: hole,
      hero_kicker: heroKicker,
      hero_title: heroTitle,
      hero_random_text: heroRandomText,
      hero_apply_text: heroApplyText,
      hero_apply_icon: heroApplyIcon,
      hero_apply_url: heroApplyUrl,
      hero_avatars: heroAvatars,
      hero_bg: heroBg,
    };
  }

  /** 与 mint_cover_colors 完全一致：hash * 31 + code，>>> 0 后取模 */
  function coverColors(name, palette) {
    var key = String(name || '');
    var hash = 0;
    for (var i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
    var pair = palette[hash % palette.length];
    return Array.isArray(pair) && pair.length >= 2 ? pair : palette[0];
  }

  function parsePalette(raw) {
    if (!raw) return PALETTE;
    var groups = String(raw).split('|');
    var out = [];
    for (var i = 0; i < groups.length; i += 1) {
      var pair = groups[i].split(',').map(function (s) {
        return s.trim();
      });
      if (pair.length >= 2 && pair[0] && pair[1]) out.push([pair[0], pair[1]]);
    }
    return out.length ? out : PALETTE;
  }

  /** 对方头像可能写成 /avatar.png，要按对方站点解析，不能按本站 */
  function absUrl(raw, base) {
    var value = String(raw || '').trim();
    if (!value) return '';
    if (/^data:/i.test(value)) return value;
    if (/^https?:\/\//i.test(value)) return value;
    if (value.indexOf('//') === 0) return 'https:' + value;
    try {
      return new URL(value, base).toString();
    } catch (err) {
      return '';
    }
  }

  /** 头像挂了换成首字图；仍是 <img>，保主题的圆形裁切与 hover 放大 */
  function initialImage(name, colors) {
    var ch = String(name || '?').trim().charAt(0).toUpperCase();
    var svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="88" height="88" viewBox="0 0 88 88">' +
      '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0" stop-color="' + colors[0] + '"/><stop offset="1" stop-color="' + colors[1] + '"/>' +
      '</linearGradient></defs><rect width="88" height="88" fill="url(#g)"/>' +
      '<text x="44" y="58" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif" ' +
      'font-size="40" font-weight="700" fill="rgba(42,45,74,.5)" text-anchor="middle">' +
      esc(ch) +
      '</text></svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  // ---------- 主题样式探测 ----------

  function rulesHaveFlink(list) {
    if (!list) return false;
    for (var i = 0; i < list.length; i += 1) {
      var rule = list[i];
      try {
        if (rule.selectorText && rule.selectorText.indexOf('flink') > -1) return true;
        if (rule.cssRules && rulesHaveFlink(rule.cssRules)) return true;
      } catch (err) {
        /* 个别规则读不到就跳过 */
      }
    }
    return false;
  }

  function sheetsHaveFlink() {
    var sheets = document.styleSheets;
    for (var i = 0; i < sheets.length; i += 1) {
      // 别把自己注入的角标/小黑屋样式当成「主题已有 flink 样式」
      var owner = sheets[i].ownerNode;
      if (owner && owner.id && owner.id.indexOf('beacon-friends') === 0) continue;
      var rules = null;
      try {
        rules = sheets[i].cssRules;
      } catch (err) {
        continue; // 跨域样式表读不到，交给探针
      }
      if (rulesHaveFlink(rules)) return true;
    }
    return false;
  }

  /** 样式表读不到时用探针：主题给 .flink-list 设了 grid */
  function probeFlink() {
    var box = document.createElement('div');
    box.className = 'flink-list';
    box.style.cssText = 'position:absolute;left:-9999px;top:0;width:10px;height:10px;';
    document.body.appendChild(box);
    var css = window.getComputedStyle(box);
    var hit = css.display !== 'block' || css.gap !== 'normal';
    box.parentNode.removeChild(box);
    return hit;
  }

  function detectTheme() {
    try {
      if (sheetsHaveFlink()) return 'theme';
    } catch (err) {
      /* 忽略 */
    }
    try {
      if (probeFlink()) return 'theme';
    } catch (err) {
      /* 忽略 */
    }
    return 'self';
  }

  /** 手动指定样式表时，先试着引一次；引不到就退到内置兜底 */
  function ensureThemeCss(href) {
    if (!href) return;
    if (document.querySelector('link[href*="' + href.replace(/["'\\]/g, '') + '"]')) return;
    var link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    document.head.appendChild(link);
  }

  // ---------- 友链墙整套样式（始终注入；.beacon-flink 前缀压过主题自带的 .flink-* 规则） ----------
  // 主题的 #article-container h2 / p / img 是 ID 选择器，抬不过，所以标题用 !important 重置，
  // 组件内部不用 <p>、图片宽高用 !important 兜底。

  function injectExtraStyle() {
    if (document.getElementById(EXTRA_STYLE_ID)) return;
    var css =
      '.beacon-flink{margin-bottom:8px}' +
      '.beacon-flink .flink-group{margin-top:40px}' +
      '.beacon-flink .flink-group:first-child{margin-top:4px}' +
      '.beacon-flink .flink-group-head{margin:0 0 14px}' +
      '.beacon-flink .flink-group-title{display:flex!important;align-items:center;gap:8px;' +
      'margin:0!important;padding:0!important;border:0!important;font-size:21px!important;font-weight:700!important;' +
      'line-height:1.4!important;color:var(--text-heading,inherit)}' +
      '.beacon-flink .flink-group-count{display:inline-flex;align-items:center;flex:0 0 auto;padding:1px 8px;border-radius:999px;' +
      'background:var(--bg-subtle,rgba(128,128,128,.1));color:var(--text-muted,rgba(128,128,128,.9));' +
      'font-family:inherit;font-size:12px;font-weight:500;line-height:1.7;font-variant-numeric:tabular-nums}' +
      '.beacon-flink .flink-group-desc{margin:5px 0 0;font-size:12.5px;line-height:1.6;color:var(--text-faint,rgba(128,128,128,.78))}' +
      '.beacon-flink .flink-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,280px),1fr));gap:14px}' +
      '.beacon-flink .flink-item{position:relative;display:flex;align-items:center;gap:12px;min-height:0;' +
      'padding:14px 16px;border:1px solid var(--line,rgba(128,128,128,.16));border-radius:var(--radius-card,16px);' +
      'background:var(--bg-card,#fff);color:inherit;text-decoration:none;' +
      'box-shadow:0 1px 2px rgba(15,23,42,.03),0 6px 16px rgba(15,23,42,.04);' +
      'overflow:hidden;transition:background .25s,border-color .25s,box-shadow .25s,transform .25s}' +
      '.beacon-flink .flink-item:hover{background:var(--bg-card,#fff);' +
      'border-color:rgba(128,128,128,.34);transform:translateY(-2px);' +
      'box-shadow:0 2px 4px rgba(15,23,42,.04),0 12px 26px rgba(15,23,42,.09)}' +
      '.beacon-flink .flink-item-avatar{flex:0 0 48px;width:48px;height:48px;border-radius:50%;' +
      'overflow:hidden;display:block;background:var(--bg-card,#fff);' +
      'box-shadow:0 0 0 1px var(--line,rgba(128,128,128,.2))}' +
      '.beacon-flink .flink-item-avatar img{display:block;width:100%!important;height:100%!important;' +
      'border-radius:0!important;object-fit:cover;transition:transform .4s}' +
      '.beacon-flink .flink-item:hover .flink-item-avatar img{transform:scale(1.08)}' +
      '.beacon-flink .flink-item-body{flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:12px}' +
      '.beacon-flink .flink-item-text{min-width:0;display:flex;flex-direction:column;gap:3px}' +
      '.beacon-flink .flink-item-name{flex:1 1 auto;min-width:0;font-size:15px;font-weight:600;line-height:1.5;padding-right:64px;' +
      'color:var(--text-heading,inherit);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
      '.beacon-flink .flink-item:hover .flink-item-name{color:var(--brand,inherit)}' +
      '.beacon-flink .flink-item-desc{flex:1 1 auto;min-width:0;font-size:12.5px;line-height:1.55;' +
      'color:var(--text-muted,rgba(128,128,128,.9));white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
      '.beacon-flink .flink-item-cover{display:none}' +
      '.beacon-flink .flink-item-mark{display:grid;place-items:center;width:100%;height:100%;' +
      'background-image:linear-gradient(135deg,var(--gen-a,#E9E6FF),var(--gen-b,#DCF5FA));' +
      'color:rgba(42,45,74,.45);font-size:16px;font-weight:700;line-height:1;user-select:none}' +
      '.beacon-flink .flink-list--card{grid-template-columns:repeat(auto-fill,minmax(min(100%,230px),1fr))}' +
      '.beacon-flink .flink-list--card .flink-item{flex-direction:column;align-items:stretch;gap:0;padding:0}' +
      '.beacon-flink .flink-list--card .flink-item-cover{display:block;position:relative;aspect-ratio:16 / 9;overflow:hidden}' +
      '.beacon-flink .flink-list--card .flink-item-cover .flink-item-mark{position:absolute;inset:0;font-size:40px}' +
      '.beacon-flink .flink-list--card .flink-item-cover .flink-item-shot{position:absolute;inset:0;display:block;' +
      'width:100%!important;height:100%!important;border-radius:0!important;object-fit:cover}' +
      '.beacon-flink .flink-list--card .flink-item-body{padding:10px 12px;gap:10px}' +
      '.beacon-flink .flink-list--card .flink-item-avatar{flex-basis:32px;width:32px;height:32px}' +
      '.beacon-flink .flink-list--card .flink-item-name{padding-right:0}' +
      '.beacon-flink .flink-list--card .flink-item-desc{display:none}' +
      '.beacon-flink .flink-empty{padding:22px 24px;border:1px dashed var(--line,rgba(128,128,128,.3));' +
      'border-radius:var(--radius-card,16px);background:var(--bg-subtle,rgba(128,128,128,.06));' +
      'color:var(--text-muted,rgba(128,128,128,.9));font-size:13.5px;line-height:1.9}' +
      '.beacon-flink .flink-badge{position:absolute;top:10px;right:12px;z-index:1;display:inline-flex;' +
      'align-items:center;padding:1px 8px;border-radius:999px;font-size:10.5px;font-weight:600;' +
      'line-height:1.7;white-space:nowrap;font-variant-numeric:tabular-nums;letter-spacing:.2px;' +
      'background:var(--bg-subtle,#f1f3f8);pointer-events:none}' +
      '.beacon-flink .flink-badge.is-fast{color:#15803d}' +
      '.beacon-flink .flink-badge.is-mid{color:#b45309}' +
      '.beacon-flink .flink-badge.is-slow{color:#dc2626}' +
      '.beacon-flink .flink-badge.is-down{color:#64748b}' +
      '.beacon-flink .flink-list--card .flink-badge{top:8px;right:8px;background:rgba(255,255,255,.92)}' +
      // 「🎣 钓鱼」随机友链文章
      '.beacon-flink .bf-fishing{margin:0 0 10px}' +
      '.beacon-flink .bf-fishing-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 8px}' +
      '.beacon-flink .bf-fishing-head-left{display:flex;align-items:center;gap:4px;min-width:0}' +
      '.beacon-flink .bf-fishing-title{margin:0!important;padding:0!important;border:0!important;' +
      'font-size:17px!important;font-weight:700!important;line-height:1.5!important;color:var(--text-heading,inherit)}' +
      '.beacon-flink .bf-fishing-all{flex:none;font-size:13px;font-weight:500;line-height:1.5;color:var(--text-muted,rgba(128,128,128,.9))!important;' +
      'text-decoration:none!important;border:0!important;background:none!important;padding:0!important;transition:color .2s}' +
      '.beacon-flink .bf-fishing-all:hover{color:var(--brand,inherit)!important}' +
      '.beacon-flink .bf-fishing-refresh{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;' +
      'padding:0;border:0;border-radius:50%;background:transparent;color:var(--text-muted,rgba(128,128,128,.9));' +
      'cursor:pointer;transition:background .2s,color .2s}' +
      '.beacon-flink .bf-fishing-refresh:hover{background:var(--bg-subtle,rgba(128,128,128,.1));color:var(--brand,inherit)}' +
      '.beacon-flink .bf-fishing-refresh svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:2;' +
      'stroke-linecap:round;stroke-linejoin:round}' +
      '.beacon-flink .bf-fishing-refresh.is-spin svg{animation:bf-spin .5s ease}' +
      '.beacon-flink .bf-fishing-refresh.is-loading svg{animation:bf-spin .8s linear infinite}' +
      '.beacon-flink .bf-fishing-loading{color:var(--text-muted,rgba(128,128,128,.9));animation:bf-pulse 1s ease-in-out infinite}' +
      '.beacon-flink .bf-fishing-card{margin:0;padding:15px 20px;border-radius:var(--radius-card,14px);' +
      'background:var(--bg-card,#fff);border:1px solid var(--line,rgba(128,128,128,.14));' +
      'box-shadow:0 1px 2px rgba(15,23,42,.03),0 6px 18px rgba(15,23,42,.04);' +
      'font-size:13.5px;line-height:1.85;color:var(--text-body,inherit)}' +
      '.beacon-flink .bf-fishing-card b{font-weight:600;color:var(--text-heading,inherit)}' +
      '.beacon-flink .bf-fishing-link{color:inherit;font-weight:600;text-decoration:none;' +
      'border-bottom:1px solid var(--c-border-strong,rgba(128,128,128,.42));transition:color .2s,border-color .2s}' +
      '.beacon-flink .bf-fishing-link:hover{color:var(--brand,inherit);border-bottom-color:var(--brand,currentColor)}' +
      // 底部申请链接 / 小黑屋
      '.beacon-flink .flink-apply{margin:26px 0 0;font-size:13px;color:var(--text-muted,rgba(128,128,128,.9))}' +
      '.beacon-flink .flink-apply a{display:inline-flex;align-items:center;gap:6px;padding:8px 18px;' +
      'border-radius:999px;border:1px solid var(--line,rgba(128,128,128,.34));' +
      'color:inherit;text-decoration:none;transition:border-color .2s,color .2s}' +
      '.beacon-flink .flink-apply a:hover{border-color:var(--brand,rgba(128,128,128,.7));color:var(--brand,inherit)}' +
      '.beacon-flink .flink-hole{margin-top:34px;border:1px dashed var(--line,rgba(128,128,128,.32));' +
      'border-radius:var(--radius-card,16px);background:var(--bg-subtle,rgba(128,128,128,.06));padding:11px 14px}' +
      '.beacon-flink .flink-hole summary{cursor:pointer;display:flex;align-items:center;gap:8px;list-style:none;' +
      'font-size:13.5px;font-weight:600;color:var(--text-muted,rgba(128,128,128,.95));user-select:none}' +
      '.beacon-flink .flink-hole summary::-webkit-details-marker{display:none}' +
      '.beacon-flink .flink-hole summary::after{content:"展开";margin-left:auto;font-weight:400;font-size:12px;opacity:.7}' +
      '.beacon-flink .flink-hole[open] summary::after{content:"收起"}' +
      '.beacon-flink .flink-hole .flink-group-count{padding:1px 8px;border-radius:999px;' +
      'background:var(--brand-tint,rgba(128,128,128,.14));color:var(--brand,inherit);' +
      'font-size:12px;font-weight:500;line-height:1.7}' +
      '.beacon-flink .flink-hole-list{list-style:none;margin:12px 0 0;padding:0;display:grid;' +
      'grid-template-columns:repeat(auto-fill,minmax(min(100%,190px),1fr));gap:6px 18px}' +
      '.beacon-flink .flink-hole-item{display:flex;align-items:baseline;justify-content:space-between;gap:10px;' +
      'font-size:12.5px;color:var(--text-muted,rgba(128,128,128,.9));min-width:0;margin:0}' +
      '.beacon-flink .flink-hole-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.beacon-flink .flink-hole-days{flex:none;color:var(--text-faint,rgba(128,128,128,.7));font-variant-numeric:tabular-nums}' +
      // 顶部头图（安知鱼风）
      '@keyframes bf-spin{to{transform:rotate(360deg)}}' +
      '@keyframes bf-pulse{0%,100%{opacity:.55}50%{opacity:1}}' +
      '@keyframes bf-marquee{from{transform:translateX(0)}to{transform:translateX(-50%)}}' +
      '.beacon-flink .bf-hero{position:relative;margin:0 0 24px;padding:32px 32px 22px;border-radius:var(--radius-card,18px);' +
      'background:var(--bg-card,#fff);border:1px solid var(--line,rgba(128,128,128,.14));' +
      'box-shadow:0 10px 30px rgba(31,41,55,.06);overflow:hidden}' +
      '.beacon-flink .bf-hero-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px 18px;flex-wrap:wrap}' +
      '.beacon-flink .bf-hero-kicker{margin:0 0 8px;font-size:13px;line-height:1.6;letter-spacing:.08em;color:var(--text-faint,rgba(128,128,128,.85))}' +
      '.beacon-flink .bf-hero-title{margin:0!important;padding:0!important;border:0!important;' +
      'font-size:clamp(28px,3.6vw,40px)!important;line-height:1.22!important;font-weight:800!important;letter-spacing:.01em;' +
      'background:linear-gradient(90deg,#3b82f6 0%,#8b5cf6 48%,#ec4899 100%);-webkit-background-clip:text;background-clip:text;' +
      '-webkit-text-fill-color:transparent;color:transparent}' +
      '.beacon-flink .bf-hero-actions{display:flex;align-items:center;gap:10px;flex:none;padding-top:4px}' +
      '.beacon-flink .bf-hero-btn{display:inline-flex;align-items:center;gap:6px;padding:10px 18px;border-radius:999px;' +
      'border:1px solid var(--line,rgba(128,128,128,.18));' +
      'font-size:13.5px;font-weight:600;line-height:1.4;cursor:pointer;text-decoration:none;white-space:nowrap;font-family:inherit;' +
      'background:var(--bg-card,#fff);color:var(--text-heading,inherit);box-shadow:0 1px 2px rgba(15,23,42,.04);' +
      'transition:transform .2s,box-shadow .2s,background .2s,border-color .2s}' +
      '.beacon-flink .bf-hero-btn:hover{transform:translateY(-1px);box-shadow:0 6px 16px rgba(31,41,55,.1);border-color:rgba(128,128,128,.3)}' +
      '.beacon-flink .bf-hero-btn svg{width:14px;height:14px;fill:currentColor;flex:none}' +
      '.beacon-flink .bf-hero-btn .bf-hero-ico{font-size:14px;line-height:1;flex:none}' +
      '.beacon-flink .bf-hero-btn.is-primary{background:#1f2937;border-color:#1f2937;color:#fff;box-shadow:0 6px 16px rgba(31,41,55,.18)}' +
      '.beacon-flink .bf-hero-btn.is-primary:hover{background:#111827;border-color:#111827}' +
      // 头图背景图模式：整块（含头像走马灯）铺背景图，叠深色渐变保证白字可读
      '.beacon-flink .bf-hero.has-bg{background-color:#16233f;background-image:var(--bf-hero-bg);background-size:cover;background-position:center;background-repeat:no-repeat;' +
      'border-color:rgba(255,255,255,.12);box-shadow:0 18px 44px -20px rgba(15,23,42,.5)}' +
      '.beacon-flink .bf-hero.has-bg::before{content:"";position:absolute;inset:0;pointer-events:none;' +
      'background:linear-gradient(180deg,rgba(8,15,38,.62) 0%,rgba(8,15,38,.34) 34%,rgba(8,15,38,.12) 54%,rgba(8,15,38,.62) 100%)}' +
      '.beacon-flink .bf-hero.has-bg .bf-hero-head,.beacon-flink .bf-hero.has-bg .bf-avatars{position:relative;z-index:1}' +
      '.beacon-flink .bf-hero.has-bg .bf-hero-kicker{color:rgba(255,255,255,.9);text-shadow:0 1px 10px rgba(6,12,32,.5)}' +
      '.beacon-flink .bf-hero.has-bg .bf-hero-title{background:none!important;-webkit-text-fill-color:#fff!important;color:#fff!important;' +
      'text-shadow:0 2px 18px rgba(6,12,32,.45)}' +
      '.beacon-flink .bf-hero.has-bg .bf-hero-btn{background:rgba(255,255,255,.16);border-color:rgba(255,255,255,.36);color:#fff;' +
      '-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);box-shadow:0 4px 14px rgba(6,12,32,.22)}' +
      '.beacon-flink .bf-hero.has-bg .bf-hero-btn:hover{background:rgba(255,255,255,.26);border-color:rgba(255,255,255,.58);box-shadow:0 8px 20px rgba(6,12,32,.32)}' +
      '.beacon-flink .bf-hero.has-bg .bf-hero-btn.is-primary{background:#fff;border-color:#fff;color:#16223d;box-shadow:0 8px 20px rgba(6,12,32,.28)}' +
      '.beacon-flink .bf-hero.has-bg .bf-hero-btn.is-primary:hover{background:#eef3fa;border-color:#eef3fa;color:#0f172a}' +
      '.beacon-flink .bf-hero.has-bg .bf-avatars{margin-top:28px}' +
      '.beacon-flink .bf-hero.has-bg .bf-avatar{box-shadow:0 0 0 2px rgba(255,255,255,.88),0 8px 18px rgba(6,12,32,.35)}' +
      '.beacon-flink .bf-hero.has-bg .bf-avatar:hover{box-shadow:0 0 0 2px #fff,0 12px 24px rgba(6,12,32,.45)}' +
      '.beacon-flink .bf-hero.has-bg .bf-avatar-mark{background-image:linear-gradient(135deg,var(--gen-a,#E9E6FF),var(--gen-b,#DCF5FA))}' +
      '.beacon-flink .bf-avatars{margin:24px -32px 0;display:flex;flex-direction:column;gap:14px;overflow:hidden}' +
      '.beacon-flink .bf-avatars-row{overflow:hidden}' +
      '.beacon-flink .bf-avatars-track{display:flex;width:max-content;animation:bf-marquee 46s linear infinite;will-change:transform}' +
      '.beacon-flink .bf-avatars-track.is-reverse{animation-direction:reverse;animation-duration:54s}' +
      '.beacon-flink .bf-avatars:hover .bf-avatars-track{animation-play-state:paused}' +
      '.beacon-flink .bf-half{display:flex;gap:14px;padding-right:14px}' +
      '.beacon-flink .bf-avatar{flex:none;display:block;width:84px;height:84px;border-radius:50%;overflow:hidden;' +
      'background:var(--bg-subtle,#f1f3f8);box-shadow:0 0 0 1px rgba(128,128,128,.12),0 6px 16px rgba(31,41,55,.1);' +
      'transition:transform .25s,box-shadow .25s}' +
      '.beacon-flink .bf-avatar:hover{transform:scale(1.06);box-shadow:0 0 0 1px rgba(128,128,128,.2),0 10px 22px rgba(31,41,55,.16)}' +
      '.beacon-flink .bf-avatar img{display:block;width:100%!important;height:100%!important;border-radius:0!important;object-fit:cover}' +
      '.beacon-flink .bf-avatar-mark{display:grid;place-items:center;width:100%;height:100%;font-size:30px;font-weight:700;color:rgba(42,45,74,.55);' +
      'background-image:linear-gradient(135deg,var(--gen-a,#E9E6FF),var(--gen-b,#DCF5FA))}' +
      '.beacon-flink .bf-apply{margin:28px 0 0;padding:26px 28px 24px;border-radius:var(--radius-card,18px);' +
      'background:var(--bg-card,#fff);border:1px solid var(--line,rgba(128,128,128,.14));box-shadow:0 10px 30px rgba(31,41,55,.06);scroll-margin-top:86px}' +
      '@media (max-width:689px){' +
      '.beacon-flink .flink-group-title{font-size:19px!important}' +
      '.beacon-flink .bf-fishing-card{padding:13px 16px;font-size:13px}' +
      '.beacon-flink .bf-hero{padding:22px 18px 16px;margin-bottom:20px}' +
      '.beacon-flink .bf-hero-title{font-size:clamp(24px,7vw,30px)!important}' +
      '.beacon-flink .bf-hero-actions{padding-top:0}.beacon-flink .bf-hero-btn{padding:8px 14px;font-size:12.5px}' +
      '.beacon-flink .bf-avatars{margin:18px -18px 0;gap:10px}.beacon-flink .bf-avatar{width:58px;height:58px}' +
      '.beacon-flink .bf-avatar-mark{font-size:22px}' +
      '.beacon-flink .bf-half{gap:10px;padding-right:10px}' +
      '.beacon-flink .bf-apply{padding:20px 18px 18px;margin-top:22px}}' +
      '@media (prefers-reduced-motion:reduce){.beacon-flink .bf-avatars-track,.beacon-flink .bf-fishing-loading,' +
      '.beacon-flink .bf-fishing-refresh.is-loading svg{animation:none}}';
    var tag = document.createElement('style');
    tag.id = EXTRA_STYLE_ID;
    tag.textContent = css;
    document.head.appendChild(tag);
  }

  // ---------- 分组与排序 ----------

  /** 连续失联超过 hole_days 天 → 进小黑屋 */
  function isHole(link, wall) {
    return link.site_state === 'down' && (Number(link.down_days) || 0) > wall.hole_days;
  }

  /** 正常组的归属：拿不到 RSS 归「周游列国中」，否则按近一年发文数落档 */
  function groupNameOf(link, wall) {
    if (link.rss_ok === false) return wall.roam;
    var n = Number(link.posts_365) || 0;
    for (var i = 0; i < wall.tiers.length; i += 1) {
      if (n >= wall.tiers[i].min) return wall.tiers[i].name;
    }
    return wall.tiers[wall.tiers.length - 1].name;
  }

  /** 组内排序：发文多的在前 → 最近发文新的在前 → 中文名 */
  function byActivity(a, b) {
    return (
      (Number(b.posts_365) || 0) - (Number(a.posts_365) || 0) ||
      (Number(b.last_post_at) || 0) - (Number(a.last_post_at) || 0) ||
      String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hans-CN')
    );
  }

  function byName(a, b) {
    return String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hans-CN');
  }

  // ---------- 角标 ----------

  function fmtMs(ms) {
    var n = Math.max(0, Math.round(Number(ms)));
    return n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + ' s' : n + ' ms';
  }

  /** 卡片右上角：可访问显示测速结果；失联（未满小黑屋天数）显示「失联 N 天」；未测过不显示 */
  function badgeHtml(link) {
    if (link.site_state === 'down') {
      var days = Math.max(1, Number(link.down_days) || 1);
      return '<span class="flink-badge is-down" title="已失联 ' + days + ' 天">失联 ' + days + ' 天</span>';
    }
    if (link.site_state === 'ok' && link.speed_ms != null && isFinite(Number(link.speed_ms))) {
      var ms = Math.max(0, Math.round(Number(link.speed_ms)));
      var lv = ms < 500 ? 'fast' : ms < 1500 ? 'mid' : 'slow';
      var label = ms < 500 ? '快' : ms < 1500 ? '一般' : '慢';
      return (
        '<span class="flink-badge is-' + lv + '" title="首页响应 ' + ms + ' ms（' + label + '）">' +
        fmtMs(ms) +
        '</span>'
      );
    }
    return '';
  }

  // ---------- 渲染 ----------

  /** 与 flink.ejs 逐字对齐：a.flink-item > cover / body */
  function itemHtml(link, palette, withCover) {
    var href = String(link.url || '').trim();
    var name = String(link.name || '').trim() || href;
    var desc = String(link.desc || '').trim();
    var avatar = absUrl(link.avatar, href);
    var colors = coverColors(name, palette);
    var mark = esc(String(name).trim().charAt(0));

    var avatarHtml = avatar
      ? '<img src="' + esc(avatar) + '" alt="' + esc(name) + '" loading="lazy" decoding="async" ' +
        'referrerpolicy="no-referrer" data-name="' + esc(name) + '" data-gen="' + colors.join(',') + '">'
      : '<span class="flink-item-mark flink-item-mark--flat">' + mark + '</span>';

    return (
      '<a class="flink-item" href="' + esc(href) + '" target="_blank" ' +
      'rel="noopener external nofollow" ' +
      'style="--gen-a:' + esc(colors[0]) + ';--gen-b:' + esc(colors[1]) + '" ' +
      'title="' + esc(name + (desc ? ' · ' + desc : '')) + '">' +
      (withCover
        ? '<span class="flink-item-cover" aria-hidden="true">' +
          (link.siteshot
            ? '<img class="flink-item-shot" src="' + esc(absUrl(link.siteshot, href)) + '" alt="" ' +
              'loading="lazy" decoding="async" referrerpolicy="no-referrer" data-mark="' + esc(mark) + '">'
            : '<span class="flink-item-mark">' + mark + '</span>') +
          '</span>'
        : '') +
      badgeHtml(link) +
      '<span class="flink-item-body">' +
      '<span class="flink-item-avatar">' + avatarHtml + '</span>' +
      '<span class="flink-item-text">' +
      '<span class="flink-item-name">' + esc(name) + '</span>' +
      (desc ? '<span class="flink-item-desc">' + esc(desc) + '</span>' : '') +
      '</span></span></a>'
    );
  }

  function guardAvatars(root) {
    var imgs = root.querySelectorAll('.flink-item-avatar img, .bf-avatar img');
    for (var i = 0; i < imgs.length; i += 1) {
      imgs[i].addEventListener('error', function () {
        if (this.getAttribute('data-failed')) return;
        this.setAttribute('data-failed', '1');
        var gen = String(this.getAttribute('data-gen') || '').split(',');
        // 顶部头像墙里的头像挂了就换首字色块，保持圆形
        if (this.parentNode && this.parentNode.classList && this.parentNode.classList.contains('bf-avatar')) {
          var mark = document.createElement('span');
          mark.className = 'bf-avatar-mark';
          mark.textContent = String(this.getAttribute('data-name') || '?').trim().charAt(0);
          this.parentNode.replaceChild(mark, this);
          return;
        }
        this.src = initialImage(this.getAttribute('data-name'), [gen[0] || '#E6F1FB', gen[1] || '#FBEAF0']);
      });
    }
  }

  function guardCovers(root) {
    var imgs = root.querySelectorAll('.flink-item-shot');
    for (var i = 0; i < imgs.length; i += 1) {
      imgs[i].addEventListener('error', function () {
        if (this.getAttribute('data-failed')) return;
        this.setAttribute('data-failed', '1');
        var span = document.createElement('span');
        span.className = 'flink-item-mark';
        span.textContent = this.getAttribute('data-mark') || '';
        if (this.parentNode) this.parentNode.replaceChild(span, this);
      });
    }
  }

  // ---------- 顶部头图（安知鱼风）：渐变标题 + 随机访问 / 申请友链 + 两排头像滚动墙 ----------

  /** 顶部头像墙的一枚圆头像 */
  function avatarHtml(link, palette) {
    var href = String(link.url || '').trim();
    var name = String(link.name || '').trim() || href;
    var avatar = absUrl(link.avatar, href);
    var colors = coverColors(name, palette);
    var style = '--gen-a:' + esc(colors[0]) + ';--gen-b:' + esc(colors[1]);
    if (!avatar) {
      return (
        '<a class="bf-avatar" href="' + esc(href) + '" target="_blank" rel="noopener external nofollow" ' +
        'title="' + esc(name) + '" style="' + style + '">' +
        '<span class="bf-avatar-mark">' + esc(String(name).trim().charAt(0)) + '</span></a>'
      );
    }
    return (
      '<a class="bf-avatar" href="' + esc(href) + '" target="_blank" rel="noopener external nofollow" ' +
      'title="' + esc(name) + '" style="' + style + '">' +
      '<img src="' + esc(avatar) + '" alt="' + esc(name) + '" loading="lazy" decoding="async" ' +
      'referrerpolicy="no-referrer" data-name="' + esc(name) + '" data-gen="' + colors.join(',') + '"></a>'
    );
  }

  /** 一排头头像：同一组复制两份首尾相接，配合 CSS translateX(-50%) 做无缝滚动 */
  function avatarRow(list, palette) {
    if (!list.length) return '';
    var items = list
      .map(function (l) {
        return avatarHtml(l, palette);
      })
      .join('');
    return (
      '<div class="bf-avatars-row"><div class="bf-avatars-track">' +
      '<div class="bf-half">' + items + '</div>' +
      '<div class="bf-half" aria-hidden="true">' + items + '</div>' +
      '</div></div>'
    );
  }

  function heroHtml(links, opts) {
    if (opts.noHero) return '';
    var title = opts.title || HERO_TITLE_DEFAULT;
    var kicker = opts.kicker || HERO_KICKER_DEFAULT;
    // 头图背景：opts.bg 为 'none' 或空串时不用背景图，站内路径补上服务端域名
    var bg = opts.bg == null ? HERO_BG_DEFAULT : String(opts.bg).trim();
    var hasBg = !!bg && bg !== 'none';
    var bgUrl = hasBg ? (/^https?:\/\//i.test(bg) ? bg : SERVER + (bg.charAt(0) === '/' ? '' : '/') + bg) : '';
    var inlineApply = opts.apply && !opts.applyLink;
    var randomText = opts.randomText || HERO_RANDOM_DEFAULT;
    var applyText = opts.applyText || HERO_APPLY_DEFAULT;
    var applyUrl = String(opts.applyUrl == null ? '' : opts.applyUrl).trim();
    var applyIcon = String(opts.applyIcon == null ? '' : opts.applyIcon).trim();
    var applyIconHtml = applyIcon ? '<span class="bf-hero-ico" aria-hidden="true">' + esc(applyIcon) + '</span>' : PLANE_ICON;
    var applyBtn = '';
    if (opts.apply || opts.applyLink) {
      if (applyUrl) {
        var isAnchor = applyUrl.charAt(0) === '#';
        if (isAnchor && applyUrl === '#bf-apply' && !inlineApply) {
          // 页面没有内嵌申请表单（data-apply-link 或未开 data-apply）：默认锚点退回独立申请页
          applyBtn =
            '<a class="bf-hero-btn is-primary" href="' + esc(SERVER) + '/apply" target="_blank" rel="noopener">' +
            applyIconHtml + '<span>' + esc(applyText) + '</span></a>';
        } else {
          applyBtn =
            '<a class="bf-hero-btn is-primary" href="' + esc(applyUrl) + '"' +
            (isAnchor ? ' data-bf-jump' : ' target="_blank" rel="noopener"') + '>' +
            applyIconHtml + '<span>' + esc(applyText) + '</span></a>';
        }
      } else {
        applyBtn = inlineApply
          ? '<a class="bf-hero-btn is-primary" href="#bf-apply" data-bf-jump>' + applyIconHtml + '<span>' + esc(applyText) + '</span></a>'
          : '<a class="bf-hero-btn is-primary" href="' + esc(SERVER) + '/apply" target="_blank" rel="noopener">' +
            applyIconHtml + '<span>' + esc(applyText) + '</span></a>';
      }
    }
    var html =
      '<section class="bf-hero' + (hasBg ? ' has-bg' : '') + '"' +
      (hasBg ? ' style="--bf-hero-bg:url(&quot;' + esc(bgUrl) + '&quot;)"' : '') + '>' +
      '<div class="bf-hero-head"><div class="bf-hero-text">' +
      (kicker ? '<div class="bf-hero-kicker">' + esc(kicker) + '</div>' : '') +
      '<h2 class="bf-hero-title">' + esc(title) + '</h2>' +
      '</div><div class="bf-hero-actions">' +
      '<button type="button" class="bf-hero-btn" data-bf-random>' +
      PLANE_ICON +
      '<span>' + esc(randomText) + '</span></button>' +
      applyBtn +
      '</div></div>';
    if (links.length && !opts.noAvatars) {
      var rowA = [];
      var rowB = [];
      links.forEach(function (l, i) {
        (i % 2 === 0 ? rowA : rowB).push(l);
      });
      html += '<div class="bf-avatars">' + avatarRow(rowA, opts.palette) + avatarRow(rowB, opts.palette) + '</div>';
    }
    return html + '</section>';
  }

  // ---------- 「🎣 钓鱼」：随机推荐一篇友链文章，点刷新换一篇 ----------

  function fishText(post, line) {
    var href = String(post && post.url ? post.url : '').trim();
    var title = String(post && post.title ? post.title : '').trim() || href;
    var name = String(post && post.name ? post.name : '').trim() || '朋友';
    return (
      esc(line) +
      '来自友链 <b>' + esc(name) + '</b> 的文章：' +
      '<a class="bf-fishing-link" href="' + esc(href) + '" target="_blank" rel="noopener external nofollow">' +
      esc(title) + '</a>'
    );
  }

  function fishingHtml(payload, opts) {
    if (opts.noFishing) return '';
    var list = (payload && payload.fishing) || [];
    if (!list.length) return '';
    return (
      '<section class="bf-fishing" data-bf-fishing>' +
      '<div class="bf-fishing-head"><div class="bf-fishing-head-left">' +
      '<h2 class="bf-fishing-title">' + esc(FISHING_TITLE) + '</h2>' +
      '<button type="button" class="bf-fishing-refresh" data-bf-fish title="换一篇" aria-label="换一篇">' +
      REFRESH_ICON + '</button></div>' +
      '<a class="bf-fishing-all" href="' + esc(FISHING_ALL_HREF) + '" data-bf-all>' + esc(FISHING_ALL_TEXT) + '</a>' +
      '</div>' +
      '<div class="bf-fishing-card" data-bf-fish-card>' + fishText(list[0], FISHING_LINES[0]) + '</div>' +
      '</section>'
    );
  }

  /** 页尾申请表单：内嵌 [data-friend-apply]，apply.js 加载后渲染表单，提交走 /api/e/friend-apply 写后台待审队列 */
  function applyHtml(opts) {
    if (!(opts.apply && !opts.applyLink)) return '';
    return (
      '<section class="bf-apply" id="bf-apply">' +
      '<div data-friend-apply data-title="🤝 申请友链" data-note="先加本站为友链，再填下面几项；审核通过后，你的站点就会出现在上面的友链墙里"></div>' +
      '</section>'
    );
  }

  /** 生成整面友链墙 HTML（纯函数，方便调试） */
  function buildHtml(payload, opts) {
    var links = (payload && payload.links) || [];
    var wall = normalizeWall(payload && payload.wall);
    var inlineApply = !!(opts.apply && !opts.applyLink);
    if (!links.length) {
      return (
        '<div class="flink beacon-flink"><div class="flink-empty">还没有添加友链</div>' +
        applyHtml(opts) +
        '</div>'
      );
    }

    var visible = [];
    var hole = [];
    for (var i = 0; i < links.length; i += 1) {
      if (isHole(links[i], wall)) hole.push(links[i]);
      else visible.push(links[i]);
    }

    // 组顺序：后台配的阶梯从高到低，最后是「拿不到 RSS」
    var order = [];
    var buckets = {};
    wall.tiers.forEach(function (t) {
      if (buckets[t.name] === undefined) {
        buckets[t.name] = [];
        order.push(t.name);
      }
    });
    if (buckets[wall.roam] === undefined) {
      buckets[wall.roam] = [];
      order.push(wall.roam);
    }
    visible.forEach(function (l) {
      var g = groupNameOf(l, wall);
      if (buckets[g] === undefined) {
        buckets[g] = [];
        order.push(g);
      }
      buckets[g].push(l);
    });

    var emojiOf = {};
    var descOf = {};
    wall.tiers.forEach(function (t) {
      emojiOf[t.name] = t.emoji || '';
      descOf[t.name] = t.desc || '';
    });
    emojiOf[wall.roam] = wall.roam_emoji || '';
    descOf[wall.roam] = wall.roam_desc || '';

    var remaining = opts.limit > 0 ? opts.limit : Infinity;
    // 头图文案 / 走马灯：容器 data-title、data-kicker、data-no-avatars 优先，其次后台友链墙配置，最后默认
    var heroOpts = {};
    for (var key in opts) heroOpts[key] = opts[key];
    if (!heroOpts.title) heroOpts.title = wall.hero_title || HERO_TITLE_DEFAULT;
    if (!heroOpts.kicker) heroOpts.kicker = wall.hero_kicker || HERO_KICKER_DEFAULT;
    if (!heroOpts.randomText) heroOpts.randomText = wall.hero_random_text || HERO_RANDOM_DEFAULT;
    if (!heroOpts.applyText) heroOpts.applyText = wall.hero_apply_text || HERO_APPLY_DEFAULT;
    if (heroOpts.applyUrl == null) heroOpts.applyUrl = wall.hero_apply_url || '';
    if (heroOpts.applyIcon == null) heroOpts.applyIcon = wall.hero_apply_icon || '';
    if (!heroOpts.noAvatars) heroOpts.noAvatars = wall.hero_avatars === false;
    // 头图背景图：后台没配（''）用内置默认图；配了 'none' 或链接就用配置的
    if (heroOpts.bg == null) heroOpts.bg = wall.hero_bg === 'none' ? 'none' : wall.hero_bg || HERO_BG_DEFAULT;
    var html = '<div class="flink beacon-flink">' + heroHtml(visible, heroOpts) + fishingHtml(payload, opts);
    var groupIndex = 0;
    order.forEach(function (name) {
      var list = buckets[name] || [];
      if (!list.length) return;
      list.sort(name === wall.roam ? byName : byActivity);
      if (remaining <= 0) return;
      var shown = list.slice(0, remaining);
      remaining -= shown.length;
      groupIndex += 1;
      html +=
        '<section class="flink-group" id="flink-g' + groupIndex + '">' +
        '<div class="flink-group-head"><h2 class="flink-group-title">' +
        esc((emojiOf[name] ? emojiOf[name] + ' ' : '') + name) +
        '<span class="flink-group-count">' + shown.length + '</span></h2>' +
        (descOf[name] ? '<div class="flink-group-desc">' + esc(descOf[name]) + '</div>' : '') +
        '</div>' +
        '<div class="flink-list' + (opts.layout === 'card' ? ' flink-list--card' : '') + '">' +
        shown
          .map(function (l) {
            return itemHtml(l, opts.palette, opts.layout === 'card');
          })
          .join('') +
        '</div></section>';
    });

    if (hole.length) {
      hole.sort(function (a, b) {
        return (Number(b.down_days) || 0) - (Number(a.down_days) || 0) || byName(a, b);
      });
      html +=
        '<details class="flink-hole">' +
        '<summary>' + esc(wall.hole_emoji || WALL_DEFAULT.hole_emoji) + '小黑屋<span class="flink-group-count">' + hole.length + '</span></summary>' +
        '<ul class="flink-hole-list">' +
        hole
          .map(function (l) {
            var days = Math.max(1, Number(l.down_days) || 1);
            return (
              '<li class="flink-hole-item">' +
              '<span class="flink-hole-name">' + esc(String(l.name || l.url || '').trim()) + '</span>' +
              '<span class="flink-hole-days">已失联 ' + days + ' 天</span>' +
              '</li>'
            );
          })
          .join('') +
        '</ul></details>';
    }

    // 头图里已有「申请友链」按钮；关掉头图（data-no-hero）时退回底部一行锚点文字
    if (opts.apply && opts.noHero) {
      html += inlineApply
        ? '<div class="flink-apply"><a href="#bf-apply" data-bf-jump>' + esc(wall.hero_apply_text || HERO_APPLY_DEFAULT) + '</a></div>'
        : '<div class="flink-apply"><a href="' + esc(wall.hero_apply_url || SERVER + '/apply') + '" target="_blank" rel="noopener">' + esc(wall.hero_apply_text || HERO_APPLY_DEFAULT) + '</a></div>';
    }
    // 页尾内嵌申请表单（data-apply）
    html += applyHtml(opts);

    html += '</div>';
    return html;
  }

  /** 按需加载 /e/apply.js（页内 [data-friend-apply] 表单用）；已加载则直接让表单挂载 */
  function loadApply() {
    if (window.BeaconApply) {
      if (window.BeaconApply.reload) window.BeaconApply.reload();
      return;
    }
    if (document.getElementById('beacon-apply-script')) return;
    var s = document.createElement('script');
    s.id = 'beacon-apply-script';
    s.src = SERVER + '/e/apply.js';
    s.async = true;
    s.onload = function () {
      if (window.BeaconApply && window.BeaconApply.reload) window.BeaconApply.reload();
    };
    (document.head || document.body).appendChild(s);
  }

  function mount(root) {
    if (root.getAttribute('data-beacon-ready')) return;
    root.setAttribute('data-beacon-ready', '1');

    var opts = {
      limit: Number(root.getAttribute('data-limit')) || 0,
      apply: root.hasAttribute('data-apply'),
      applyLink: root.hasAttribute('data-apply-link'),
      layout: root.getAttribute('data-layout') === 'card' ? 'card' : 'list',
      palette: parsePalette(root.getAttribute('data-palette')),
      title: (root.getAttribute('data-title') || '').trim(),
      kicker: (root.getAttribute('data-kicker') || '').trim(),
      noHero: root.hasAttribute('data-no-hero'),
      noFishing: root.hasAttribute('data-no-fishing'),
      noAvatars: root.hasAttribute('data-no-avatars'),
    };

    ensureThemeCss(root.getAttribute('data-theme-css'));
    injectExtraStyle();

    fetch(SERVER + '/api/e/friends.json', { mode: 'cors', credentials: 'omit' })
      .then(function (res) {
        return res.ok ? res.json() : null;
      })
      .then(function (payload) {
        root.innerHTML = buildHtml(payload, opts);
        guardAvatars(root);
        guardCovers(root);
        var randBtn = root.querySelector('[data-bf-random]');
        if (randBtn) {
          randBtn.addEventListener('click', function () {
            var cards = root.querySelectorAll('.flink-item');
            if (!cards.length) return;
            var pick = cards[Math.floor(Math.random() * cards.length)];
            var href = pick.getAttribute('href');
            if (href) window.open(href, '_blank', 'noopener');
          });
        }
        var fishBtn = root.querySelector('[data-bf-fish]');
        if (fishBtn) {
          var fishList = (payload && payload.fishing) || [];
          var fishCard = root.querySelector('[data-bf-fish-card]');
          var fishIdx = 0;
          var fishLine = 0;
          var fishBusy = false;
          fishBtn.addEventListener('click', function () {
            if (fishBusy || fishList.length < 2 || !fishCard) return;
            fishBusy = true;
            fishBtn.classList.remove('is-spin');
            fishBtn.classList.add('is-loading');
            fishBtn.setAttribute('aria-busy', 'true');
            fishCard.innerHTML = '<span class="bf-fishing-loading">' + esc(FISHING_LOADING_TEXT) + '</span>';
            window.setTimeout(function () {
              var next = fishIdx;
              for (var k = 0; k < 8 && next === fishIdx; k += 1) {
                next = Math.floor(Math.random() * fishList.length);
              }
              fishIdx = next;
              fishLine = (fishLine + 1) % FISHING_LINES.length;
              fishCard.innerHTML = fishText(fishList[fishIdx], FISHING_LINES[fishLine]);
              fishBtn.classList.remove('is-loading');
              fishBtn.removeAttribute('aria-busy');
              void fishBtn.offsetWidth;
              fishBtn.classList.add('is-spin');
              fishBusy = false;
            }, FISHING_DELAY);
          });
        }
        var jumps = root.querySelectorAll('[data-bf-jump]');
        for (var j = 0; j < jumps.length; j += 1) {
          jumps[j].addEventListener('click', function (e) {
            var href = this.getAttribute('href') || '';
            var id = href.charAt(0) === '#' ? href.slice(1) : '';
            var byId = document.getElementById ? document.getElementById(id) : null;
            var target = id ? root.querySelector('#' + id) || byId : root.querySelector('#bf-apply');
            e.preventDefault();
            if (target) {
              target.scrollIntoView({ behavior: 'smooth', block: 'start' });
              return;
            }
            // 页面里没有内嵌申请表单时，锚点退回独立申请页
            window.open(SERVER + '/apply', '_blank', 'noopener');
          });
        }
        if (root.querySelector('[data-friend-apply]')) loadApply();
        if (window.lazyLoadInstance && window.lazyLoadInstance.update) window.lazyLoadInstance.update();
      })
      .catch(function () {
        root.innerHTML =
          '<div class="flink beacon-flink"><div class="flink-empty">友链加载失败，刷新一下试试</div></div>';
      });
  }

  function boot() {
    var roots = document.querySelectorAll(TARGET);
    if (!roots.length) return;
    for (var i = 0; i < roots.length; i += 1) mount(roots[i]);
  }

  window.BeaconFriends = {
    version: '0.14.0',
    server: SERVER,
    style: detectTheme(),
    defaultWall: WALL_DEFAULT,
    buildHtml: buildHtml,
    reload: boot,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
