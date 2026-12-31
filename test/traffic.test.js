'use strict';

// 独立数据目录：必须在 require('../server/traffic') 之前设置（db.js 加载时就会打开数据库）
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const test = require('node:test');
const assert = require('node:assert/strict');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-traffic-test-'));
process.env.DATA_DIR = TMP_DIR;
// 今日汇总缓存 TTL 调大，保证同一进程内的用例能稳定观察到「置脏后 TTL 内复用」
process.env.TRAFFIC_ROLLUP_TTL_MS = '60000';

const traffic = require('../server/traffic');
const geo = require('../server/geo');
const dateRange = require('../server/date-range');
// 显式执行统一迁移（模块 require 时不再隐式建表）
require('../server/migrations').runMigrations();

const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const PHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const BAIDU_SPIDER = 'Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)';
const GPTBOT = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)';

function fakeReq(ua, ip, extra) {
  return {
    headers: Object.assign({ 'user-agent': ua || '', host: 'blog.example.com' }, extra || {}),
    ip: ip || '',
    socket: { remoteAddress: ip || '' },
  };
}

function beacon(body, ua, ip, extra) {
  return traffic.beaconHandle(body, fakeReq(ua, ip, extra));
}

test.after(() => {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch (err) {
    /* Windows 下 SQLite 文件可能仍被占用，忽略 */
  }
});

/* ---------------- 识别与解析 ---------------- */

test('parseUa: 真人浏览器 / 搜索引擎蜘蛛 / AI 爬虫 / 空 UA', () => {
  const human = traffic.parseUa(CHROME);
  assert.equal(human.uaType, 'human');
  assert.equal(human.botName, '');

  const baidu = traffic.parseUa(BAIDU_SPIDER);
  assert.equal(baidu.uaType, 'spider');
  assert.match(baidu.botName, /Baiduspider/i);

  const gpt = traffic.parseUa(GPTBOT);
  assert.equal(gpt.uaType, 'ai');
  assert.match(gpt.botName, /GPTBot/i);

  // Meta 链接预览 / 索引抓取：伪装桌面 Chrome，但末尾带 meta-webindexer，必须归 spider
  const metaWeb = traffic.parseUa(
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 (compatible; meta-webindexer/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler))'
  );
  assert.equal(metaWeb.uaType, 'spider');
  assert.equal(metaWeb.botName, 'Meta-WebIndexer');
  // 搜狗浏览器 UA 含 "MetaSr"，不能被 meta-webindexer 规则误伤
  const sogou = traffic.parseUa(
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36 SE 2.X MetaSr 1.0'
  );
  assert.equal(sogou.uaType, 'human');

  assert.equal(traffic.parseUa('').uaType, 'scanner');

  assert.equal(traffic.parseBrowser(CHROME), 'Chrome');
  assert.match(traffic.parseOs(CHROME), /Windows/i);
  assert.equal(traffic.parseDevice(CHROME), '桌面');
  assert.equal(traffic.parseDevice(PHONE), '移动');
});

test('parseSource / refKeyword: 搜索引擎来源与外站搜索词', () => {
  const s = traffic.parseSource('https://www.baidu.com/s?wd=hexo%E5%8D%9A%E5%AE%A2', 'blog.example.com');
  assert.deepEqual(s, { type: 'search', name: '百度' });
  assert.equal(traffic.refKeyword('https://www.baidu.com/s?wd=hexo%E5%8D%9A%E5%AE%A2'), 'hexo博客');

  const g = traffic.parseSource('https://www.google.com/search?q=hexo+theme', 'blog.example.com');
  assert.deepEqual(g, { type: 'search', name: 'Google' });
  assert.equal(traffic.refKeyword('https://www.google.com/search?q=hexo+theme'), 'hexo theme');

  // 站内跳转 / 直接访问
  assert.equal(traffic.parseSource('https://blog.example.com/posts/a/', 'blog.example.com').type, 'internal');
  assert.equal(traffic.parseSource('', 'blog.example.com').type, 'direct');
  // 外部链接
  assert.equal(traffic.parseSource('https://other.example.org/page', 'blog.example.com').type, 'external');
  // 伪装的相似域名不算站内
  assert.equal(traffic.hostMatch('blog.example.com.evil.com', 'blog.example.com'), false);
  assert.equal(traffic.hostMatch('blog.example.com', 'blog.example.com'), true);
});

test('normalizeKeyword / sensitiveMatch / categorize / titleIdeas', () => {
  assert.equal(traffic.normalizeKeyword('  Hexo\u3000 博客\t搭建  '), 'Hexo 博客 搭建');
  assert.equal(traffic.kwLower('Hexo 博客'), 'hexo 博客');
  assert.equal(traffic.cut('😀😀😀', 2), '😀😀');

  const hit = traffic.sensitiveMatch('澳门赌场开户送彩金');
  assert.ok(hit);
  assert.equal(hit.cat, '赌博');

  assert.equal(traffic.sensitiveMatch('hexo 博客搭建教程'), null);

  assert.equal(traffic.categorize('民间故事之狐仙'), '民间故事');
  assert.equal(traffic.categorize('办公室里的搞笑瞬间'), '幽默搞笑');
  assert.equal(traffic.categorize('完全不知所云的一组词'), '未分类');

  const ideas = traffic.titleIdeas('狐仙', '志怪灵异', 2);
  assert.ok(Array.isArray(ideas) && ideas.length >= 3);
  assert.ok(ideas.some((x) => x.includes('狐仙')));
  assert.ok(ideas.some((x) => x.includes('优先创作')));
});

test('privacyIp / clientIp / visitorId', () => {
  assert.equal(traffic.privacyIp('114.114.114.114', 'mask'), '114.114.114.0');
  assert.equal(traffic.privacyIp('114.114.114.114', 'none'), '');
  assert.equal(traffic.privacyIp('114.114.114.114', 'full'), '114.114.114.114');
  const hashed = traffic.privacyIp('114.114.114.114', 'hash', 'test-salt');
  assert.match(hashed, /^h:[0-9a-f]{20}$/);

  const req = fakeReq(CHROME, '203.0.113.9', { 'x-forwarded-for': '114.114.114.114, 10.0.0.1' });
  // 默认自动识别：公网直连不信任 XFF，取 TCP 层来源地址，防伪造
  assert.equal(traffic.clientIp(req), '203.0.113.9');
  // 来自本机回环（nginx 等本机反代）→ 只取 XFF 最右侧一段（nginx 追加的真实来源），
  // 左侧客户端伪造值被忽略，无法绕过按 IP 限流
  const loopbackReq = fakeReq(CHROME, '127.0.0.1', { 'x-forwarded-for': '1.2.3.4, 203.0.113.9' });
  assert.equal(traffic.clientIp(loopbackReq), '203.0.113.9');
  // nginx 强制覆盖的 X-Real-IP 同样可信（XFF 缺失时回退使用）
  const realIpReq = fakeReq(CHROME, '127.0.0.1', { 'x-real-ip': '198.51.100.7' });
  assert.equal(traffic.clientIp(realIpReq), '198.51.100.7');
  // 畸形 XFF / X-Real-IP 回退到 TCP 层地址，不采信非法值
  const badReq = fakeReq(CHROME, '127.0.0.1', { 'x-forwarded-for': 'not-an-ip', 'x-real-ip': 'bad' });
  assert.equal(traffic.clientIp(badReq), '127.0.0.1');
  // Docker 网桥网关（宿主机 nginx 经 127.0.0.1 端口映射进来）→ 自动信任真实访客 IP
  const bridgeReq = fakeReq(CHROME, '::ffff:172.20.0.1', { 'x-forwarded-for': '114.114.114.114' });
  assert.equal(traffic.clientIp(bridgeReq), '114.114.114.114');
  // 显式声明在可信反代之后才采信 XFF（仍取最右侧，不采信伪造首段）
  process.env.TRUST_PROXY = '1';
  assert.equal(traffic.clientIp(req), '10.0.0.1');
  // 显式声明永不信任：即使回环来源也不采信
  process.env.TRUST_PROXY = '0';
  assert.equal(traffic.clientIp(loopbackReq), '127.0.0.1');
  delete process.env.TRUST_PROXY;
  assert.equal(traffic.clientIp(req), '203.0.113.9');

  assert.equal(traffic.sanitizeVid('abc'), '');
  assert.equal(traffic.sanitizeVid('visitor-aaaaaa'), 'visitor-aaaaaa');
  assert.equal(traffic.visitorId('visitor-aaaaaa', req, '1.2.3.4', CHROME), 'visitor-aaaaaa');
  assert.match(traffic.visitorId('', req, '1.2.3.4', CHROME), /^[0-9a-f]{16}$/);
});

/* ---------------- 离线地域库 ---------------- */

test('geo: ip2region xdb 查询与格式化', () => {
  const st = geo.status();
  assert.equal(st.available, true);
  const nj = geo.lookup('114.114.114.114');
  assert.ok(nj.includes('江苏') && nj.includes('南京'), `实际结果: ${nj}`);
  const g = geo.lookup('8.8.8.8');
  assert.ok(g.length > 0);
  assert.equal(geo.lookup('192.168.1.10'), '');
  assert.equal(geo.lookup('127.0.0.1'), '');
  assert.equal(geo.lookup('not-an-ip'), '');
  assert.equal(geo.formatRegion('中国|江苏省|南京市|电信|CN'), '江苏·南京');
  assert.equal(geo.formatRegion('中国|北京市|北京市|联通|CN'), '北京');
  assert.equal(geo.formatRegion('中国|广东省|深圳市|电信|CN'), '广东·深圳');
  assert.equal(geo.formatRegion('美国|加利福尼亚州|山景城|Google|US'), '美国·山景城');
});

/* ---------------- 访问写入：去重 / 会话 / 停留补齐 ---------------- */

test('beacon arrive + engage: 写入日志、停留与滚动更新', () => {
  const r1 = beacon(
    { a: 'arrive', u: '/posts/hello-world/', t: 'Hello World', r: 'https://www.baidu.com/s?wd=hexo', h: 'blog.example.com', vid: 'visitor-aaaaaa' },
    CHROME,
    '114.114.114.114'
  );
  assert.equal(r1.ok, true);
  assert.match(r1.k, /^[0-9a-zA-Z]{8,16}$/);
  assert.ok(r1.id > 0);
  assert.equal(r1.q, 1);
  assert.match(r1.s, /^[0-9a-f]{32}$/);

  const eng = beacon({ a: 'engage', k: r1.k, d: 42000, s: 75, vid: 'visitor-aaaaaa' }, CHROME, '114.114.114.114');
  assert.deepEqual(eng, { ok: true });

  // 同 key 5 分钟内再次出现：不再插入新行
  const again = beacon({ a: 'arrive', u: '/posts/hello-world/', h: 'blog.example.com', vid: 'visitor-aaaaaa', k: r1.k }, CHROME, '114.114.114.114');
  assert.equal(again.ok, true);
  assert.equal(again.id, r1.id);

  const list = traffic.detail({ range: 'today' });
  const row = list.rows.find((x) => x.id === r1.id);
  assert.ok(row);
  assert.equal(row.ua_type, 'human');
  assert.equal(row.source_type, 'search');
  assert.equal(row.source_name, '百度');
  assert.equal(row.ref_kw, 'hexo');
  assert.ok(row.dwell >= 42, `dwell=${row.dwell}`); // 同会话下一行会回填更大值
  assert.equal(row.scroll, 75);
  assert.equal(row.js, 1);
  assert.equal(row.region, '江苏·南京');
  assert.equal(row.ip, '114.114.114.0'); // 默认掩码
  assert.equal(row.browser, 'Chrome');
  assert.equal(row.device, '桌面');
});

test('writeVisit: 同 URL 去重窗口、会话续接、30 分钟超时开新会话、上一页停留补齐', () => {
  const base = 1790000000;
  const ua = CHROME;
  const uvid = 'visitor-bbbbbb';
  const ctx = (over) =>
    Object.assign(
      {
        time: base,
        ua,
        uat: 'human',
        bot: '',
        ip: '8.8.8.8',
        uvid,
        url: '/p/1',
        title: 'P1',
        referer: '',
        srctype: 'direct',
        srcname: '直接访问',
        refkw: '',
        key: '',
        js: 1,
      },
      over
    );

  const a = traffic.writeVisit(ctx({ time: base + 10, url: '/p/1' }));
  assert.ok(a && a.id > 0);
  assert.equal(a.seq, 1);

  // 10 秒后同 URL（去重窗口 60 秒内）→ 采纳旧行
  const b = traffic.writeVisit(ctx({ time: base + 20, url: '/p/1' }));
  assert.equal(b.id, a.id);

  // 70 秒后同 URL（超出窗口）→ 新行、同会话 seq+1，并回填上一页停留
  const c = traffic.writeVisit(ctx({ time: base + 90, url: '/p/1' }));
  assert.notEqual(c.id, a.id);
  assert.equal(c.session, a.session);
  assert.equal(c.seq, 2);

  // 70 秒后换页面 → 仍同会话 seq 3
  const d = traffic.writeVisit(ctx({ time: base + 160, url: '/p/2' }));
  assert.equal(d.session, a.session);
  assert.equal(d.seq, 3);

  // 超过 30 分钟 → 新会话
  const e = traffic.writeVisit(ctx({ time: base + 160 + 1801, url: '/p/3' }));
  assert.notEqual(e.session, a.session);
  assert.equal(e.seq, 1);

  const rows = traffic.detail({ range: 'custom', start: traffic.dayKey(base), end: traffic.dayKey(base + 4000) }).rows;
  const byId = new Map(rows.map((r) => [r.id, r]));
  // a 的停留由 b/c 的时间差补齐（70 秒，封顶 1800）
  assert.ok(byId.get(a.id).dwell >= 70 && byId.get(a.id).dwell <= 1800);
});

test('beacon: 蜘蛛 / AI 爬虫 / 空 UA 扫描器与 context 过滤', () => {
  const s = beacon({ a: 'arrive', u: '/', t: '首页', h: 'blog.example.com' }, BAIDU_SPIDER, '220.181.108.1');
  assert.equal(s.ok, true);
  const g = beacon({ a: 'arrive', u: '/feed.xml', t: 'Feed', h: 'blog.example.com' }, GPTBOT, '20.15.1.2');
  assert.equal(g.ok, true);
  const sc = beacon({ a: 'arrive', u: '/wp-login.php', h: 'blog.example.com' }, '', '45.155.205.1');
  assert.equal(sc.ok, true);
  // 未知 action
  assert.equal(beacon({ a: 'nope' }, CHROME, '1.2.3.4').ok, false);

  const today = traffic.dayKey();
  const list = traffic.detail({ range: 'custom', start: today, end: today, page: 1 });
  const byUrl = new Map(list.rows.map((r) => [r.url, r]));
  assert.equal(byUrl.get('/').ua_type, 'spider');
  assert.match(byUrl.get('/').bot_name, /Baiduspider/i);
  assert.equal(byUrl.get('/feed.xml').ua_type, 'ai');
  assert.equal(byUrl.get('/wp-login.php').ua_type, 'scanner');

  // 停用统计后不再写入
  traffic.saveSettings({ enabled: false });
  const off = beacon({ a: 'arrive', u: '/off', h: 'blog.example.com' }, CHROME, '114.114.114.114');
  assert.equal(off.ok, false);
  assert.equal(off.e, 'off');
  assert.equal(beacon({ a: 'search', q: '关停状态搜索词' }, CHROME, '114.114.114.114').e, 'off');
  assert.equal(
    beacon({ a: 'event', e: 'out', u: '/', t: 'https://other.example/' }, CHROME, '114.114.114.114').e,
    'off'
  );
  traffic.saveSettings({ enabled: true });
});

/* ---------------- 搜索词记录 / 屏蔽 / 词库 ---------------- */

test('recordSearch: 正常记录、翻页跳过、重复去重、无结果计数', () => {
  const base = traffic.dayKey() + ' 00:00:00';
  const t0 = Math.floor(new Date(base.replace(' ', 'T')).getTime() / 1000) + 3600;
  const now = Math.floor(Date.now() / 1000);
  const time = Math.min(now, t0);

  const r1 = traffic.recordSearch({ kw: '  hexo   主题推荐 ', results: 8, page: 1, ua: CHROME, ip: '114.114.114.114', time });
  assert.equal(r1.ok, true);
  assert.equal(r1.keyword, 'hexo 主题推荐');

  // 同访客同词 60 秒内重复
  const dup = traffic.recordSearch({ kw: 'hexo 主题推荐', results: 8, page: 1, ua: CHROME, ip: '114.114.114.114', time: time + 5 });
  assert.equal(dup.ok, false);
  assert.equal(dup.skipped, 'dup');

  // 翻页不记录
  const p2 = traffic.recordSearch({ kw: 'hexo 主题推荐', results: 8, page: 2, ua: CHROME, ip: '114.114.114.114', time: time + 10 });
  assert.equal(p2.skipped, 'page');

  // 机器人搜索不记录
  const bot = traffic.recordSearch({ kw: '蜘蛛 搜索', results: 1, page: 1, ua: BAIDU_SPIDER, ip: '220.181.108.1', time });
  assert.equal(bot.skipped, 'bot');

  // 无结果关键词
  const zero = traffic.recordSearch({ kw: '站内没有的冷门词', results: 0, page: 1, ua: PHONE, ip: '8.8.8.8', time });
  assert.equal(zero.ok, true);

  const sl = traffic.searchList({ range: 'today' });
  const kwRow = sl.rows.find((x) => x.kw === 'hexo 主题推荐');
  assert.ok(kwRow, '搜索词应出现在列表');
  assert.equal(kwRow.c, 1);
  const zeroRow = sl.rows.find((x) => x.kw === '站内没有的冷门词');
  assert.ok(zeroRow);
  assert.equal(zeroRow.zero, 1);

  const lib = traffic.kwlib({});
  const zeroKw = lib.rows.find((x) => x.keyword === '站内没有的冷门词');
  assert.ok(zeroKw);
  assert.equal(zeroKw.zero, 1);
  assert.ok(lib.top.some((x) => x.keyword === '站内没有的冷门词' && Array.isArray(x.ideas)));
});

test('自动识别：敏感词、拆字 / 繁体、广告引流、垃圾词', () => {
  const ok = traffic.recordSearch({ kw: '澳门赌场开户优惠', results: 5, page: 1, ua: CHROME, ip: '114.114.114.114' });
  assert.equal(ok.ok, false);
  assert.equal(ok.skipped, 'sensitive');
  assert.equal(ok.blocked, true);
  assert.equal(ok.autoBlocked, true);
  assert.equal(ok.category, '赌博');

  // 自动识别记录写入
  const blocks = traffic.blocklist();
  assert.ok(blocks.includes('赌场'));

  const check = traffic.searchCheck('澳门赌场');
  assert.equal(check.blocked, true);
  assert.ok(['sensitive', 'auto'].includes(check.reason));

  // 拆字 / 全角 / 繁体也能识别
  assert.equal(traffic.searchCheck('澳门 赌 场').blocked, true);
  assert.equal(traffic.searchCheck('澳門賭場').blocked, true);
  assert.equal(traffic.searchCheck('ＭＡＣＡＯ　賭場').blocked, true);

  // 广告引流：联系方式 / 优惠券 / 网址 / 手机号
  const ad = traffic.recordSearch({ kw: '加我微信领优惠券', results: 1, page: 1, ua: CHROME, ip: '114.114.114.120' });
  assert.equal(ad.ok, false);
  assert.equal(ad.skipped, 'blocked');
  assert.equal(ad.category, '广告引流');

  const adCheck = traffic.searchCheck('加微信送资料');
  assert.equal(adCheck.blocked, true);
  assert.equal(adCheck.reason, 'auto');
  // 公开接口不回传命中的具体规则词与分类，避免暴露屏蔽词库
  assert.equal(adCheck.word, undefined);
  assert.equal(adCheck.category, undefined);
  assert.equal(traffic.searchCheck('https://spam.example.xyz/abc').blocked, true);
  assert.equal(traffic.searchCheck('联系 13800138000').blocked, true);

  // 垃圾词：重复字符 / 纯符号 / 超长数字
  assert.equal(traffic.searchCheck('aaaaaaa').blocked, true);
  assert.equal(traffic.searchCheck('????').blocked, true);
  assert.equal(traffic.searchCheck('12345678901').blocked, true);

  // 正常技术 / 内容搜索不会被误判
  for (const kw of ['manim 动画教程', 'hexo 主题推荐', '聊斋 故事', 'python 3.12', '2026 新年']) {
    assert.equal(traffic.searchCheck(kw).blocked, false, kw);
  }

  // 敏感词 / 广告词不允许标为有价值（也不能加入词库）
  assert.throws(() => traffic.flagSearch('澳门赌场', 'star'), /敏感/);
  assert.throws(() => traffic.flagSearch('加我微信吧', 'star'), /自动识别|敏感/);
  assert.throws(() => traffic.addKwManual('加微信领优惠券', ''), /自动识别|敏感/);

  // 清空自动识别记录：记录清空，但规则仍然生效
  const cleared = traffic.clearAutoBlocks();
  assert.ok(cleared.had >= 1);
  assert.equal(traffic.blocklist().includes('赌场'), false);
  const again = traffic.searchCheck('澳门赌场');
  assert.equal(again.blocked, true);
  assert.equal(again.reason, 'sensitive');
  traffic.clearAutoBlocks();
});

test('兜底屏蔽词与自动识别历史记录：隐藏与恢复', () => {
  // 兜底：单条搜索词手动屏蔽 / 移除
  const kw = '兜底解除测试词';
  const rec = traffic.recordSearch({ kw, results: 1, page: 1, ua: CHROME, ip: '114.114.114.116' });
  assert.equal(rec.ok, true);

  traffic.flagSearch(kw, 'block');
  assert.equal(traffic.manualBlocks().includes(kw), true);
  assert.equal(traffic.searchCheck(kw).blocked, true);
  assert.equal(traffic.searchList({ range: 'today', sf: 'all' }).rows.some((x) => x.kwl === kw), false);

  traffic.flagSearch(kw, 'unblock');
  assert.equal(traffic.searchCheck(kw).blocked, false);
  assert.equal(traffic.searchList({ range: 'today', sf: 'all' }).rows.some((x) => x.kwl === kw), true);

  // 关闭自动识别时广告词会入库；重新开启后扫描历史自动隐藏，清空识别记录后恢复显示
  traffic.saveSettings({ auto_block: false });
  const spamKw = '历史遗留 加微信';
  const rec2 = traffic.recordSearch({ kw: spamKw, results: 1, page: 1, ua: CHROME, ip: '114.114.114.118' });
  assert.equal(rec2.ok, true);
  traffic.saveSettings({ auto_block: true });
  const swept = traffic.autoSweep();
  assert.ok(swept >= 1);
  assert.equal(traffic.searchList({ range: 'today', sf: 'all' }).rows.some((x) => x.kwl === spamKw), false);

  const cleared = traffic.clearAutoBlocks();
  assert.ok(cleared.restored >= 1);
  assert.equal(traffic.searchList({ range: 'today', sf: 'all' }).rows.some((x) => x.kwl === spamKw), true);
});

test('searchList 筛选在 SQL 层完成', () => {
  const kw = '筛选测试词';
  traffic.recordSearch({ kw, results: 0, page: 1, ua: CHROME, ip: '114.114.114.117' });

  const zero = traffic.searchList({ range: 'today', sf: 'zero' });
  assert.ok(zero.rows.some((x) => x.kwl === kw && x.zero > 0));

  traffic.flagSearch(kw, 'star');
  const star = traffic.searchList({ range: 'today', sf: 'star' });
  assert.ok(star.rows.length >= 1 && star.rows.every((x) => x.star));
  assert.ok(star.rows.some((x) => x.kwl === kw));
  traffic.flagSearch(kw, 'unstar');
});

test('日期区间解析：traffic / engage 共用 date-range', () => {
  const today = '2026-12-20';
  const common = {
    today,
    allowed: ['today', 'yesterday', '7d', '30d', 'all', 'custom'],
    fallback: 'today',
    rangeDays: { '7d': 7, '30d': 30 },
    allStart: '1970-01-01',
  };
  assert.equal(dateRange.validDay('2026-02-31'), false);
  assert.equal(dateRange.validDay('2026-02-28'), true);
  assert.equal(dateRange.diffDays('2026-12-18', today), 2);

  assert.deepEqual(dateRange.resolveRange({ range: 'today' }, common), { range: 'today', start: today, end: today });
  assert.deepEqual(dateRange.resolveRange({ range: 'yesterday' }, common), {
    range: 'yesterday',
    start: '2026-12-19',
    end: '2026-12-19',
  });
  const week = dateRange.resolveRange({ range: '7d' }, common);
  assert.equal(week.start, '2026-12-14');
  assert.equal(week.end, today);
  const custom = dateRange.resolveRange({ range: 'custom', start: '2026-12-05', end: '2026-12-01' }, common);
  assert.equal(custom.start, '2026-12-01');
  assert.equal(custom.end, '2026-12-05');
  assert.equal(dateRange.resolveRange({ range: 'bad' }, common).range, 'today');

  // 互动统计：未知 range 回退 30d，「全部」使用覆盖历史的哨兵日期
  const eng = {
    today,
    allowed: ['today', 'yesterday', '7d', '30d', '90d', 'all', 'custom'],
    fallback: '30d',
    rangeDays: { '7d': 7, '30d': 30, '90d': 90 },
    allStart: '0000-00-00',
    allEnd: '9999-12-31',
  };
  const month = dateRange.resolveRange({ range: 'nope' }, eng);
  assert.equal(month.range, '30d');
  assert.equal(month.start, '2026-11-21');
  assert.equal(month.end, today);
  assert.deepEqual(dateRange.resolveRange({ range: 'all' }, eng), {
    range: 'all',
    start: '0000-00-00',
    end: '9999-12-31',
  });
  assert.equal(traffic.resolveRange({ range: 'all' }).start, '1970-01-01');
  assert.equal(traffic.resolveRange({ range: 'bad' }).range, 'today');
});

test('关键词词库: 手动添加、分类、重点/已写/忽略、删除', () => {
  const added = traffic.addKwManual('  狐仙  故事 ', '志怪灵异');
  assert.equal(added.existing, false);
  assert.equal(added.category, '志怪灵异');

  const again = traffic.addKwManual('狐仙 故事', '民间故事');
  assert.equal(again.existing, true);

  assert.throws(() => traffic.addKwManual('澳门赌场', ''), /敏感/);
  assert.throws(() => traffic.addKwManual('', ''), /为空/);

  assert.match(traffic.setKwCat('狐仙 故事', '民间故事').message, /民间故事/);
  assert.throws(() => traffic.setKwCat('狐仙 故事', '不存在的分类'), /分类无效/);

  assert.match(traffic.flagKw('狐仙 故事', 'star').message, /重点/);
  assert.match(traffic.flagKw('狐仙 故事', 'write').message, /已写/);
  assert.match(traffic.flagKw('狐仙 故事', 'unwrite').message, /待写/);
  assert.match(traffic.flagKw('狐仙 故事', 'ignore').message, /忽略/);
  assert.match(traffic.flagKw('狐仙 故事', 'unignore').message, /待写/);
  assert.throws(() => traffic.flagKw('狐仙 故事', 'oops'), /未知操作/);

  // 筛选
  const todo = traffic.kwlib({ ks: 'todo' });
  assert.ok(todo.rows.some((x) => x.keyword === '狐仙 故事'));
  const byCat = traffic.kwlib({ kc: '民间故事' });
  assert.ok(byCat.rows.every((x) => x.category === '民间故事'));
  // 分类计数不含未匹配分类
  assert.equal(traffic.kwlib({ kc: '不存在' }).filter.kc, '');

  const del = traffic.delKw('狐仙 故事');
  assert.match(del.message, /删除/);
  assert.equal(traffic.kwlib({}).rows.some((x) => x.keyword === '狐仙 故事'), false);
});

test('词库隐藏被屏蔽的词：解除屏蔽后词条与统计恢复', () => {
  const kw = '屏蔽可见性测试词';
  traffic.addKwManual(kw, '');
  const before = traffic.kwlib({});
  assert.ok(before.rows.some((r) => r.keyword === kw));
  const baseBlocked = before.blocked;

  traffic.flagSearch(kw, 'block');
  const hidden = traffic.kwlib({});
  assert.equal(hidden.rows.some((r) => r.keyword === kw), false);
  assert.equal(hidden.top.some((r) => r.keyword === kw), false);
  assert.equal(hidden.kpi.total, before.kpi.total - 1);
  assert.equal(hidden.blocked, baseBlocked + 1);
  assert.throws(() => traffic.flagKw(kw, 'star'), /屏蔽/);

  traffic.flagSearch(kw, 'unblock');
  const restored = traffic.kwlib({});
  assert.equal(restored.rows.some((r) => r.keyword === kw), true);
  assert.equal(restored.kpi.total, before.kpi.total);
  assert.equal(restored.blocked, baseBlocked);
  traffic.delKw(kw);
});

/* ---------------- 汇总与后台查询 ---------------- */

test('rollupDay / overview / sessions / bots / CSV', () => {
  const today = traffic.dayKey();
  const rolled = traffic.rollupDay(today);
  assert.ok(rolled && rolled.pv > 0);
  assert.ok(rolled.humans > 0 && rolled.spider >= 1 && rolled.ai >= 1 && rolled.scanner >= 1);
  // 幂等
  const rolled2 = traffic.rollupDay(today);
  assert.equal(rolled2.pv, rolled.pv);
  assert.equal(rolled2.humans, rolled.humans);

  const range = traffic.overviewRange(today, today);
  assert.equal(range.pv, rolled.pv);
  assert.equal(range.human, rolled.humans);

  const ov = traffic.overview({ range: 'today' });
  assert.equal(ov.kpi.pv, rolled.pv);
  assert.equal(ov.kpi.sessions, rolled.sessions);
  assert.ok(ov.hours.length === 24);
  assert.ok(ov.sources.length > 0);
  assert.ok(ov.tops.length > 0);
  assert.ok(ov.bots.length >= 2);
  assert.ok(['hour', 'day'].includes(ov.trendMode));

  // 7 天视图：趋势补零到 7 天
  const ov7 = traffic.overview({ range: '7d' });
  assert.equal(ov7.trend.length, 7);
  assert.ok(ov7.prev);

  // 自定义范围（开始晚于结束自动交换）
  const custom = traffic.resolveRange({ range: 'custom', start: '2026-02-02', end: '2026-02-01' });
  assert.equal(custom.start, '2026-02-01');
  assert.equal(custom.end, '2026-02-02');
  assert.equal(traffic.resolveRange({ range: 'bad' }).range, 'today');

  const ses = traffic.sessions({ range: 'today' });
  assert.ok(ses.kpi.sessions > 0);
  assert.ok(Array.isArray(ses.entryPages) && Array.isArray(ses.exitPages) && Array.isArray(ses.regions));
  assert.ok(ses.entryPages.length > 0);
  assert.ok(ses.regions.some((x) => x.r.includes('南京')));

  const b = traffic.bots({ range: 'today' });
  assert.ok(b.rows.length >= 2);
  assert.equal(b.totals.pv, rolled.pv);

  // CSV 导出
  const csv = traffic.detailCsv({ range: 'today' });
  assert.ok(csv.startsWith('\uFEFF'));
  assert.match(csv, /时间,日期,小时,IP/);
  assert.ok(csv.includes('/posts/hello-world/'));

  // 分页
  const p1 = traffic.detail({ range: 'today', page: 1 });
  assert.ok(p1.total >= rolled.pv);
  assert.ok(p1.rows.length <= p1.pageSize);
  const pHuge = traffic.detail({ range: 'today', page: 9999 });
  assert.equal(pHuge.page, pHuge.totalPages);
});

test('概览 KPI: UV 只统计真人，蜘蛛不影响 UV', () => {
  // 单独用一天的隔离测试：清理后只写 1 个真人 + 2 个蜘蛛
  traffic.clearData('all');
  const today = traffic.dayKey();
  // 清空后历史日汇总可能仍有今天以外的数据，直接重算今天
  const r = beacon({ a: 'arrive', u: '/only-human', t: 'T', h: 'blog.example.com', vid: 'visitor-cccccc' }, CHROME, '114.114.114.114');
  assert.equal(r.ok, true);
  beacon({ a: 'arrive', u: '/sp1', h: 'blog.example.com' }, BAIDU_SPIDER, '220.181.108.1');
  beacon({ a: 'arrive', u: '/sp2', h: 'blog.example.com' }, GPTBOT, '20.15.1.2');
  traffic.rollupDay(today);

  const ov = traffic.overview({ range: 'today' });
  assert.equal(ov.kpi.human, 1);
  assert.equal(ov.kpi.uv, 1);
  assert.equal(ov.kpi.ip, 1);
  assert.equal(ov.kpi.spider, 1);
  assert.equal(ov.kpi.ai, 1);
  assert.equal(ov.kpi.pv, 3);
});

test('今日汇总缓存：写入置脏后 TTL 内复用，显式 rollupDay 立即刷新', () => {
  const today = traffic.dayKey();
  const base = traffic.overview({ range: 'today' }).kpi.pv;
  const r = beacon(
    { a: 'arrive', u: '/cache-dirty-test', t: '缓存测试', h: 'blog.example.com', vid: 'cache-test-uvid-001' },
    CHROME,
    '114.114.114.115'
  );
  assert.equal(r.ok, true);

  // 有新访问但仍在 TTL 内：复用上次汇总，不重新全表扫描
  const cached = traffic.overview({ range: 'today' }).kpi.pv;
  assert.equal(cached, base);

  // 显式重算后缓存同步刷新，能看到新访问
  traffic.rollupDay(today);
  const fresh = traffic.overview({ range: 'today' }).kpi.pv;
  assert.equal(fresh, base + 1);
});

/* ---------------- 开放接口 / 多站 / 推送 ---------------- */

test('publicApi: 令牌校验与各 action', () => {
  assert.throws(() => traffic.publicApi('ping', {}, ''), (e) => e.status === 401);
  assert.throws(() => traffic.publicApi('ping', {}, 'wrong-token'), (e) => e.status === 401);

  const token = traffic.getSettings().api_token;
  assert.equal(traffic.tokenOk(token), true);
  assert.equal(traffic.tokenOk(token + 'x'), false);

  assert.equal(traffic.publicApi('ping', {}, token).ok, true);
  assert.equal(traffic.publicApi('overview', { range: 'today' }, token).kpi.pv >= 1, true);
  assert.ok(Array.isArray(traffic.publicApi('daily', { range: '7d' }, token).rows));
  assert.ok(Array.isArray(traffic.publicApi('pages', { range: 'today', limit: 5 }, token).rows));
  assert.ok(Array.isArray(traffic.publicApi('sources', { range: 'today' }, token).rows));
  assert.ok(Array.isArray(traffic.publicApi('bots', { range: 'today' }, token).rows));
  assert.ok(Array.isArray(traffic.publicApi('search', { range: 'today' }, token).rows));
  assert.ok(Array.isArray(traffic.publicApi('keywords', {}, token).rows));
  assert.ok(typeof traffic.publicApi('sessions', { range: 'today' }, token).kpi.sessions === 'number');
  assert.throws(() => traffic.publicApi('unknown', {}, token), (e) => e.status === 400);

  const regen = traffic.regenToken();
  assert.notEqual(regen.token, token);
  assert.equal(traffic.tokenOk(token), false);
  assert.equal(traffic.tokenOk(regen.token), true);
});

test('peerIngest / peers: 多站数据写入与聚合', () => {
  const today = traffic.dayKey();
  const res = traffic.publicApi(
    'ingest',
    { site: 'sub.example.com', label: '分站一', date: today, pv: 100, uv: 40, humans: 80, sessions: 50, bounces: 10, dwell: 5000, spider: 12, ai: 3, scanner: 2 },
    traffic.getSettings().api_token
  );
  assert.equal(res.ok, true);
  // 同站同日再次写入 → 覆盖更新（幂等）
  traffic.peerIngest({ site: 'sub.example.com', label: '分站一', date: today, pv: 120, uv: 45, humans: 90, sessions: 55, bounces: 11, dwell: 5500, spider: 12, ai: 3, scanner: 2 });
  assert.throws(() => traffic.peerIngest({ site: '', date: today }), /无效/);

  const p = traffic.peers({ range: 'today' });
  assert.equal(p.rows.length, 1);
  assert.equal(p.rows[0].pv, 120);
  assert.equal(p.rows[0].uv, 45);
  assert.equal(p.rows[0].label, '分站一');
  assert.ok(p.updatedAt > 0);
});

test('webhookSend / hubReport: 默认拒绝内网与云元数据地址（防 SSRF）', async () => {
  traffic.saveSettings({
    webhook_enabled: true,
    webhook_url: 'http://169.254.169.254/latest/meta-data/',
    webhook_type: 'json',
  });
  const r = await traffic.webhookSend(traffic.dayKey(), true);
  assert.equal(r.ok, false);
  assert.match(r.error, /内网|保留|拒绝/);
  traffic.saveSettings({ webhook_enabled: false, webhook_url: '' });
});

test('webhookSend / hubReport: 本地 HTTP 服务接收推送', async () => {
  // 本用例推送目标是本机回环，需显式放开内网访问（生产默认拦截内网地址）
  process.env.ALLOW_PRIVATE_FETCH = '1';
  const received = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      received.push({ url: req.url, headers: req.headers, body: raw });
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('ok');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  try {
    // 有今天的汇总数据后以 JSON 格式推送
    traffic.rollupDay(traffic.dayKey());
    traffic.saveSettings({ webhook_enabled: true, webhook_url: `${base}/hook`, webhook_type: 'json', site_label: '测试博客' });

    // 没有可推送数据时给出明确错误
    const empty = await traffic.webhookSend('1999-01-01', true);
    assert.equal(empty.ok, false);
    assert.match(empty.error, /没有可推送|没有可汇总/);

    const r = await traffic.webhookSend(traffic.dayKey(), false);
    assert.equal(r.ok, true);
    const last = received[received.length - 1];
    assert.equal(last.url, '/hook');
    assert.match(last.headers['content-type'], /application\/json/);
    const payload = JSON.parse(last.body);
    assert.ok(payload.site && payload.site.length > 0);
    assert.equal(payload.label, '测试博客');
    assert.ok(payload.pv >= 1);
    assert.match(payload.text, /流量日报/);

    // 企业微信格式
    traffic.saveSettings({ webhook_type: 'wecom' });
    const w = await traffic.webhookSend(traffic.dayKey(), false);
    assert.equal(w.ok, true);
    const wecom = JSON.parse(received[received.length - 1].body);
    assert.equal(wecom.msgtype, 'markdown');

    // 多站上报：带 X-Traffic-Token 头，自动补 action=ingest
    const token = traffic.getSettings().api_token;
    traffic.saveSettings({ hub_url: `${base}/hub`, hub_token: token });
    const h = await traffic.hubReport(traffic.dayKey());
    assert.equal(h.ok, true);
    const hubReq = received[received.length - 1];
    assert.equal(hubReq.url, '/hub?action=ingest');
    assert.equal(hubReq.headers['x-traffic-token'], token);
    const hubBody = JSON.parse(hubReq.body);
    assert.equal(hubBody.site, payload.site);
    assert.equal(hubBody.pv, payload.pv);

    // 推送地址非法
    traffic.saveSettings({ hub_url: 'ftp://bad' });
    const bad = await traffic.hubReport(traffic.dayKey());
    assert.equal(bad.ok, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    delete process.env.ALLOW_PRIVATE_FETCH;
    traffic.saveSettings({ webhook_enabled: false, webhook_url: '', hub_url: '', hub_token: '' });
  }
});

test('设置读写与清理 / 重置', () => {
  const saved = traffic.saveSettings({
    enabled: true,
    dedupe: true,
    dedupe_secs: 99999, // 夹取到 3600
    retain_days: -5, // 夹取到 0
    ip_mode: 'unknown', // 回退到 mask
    site_label: '  我的  Hexo  博客 ',
    search_url: 'javascript:alert(1)', // 非法被清空
    webhook_type: 'nope', // 回退到 json
    webhook_url: 'ftp://bad',
  });
  assert.equal(saved.dedupe_secs, 3600);
  assert.equal(saved.retain_days, 0);
  assert.equal(saved.ip_mode, 'mask');
  assert.equal(saved.site_label, '我的 Hexo 博客');
  assert.equal(saved.search_url, '');
  assert.equal(saved.webhook_type, 'json');
  assert.equal(saved.webhook_url, '');

  // 清除蜘蛛记录
  const { db } = require('../server/db');
  const yest = traffic.shiftDay(traffic.dayKey(), -1);
  db.prepare(
    "INSERT INTO traffic_log (ts, day, hour, uvid, url, ua_type, bot_name) VALUES (?, ?, 12, 'test-bot-uvid', '/', 'spider', 'TestSpider')"
  ).run(Math.floor(Date.parse(`${yest}T12:00:00Z`) / 1000), yest);
  traffic.rollupDay(yest);
  const yBefore = traffic.dailyRow(yest);
  assert.equal(yBefore.pv, yBefore.humans + yBefore.spider);

  const before = traffic.overview({ range: 'today' }).kpi;
  assert.ok(before.spider + before.ai + before.scanner >= 1);
  const bot = traffic.clearData('bot');
  assert.equal(bot.ok, true);
  const after = traffic.overview({ range: 'today' }).kpi;
  assert.equal(after.spider + after.ai + after.scanner, 0);
  assert.equal(after.human, before.human);
  // 历史日汇总的 pv 也要同步扣掉已清空的爬虫
  const yAfter = traffic.dailyRow(yest);
  assert.equal(yAfter.spider, 0);
  assert.equal(yAfter.pv, yAfter.humans);

  // 清理超期明细：保留天数设为 0 时不执行
  assert.equal(traffic.clearData('old').ok, false);
  assert.equal(traffic.clearData('nope').ok, false);

  // 彻底重置：保留屏蔽词与设置，清空数据与词库
  traffic.flagSearch('保留我', 'block');
  traffic.addKwManual('会被清掉的词', '');
  const reset = traffic.resetAll();
  assert.equal(reset.ok, true);
  assert.deepEqual(traffic.manualBlocks(), ['保留我']);
  assert.equal(traffic.kwlib({}).kpi.total, 0);
  assert.equal(traffic.overview({ range: 'all' }).kpi.pv, 0);
  assert.equal(traffic.peers({ range: 'all' }).rows.length, 0);
  traffic.flagSearch('保留我', 'unblock');
});
