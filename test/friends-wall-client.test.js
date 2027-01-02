'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

function loadWall() {
  const code = fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'js', 'friends.js'), 'utf8');
  const ctx = { URL, console, setTimeout, clearTimeout };
  ctx.window = ctx;
  ctx.location = { origin: 'https://beacon.example.com' };
  ctx.document = {
    currentScript: null,
    getElementsByTagName: () => [],
    readyState: 'complete',
    querySelectorAll: () => [],
    getElementById: () => null,
    createElement: () => ({}),
    head: { appendChild() {} },
  };
  vm.runInNewContext(code, ctx);
  return ctx.BeaconFriends;
}

const OPTS = { limit: 0, apply: true, layout: 'list', palette: [['#E6F1FB', '#FBEAF0']] };
const link = (over) => ({
  name: '站',
  url: 'https://s.example.com',
  avatar: '',
  desc: '',
  site_state: 'ok',
  speed_ms: null,
  down_days: 0,
  posts_365: 0,
  last_post_at: null,
  rss_ok: true,
  ...over,
});

/** 按出现顺序取出所有分组标题 */
function groupNames(html) {
  const out = [];
  const re = /<h2 class="flink-group-title">([^<]+)<span class="flink-group-count">(\d+)<\/span><\/h2>/g;
  let m;
  while ((m = re.exec(html))) out.push([m[1].replace(/^\S+\s+/, ''), Number(m[2])]);
  return out;
}

test('默认阶梯：按近一年发文数自动分组，组顺序固定，组内按发文数与最近发文排序', () => {
  const w = loadWall();
  const html = w.buildHtml(
    {
      links: [
        link({ name: '零篇', posts_365: 0 }),
        link({ name: '三篇', posts_365: 3, last_post_at: 100 }),
        link({ name: '七篇', posts_365: 7, last_post_at: 20 }),
        link({ name: '十二篇', posts_365: 12, last_post_at: 10 }),
        link({ name: '二十五篇', posts_365: 25, last_post_at: 5 }),
        link({ name: '两篇', posts_365: 2, last_post_at: 50 }),
        link({ name: '无RSS', posts_365: 30, rss_ok: false }),
      ],
    },
    OPTS
  );
  assert.deepEqual(groupNames(html), [
    ['生产队的驴', 1],
    ['稳定输出中', 1],
    ['间歇性发作', 1],
    ['诈尸式更新', 2],
    ['已金盆洗手', 1],
    ['周游列国中', 1],
  ]);
  // 组内排序：三篇（last 100）在两篇（last 50）前面
  const body = html.slice(html.indexOf('flink-group-title'));
  assert.ok(body.indexOf('三篇') < body.indexOf('两篇'));
  // 无 RSS 即使 posts_365 很多也进「周游列国中」，组标题带默认 emoji
  assert.ok(body.indexOf('周游列国中') < body.indexOf('无RSS'));
  assert.match(html, /<h2 class="flink-group-title">🌍 周游列国中/);
  // 申请友链按钮：data-apply 默认在页尾内嵌表单，按钮锚定到表单
  assert.match(html, /href="#bf-apply" data-bf-jump/);
  assert.match(html, /data-friend-apply/);
  assert.ok(html.includes('id="bf-apply"'));
});

test('自定义分组标准：门槛与组名都按接口下发走', () => {
  const w = loadWall();
  const wall = {
    tiers: [
      { min: 8, name: '甲档' },
      { min: 4, name: '乙档' },
      { min: 2, name: '丙档' },
      { min: 1, name: '丁档' },
      { min: 0, name: '戊档' },
    ],
    roam: '云游四方',
    hole_days: 10,
  };
  const html = w.buildHtml(
    {
      wall,
      links: [
        link({ name: 'A9', posts_365: 9 }),
        link({ name: 'B4', posts_365: 4 }),
        link({ name: 'C2', posts_365: 2 }),
        link({ name: 'D1', posts_365: 1 }),
        link({ name: 'E0', posts_365: 0 }),
        link({ name: 'NO', rss_ok: false }),
      ],
    },
    OPTS
  );
  assert.deepEqual(groupNames(html), [
    ['甲档', 1],
    ['乙档', 1],
    ['丙档', 1],
    ['丁档', 1],
    ['戊档', 1],
    ['云游四方', 1],
  ]);

  // 坏配置回退默认
  const htmlBad = w.buildHtml({ wall: { tiers: [{ min: 1, name: 'x' }] }, links: [link({ name: 'Z', posts_365: 20 })] }, OPTS);
  assert.equal(groupNames(htmlBad)[0][0], '生产队的驴');
});

test('卡片右上角：测速结果三档着色，在线没测过不显示，失联未满小黑屋显示失联天数', () => {
  const w = loadWall();
  const html = w.buildHtml(
    {
      links: [
        link({ name: '快站', speed_ms: 320 }),
        link({ name: '一般站', speed_ms: 880 }),
        link({ name: '慢站', speed_ms: 2300 }),
        link({ name: '没测过', site_state: 'ok', speed_ms: null }),
        link({ name: '刚失联', posts_365: 6, site_state: 'down', down_days: 3, speed_ms: 111 }),
      ],
    },
    OPTS
  );
  assert.match(html, /class="flink-badge is-fast" title="首页响应 320 ms（快）">320 ms<\/span>/);
  assert.match(html, /class="flink-badge is-mid" title="首页响应 880 ms（一般）">880 ms<\/span>/);
  assert.match(html, /class="flink-badge is-slow" title="首页响应 2300 ms（慢）">2\.3 s<\/span>/);
  assert.match(html, /class="flink-badge is-down" title="已失联 3 天">失联 3 天<\/span>/);
  // 失联中的站不再显示旧测速结果，且未满 7 天仍在原组
  const body = html.slice(html.indexOf('flink-group-title'));
  assert.ok(body.indexOf('刚失联') > body.indexOf('间歇性发作'));
  assert.ok(!/111 ms/.test(html));
  // 没测过的不挂角标：一共 4 个角标（快 / 一般 / 慢 / 失联）
  assert.equal((html.match(/class="flink-badge /g) || []).length, 4);
});

test('小黑屋：失联超过 hole_days 天的只出现在底部折叠区，不占正常分组', () => {
  const w = loadWall();
  const html = w.buildHtml(
    {
      links: [
        link({ name: '正常站', posts_365: 21 }),
        link({ name: '长眠站', posts_365: 18, site_state: 'down', down_days: 9, speed_ms: 100 }),
        link({ name: '七天整', posts_365: 18, site_state: 'down', down_days: 7 }),
      ],
    },
    OPTS
  );
  // 7 天不算「超过一周」，留在稳定输出中组并带失联角标
  assert.deepEqual(groupNames(html), [
    ['生产队的驴', 1],
    ['稳定输出中', 1],
  ]);
  assert.match(html, /<details class="flink-hole"><summary>👻小黑屋<span class="flink-group-count">1<\/span><\/summary>/);
  assert.match(html, /长眠站/);
  assert.match(html, /已失联 9 天/);
  // 长眠站不在正常卡片里
  const normalPart = html.slice(0, html.indexOf('<details'));
  assert.ok(!normalPart.includes('长眠站'));
  assert.ok(normalPart.includes('七天整'));
});

test('data-limit 只限制正常卡片总数，小黑屋不受影响；站点名做 HTML 转义', () => {
  const w = loadWall();
  const html = w.buildHtml(
    {
      links: [
        link({ name: '<img src=x onerror=alert(1)>', posts_365: 30, url: 'https://x.example.com' }),
        link({ name: 'B站', posts_365: 1 }),
        link({ name: 'C站', posts_365: 0 }),
        link({ name: '洞底站', posts_365: 25, site_state: 'down', down_days: 30 }),
      ],
    },
    { ...OPTS, limit: 1 }
  );
  assert.deepEqual(groupNames(html), [['生产队的驴', 1]]);
  assert.ok(!html.includes('<img src=x'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  // 小黑屋照常输出
  assert.ok(html.includes('洞底站'));
});

test('顶部头图：渐变标题、随机访问/申请按钮、两排头像墙，分组标题带 emoji', () => {
  const w = loadWall();
  const links = [
    link({ name: '甲站', url: 'https://a.example.com', avatar: 'https://a.example.com/a.png', posts_365: 25 }),
    link({ name: '乙站', url: 'https://b.example.com', posts_365: 12 }),
    link({ name: '丙站', url: 'https://c.example.com', posts_365: 0 }),
  ];
  const html = w.buildHtml({ links }, OPTS);
  // 头图在分组前面
  assert.ok(html.indexOf('bf-hero') > -1 && html.indexOf('bf-hero') < html.indexOf('flink-group-title'));
  assert.match(html, /<div class="bf-hero-kicker">友情链接<\/div>/);
  assert.match(html, /<h2 class="bf-hero-title">与数百名博主无限进步<\/h2>/);
  assert.match(html, /data-bf-random/);
  assert.match(html, /随机访问/);
  assert.ok(html.indexOf('class="bf-hero-btn is-primary"') > -1);
  assert.ok(html.indexOf('href="#bf-apply" data-bf-jump') > -1);
  assert.ok(html.indexOf('申请友链') > -1);
  // 页尾内嵌申请表单（data-apply）
  assert.ok(html.indexOf('id="bf-apply"') > -1);
  assert.ok(html.indexOf('data-friend-apply') > -1);
  // 两排头像墙：3 个站 × 每排两份无缝复制
  assert.equal((html.match(/class="bf-avatars-row"/g) || []).length, 2);
  assert.equal((html.match(/class="bf-avatar"/g) || []).length, 6);
  // 每个分组标题前有默认 emoji
  assert.match(html, /<h2 class="flink-group-title">🐴 生产队的驴<span class="flink-group-count">1<\/span><\/h2>/);
  assert.match(html, /<h2 class="flink-group-title">⚙️ 稳定输出中<span class="flink-group-count">1<\/span><\/h2>/);
  assert.match(html, /<h2 class="flink-group-title">🧼 已金盆洗手<span class="flink-group-count">1<\/span><\/h2>/);
  // 头图里已有申请按钮，底部不再重复
  assert.ok(!html.includes('flink-apply'));

  // 容器参数覆盖头图文案 / 关掉头图
  const custom = w.buildHtml({ links }, { ...OPTS, title: '我的友链们', kicker: 'FRIENDS' });
  assert.match(custom, /<h2 class="bf-hero-title">我的友链们<\/h2>/);
  assert.match(custom, /<div class="bf-hero-kicker">FRIENDS<\/div>/);
  const plain = w.buildHtml({ links }, { ...OPTS, noHero: true });
  assert.ok(!plain.includes('bf-hero'));
  assert.ok(plain.includes('flink-apply'));
  assert.ok(plain.includes('href="#bf-apply"'));

  // data-apply-link：只放按钮、打开独立 /apply 页，不在页内渲染表单
  const ext = w.buildHtml({ links }, { ...OPTS, applyLink: true });
  assert.ok(ext.indexOf('href="https://beacon.example.com/apply"') > -1);
  assert.ok(!ext.includes('bf-apply'));
  assert.ok(!ext.includes('data-friend-apply'));

  // 自定义 emoji 跟着分组标准走；小黑屋里的站不进头像墙和随机访问
  const withHole = w.buildHtml(
    {
      wall: {
        tiers: w.defaultWall.tiers.map((t, i) => ({ ...t, emoji: ['①', '②', '③', '④', '⑤'][i] })),
        roam: w.defaultWall.roam,
        roam_emoji: '✈️',
        hole_emoji: '🔒',
        hole_days: 7,
      },
      links: [...links, link({ name: '洞底', posts_365: 9, site_state: 'down', down_days: 20 })],
    },
    OPTS
  );
  assert.match(withHole, /<h2 class="flink-group-title">① 生产队的驴/);
  assert.equal((withHole.match(/class="bf-avatar"/g) || []).length, 6);
  assert.ok(withHole.indexOf('洞底') > withHole.indexOf('flink-hole'));
  assert.match(withHole, /<summary>🔒小黑屋/);
});

test('「🎣 钓鱼」：随机友链文章与刷新按钮，可按容器参数关掉', () => {
  const w = loadWall();
  const links = [link({ name: '甲站', posts_365: 3 })];
  const payload = {
    links,
    fishing: [
      { name: '甲站', title: 'A<b>篇', url: 'https://a.example.com/p1', avatar: '' },
      { name: '乙站', title: '第二篇', url: 'https://b.example.com/p2', avatar: '' },
    ],
  };
  const html = w.buildHtml(payload, OPTS);
  // 位置：头图之后、分组之前
  assert.ok(html.indexOf('bf-fishing') > html.indexOf('bf-hero'));
  assert.ok(html.indexOf('bf-fishing') < html.indexOf('flink-group-title'));
  assert.match(html, /<h2 class="bf-fishing-title">🎣 钓鱼<\/h2>/);
  assert.match(html, /data-bf-fish title="换一篇"/);
  assert.match(html, /class="bf-fishing-card"/);
  // 开场白 + 统一后缀「来自友链 X 的文章：标题」，句尾直接接上不突兀
  assert.match(html, /<div class="bf-fishing-card" data-bf-fish-card>[^<]*它是来自友链 <b>甲站<\/b> 的文章：/);
  assert.ok(html.includes('来自友链 <b>甲站</b> 的文章：'));
  assert.ok(html.includes('href="https://a.example.com/p1"'));
  // 文章标题转义输出，不会注入标签
  assert.ok(html.includes('>A&lt;b&gt;篇</a>'));
  // 行尾「全部友链」是跳博客朋友圈页的普通链接
  assert.match(html, /<a class="bf-fishing-all" href="\/friends\/" data-bf-all>全部友链<\/a>/);

  // 关掉头图时「钓鱼」照常出现；data-no-fishing 时整个区块不渲染
  const plain = w.buildHtml(payload, { ...OPTS, noHero: true });
  assert.ok(!plain.includes('bf-hero'));
  assert.ok(plain.includes('bf-fishing'));
  const noFish = w.buildHtml(payload, { ...OPTS, noFishing: true });
  assert.ok(!noFish.includes('bf-fishing'));

  // 没有文章数据时不渲染空区块
  const empty = w.buildHtml({ links, fishing: [] }, OPTS);
  assert.ok(!empty.includes('bf-fishing'));
  const none = w.buildHtml({ links }, OPTS);
  assert.ok(!none.includes('bf-fishing'));
});

test('分组副文案：默认一句、自定义覆盖、留空不显示', () => {
  const w = loadWall();
  const html = w.buildHtml({ links: [link({ name: '甲', posts_365: 25 })] }, OPTS);
  assert.match(html, /<div class="flink-group-desc">劳模级更新，值得常来<\/div>/);
  // 副文案在标题之后、卡片列表之前
  assert.ok(html.indexOf('flink-group-desc') < html.indexOf('class="flink-list'));

  const wall = {
    tiers: w.defaultWall.tiers.map((t, i) => ({ ...t, desc: i === 0 ? '我家大佬' : '' })),
    roam: w.defaultWall.roam,
    roam_emoji: w.defaultWall.roam_emoji,
    roam_desc: '出去云游了',
    hole_days: 7,
  };
  const custom = w.buildHtml(
    {
      wall,
      links: [
        link({ name: '甲', posts_365: 25 }),
        link({ name: '乙', posts_365: 0 }),
        link({ name: '丙', rss_ok: false }),
      ],
    },
    OPTS
  );
  assert.ok(custom.includes('<div class="flink-group-desc">我家大佬</div>'));
  assert.ok(custom.includes('<div class="flink-group-desc">出去云游了</div>'));
  // 留空的两组没有副文案段落
  assert.ok(!custom.includes('已经封笔'));
  // 默认文案也不应出现（被自定义覆盖）
  assert.ok(!custom.includes('劳模级更新，值得常来'));
});

test('头图文案与头像走马灯：读接口 wall 配置，容器 data-* 优先', () => {
  const w = loadWall();
  const links = [link({ name: '甲', posts_365: 3 })];
  const base = { tiers: w.defaultWall.tiers, hole_days: 7 };
  // 接口没下发头图字段：默认小字 / 大标题 + 走马灯开
  const plain = w.buildHtml({ links }, OPTS);
  assert.match(plain, /<div class="bf-hero-kicker">友情链接<\/div>/);
  assert.match(plain, /<h2 class="bf-hero-title">与数百名博主无限进步<\/h2>/);
  assert.ok(plain.includes('bf-avatars'));
  // 接口下发文案；关掉走马灯后头图只剩标题与按钮
  const custom = w.buildHtml(
    { links, wall: { ...base, hero_kicker: '朋友们', hero_title: '一起慢慢变强', hero_avatars: false } },
    OPTS
  );
  assert.match(custom, /<div class="bf-hero-kicker">朋友们<\/div>/);
  assert.match(custom, /<h2 class="bf-hero-title">一起慢慢变强<\/h2>/);
  assert.ok(!custom.includes('bf-avatars'));
  // 容器 data-title / data-kicker 仍优先；data-no-avatars 可单独关掉走马灯
  const forced = w.buildHtml(
    { links, wall: { ...base, hero_kicker: '朋友们', hero_title: '一起慢慢变强', hero_avatars: true } },
    { ...OPTS, title: '容器标题', kicker: '容器小字', noAvatars: true }
  );
  assert.match(forced, /<div class="bf-hero-kicker">容器小字<\/div>/);
  assert.match(forced, /<h2 class="bf-hero-title">容器标题<\/h2>/);
  assert.ok(!forced.includes('bf-avatars'));
});

test('头图两个按钮：文字与申请链接读 wall 配置，可改字 / 换跳转地址', () => {
  const w = loadWall();
  const links = [link({ name: '甲', posts_365: 3 })];
  const base = { tiers: w.defaultWall.tiers, hole_days: 7 };
  // 默认：随机访问 + 页内申请表单锚点
  const plain = w.buildHtml({ links, wall: { ...base } }, OPTS);
  assert.ok(plain.includes('<span>随机访问</span>'));
  assert.ok(plain.includes('<span>申请友链</span>'));
  assert.ok(plain.includes('class="bf-hero-btn is-primary" href="#bf-apply" data-bf-jump'));
  // 自定义文字与外部链接
  const custom = w.buildHtml(
    {
      links,
      wall: {
        ...base,
        hero_random_text: '手气不错',
        hero_apply_text: '加个友链',
        hero_apply_icon: '📮',
        hero_apply_url: 'https://www.example.com/apply/',
      },
    },
    OPTS
  );
  assert.ok(custom.includes('<span>手气不错</span>'));
  assert.ok(custom.includes('<span>加个友链</span>'));
  assert.ok(custom.includes('<span class="bf-hero-ico" aria-hidden="true">📮</span><span>加个友链</span>'));
  assert.ok(custom.includes('href="https://www.example.com/apply/" target="_blank" rel="noopener"'));
  assert.ok(!custom.includes('href="#bf-apply"'));
  // 链接可指回页内锚点；图标留空回退内置纸飞机 SVG
  const anchor = w.buildHtml({ links, wall: { ...base, hero_apply_url: '#bf-apply' } }, OPTS);
  assert.ok(anchor.includes('href="#bf-apply" data-bf-jump'));
  assert.ok(anchor.includes('<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.4 20.4'));
  assert.ok(!anchor.includes('bf-hero-ico'));
  // 没开 data-apply 时仍然不渲染申请按钮
  const noApply = w.buildHtml(
    { links, wall: { ...base, hero_apply_text: '加个友链', hero_apply_url: 'https://www.example.com/apply/' } },
    { ...OPTS, apply: false }
  );
  assert.ok(!noApply.includes('加个友链'));
  assert.ok(noApply.includes('<span>随机访问</span>'));
});

test('头图背景图：默认用内置图，可按 wall.hero_bg 换图、填 none 关闭', () => {
  const w = loadWall();
  const links = [link({ name: '甲', posts_365: 3 })];
  const base = { tiers: w.defaultWall.tiers, hole_days: 7 };
  // 未配置（或空串）：头图带 has-bg，用内置默认背景图（站内路径拼上服务端域名）
  const plain = w.buildHtml({ links, wall: { ...base, hero_bg: '' } }, OPTS);
  assert.ok(plain.includes('class="bf-hero has-bg"'));
  assert.ok(plain.includes('url(&quot;https://beacon.example.com/assets/images/friends-hero.jpg&quot;)'));
  // 后台上传的站内路径：补全服务端域名；外链：原样使用
  const local = w.buildHtml({ links, wall: { ...base, hero_bg: '/uploads/hero-abc123.png' } }, OPTS);
  assert.ok(local.includes('url(&quot;https://beacon.example.com/uploads/hero-abc123.png&quot;)'));
  const remote = w.buildHtml({ links, wall: { ...base, hero_bg: 'https://img.example.com/bg.jpg?w=1600' } }, OPTS);
  assert.ok(remote.includes('url(&quot;https://img.example.com/bg.jpg?w=1600&quot;)'));
  // none：不用背景图，回到白底渐变卡片（无 has-bg、无内联背景变量）
  const none = w.buildHtml({ links, wall: { ...base, hero_bg: 'none' } }, OPTS);
  assert.ok(!none.includes('has-bg'));
  assert.ok(!none.includes('--bf-hero-bg'));
  // 非法协议回退到内置默认图
  const bad = w.buildHtml({ links, wall: { ...base, hero_bg: 'javascript:alert(1)' } }, OPTS);
  assert.ok(bad.includes('url(&quot;https://beacon.example.com/assets/images/friends-hero.jpg&quot;)'));
});
