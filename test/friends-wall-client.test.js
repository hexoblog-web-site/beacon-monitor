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
  while ((m = re.exec(html))) out.push([m[1], Number(m[2])]);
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
  assert.ok(html.indexOf('三篇') < html.indexOf('两篇'));
  // 无 RSS 即使 posts_365 很多也进「周游列国中」
  assert.ok(html.indexOf('周游列国中') < html.indexOf('无RSS'));
  // 申请友链按钮
  assert.match(html, /href="https:\/\/beacon\.example\.com\/apply"/);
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
  assert.ok(html.indexOf('刚失联') > html.indexOf('间歇性发作'));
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
  assert.match(html, /<details class="flink-hole"><summary>小黑屋<span class="flink-group-count">1<\/span><\/summary>/);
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
