'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const test = require('node:test');
const assert = require('node:assert/strict');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-weekly-report-'));
process.env.DATA_DIR = TMP_DIR;

require('../server/migrations').runMigrations();
const { db, setSetting } = require('../server/db');
const weeklyReport = require('../server/weekly-report');
const notify = require('../server/notify');

const HOOKS = [];
let port = 0;
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (req.url === '/hook') {
      try {
        HOOKS.push(JSON.parse(body));
      } catch {
        HOOKS.push({ raw: body });
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{"ok":true}');
    }
    res.writeHead(404);
    res.end();
  });
});

test.before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
});

test.after(() => {
  server.close();
});

function seedTraffic() {
  const addDaily = db.prepare(
    `INSERT OR REPLACE INTO traffic_daily (date, pv, uv, humans, spider, ai, scanner, sessions, bounces, dwell, ips)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const addUv = db.prepare('INSERT OR REPLACE INTO traffic_uvday (date, uvid, ip, pv) VALUES (?, ?, ?, ?)');
  // 本周：2027-01-01 ~ 2027-01-07；上周：2026-12-25 ~ 2026-12-31
  addDaily.run('2027-01-02', 100, 50, 60, 30, 5, 5, 10, 3, 500, 50);
  addUv.run('2027-01-02', 'u1', '1.1.1.1', 60);
  addUv.run('2027-01-02', 'u2', '1.1.1.2', 40);
  addDaily.run('2027-01-05', 200, 120, 140, 50, 10, 0, 25, 5, 1500, 120);
  addUv.run('2027-01-05', 'u3', '1.1.1.3', 100);
  addUv.run('2027-01-05', 'u4', '1.1.1.4', 100);
  addDaily.run('2026-12-28', 150, 80, 90, 50, 10, 0, 18, 4, 900, 80);
  addUv.run('2026-12-28', 'u9', '1.1.1.9', 150);
  // 后来某天的数据不应计入本周（今天 2027-01-08 不算）
  addDaily.run('2027-01-08', 999, 999, 999, 0, 0, 0, 0, 0, 0, 0);

  const addLog = db.prepare(
    `INSERT INTO traffic_log (ts, day, hour, uvid, url, title, ua_type, source_name)
     VALUES (?, ?, ?, ?, ?, ?, 'human', '')`
  );
  const ts = Math.floor(Date.parse('2027-01-02T02:00:00Z') / 1000);
  for (let i = 0; i < 3; i += 1) addLog.run(ts + i, '2027-01-02', 10, 'u1', '/2027/01/post-a/', '文章 A');
  addLog.run(ts + 10, '2027-01-02', 10, 'u2', '/2027/01/post-b/', '文章 B');
  addLog.run(ts + 20, '2027-01-02', 10, 'u2', '/2027/01/post-a/', '文章 A');

  const action = db.prepare('INSERT INTO engage_action (path, action, visitor, ts) VALUES (?, ?, ?, ?)');
  const ms = weeklyReport.dayStartMs('2027-01-03', 'Asia/Shanghai') + 3600000;
  action.run('/2027/01/post-a/', 'like', 'v1', ms);
  action.run('/2027/01/post-a/', 'like', 'v2', ms);
  action.run('/2027/01/post-a/', 'collect', 'v1', ms);

  setSetting('index_site', 'https://www.example.com');
  const addIndex = db.prepare(
    `INSERT INTO index_url (url, site, first_seen, last_seen, baseline, baidu_state, baidu_at, bing_state, bing_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const origin = 'https://www.example.com';
  addIndex.run(`${origin}/2027/01/post-a/`, origin, ms, ms, 1, null, null, null, null);
  addIndex.run(`${origin}/2027/01/post-b/`, origin, ms, ms, 1, null, null, null, null);
  addIndex.run(`${origin}/2027/01/post-c/`, origin, ms, ms, 0, 'ok', ms, 'ok', ms);
  addIndex.run(`${origin}/2027/01/post-d/`, origin, ms - 3 * 86400000, ms - 3 * 86400000, 0, 'fail', ms, null, null);
  // 其他站点的记录不应计入本周报
  addIndex.run('https://other.example.org/2027/01/post-x/', 'https://other.example.org', ms, ms, 0, 'ok', ms, 'ok', ms);

  const addFriend = db.prepare(
    `INSERT INTO friend_link (name, url, status, site_state, mutual, cert_days, created_at)
     VALUES (?, ?, 'approved', ?, ?, ?, ?)`
  );
  addFriend.run('正常友链', 'https://good.example', 'ok', 1, 40, Date.now());
  addFriend.run('宕机友链', 'https://down.example', 'down', null, null, Date.now());
  addFriend.run('未互链友链', 'https://noback.example', 'ok', 0, 20, Date.now());
  addFriend.run('证书临期友链', 'https://cert.example', 'ok', 1, 5, Date.now());

  db.prepare('INSERT INTO cert_state (host, days) VALUES (?, ?)').run('www.example.com', 6);
  db.prepare('INSERT INTO cert_state (host, days) VALUES (?, ?)').run('api.example.com', 60);
}

const FIXED_NOW = Date.parse('2027-01-08T02:00:00Z'); // 2027-01-08 10:00 Asia/Shanghai（周五）

test('时间工具：本地日/星期/周起点与上周对比', () => {
  assert.equal(weeklyReport.dayKeyTz(FIXED_NOW, 'Asia/Shanghai'), '2027-01-08');
  assert.equal(weeklyReport.weekdayOf('2027-01-08'), 5);
  assert.equal(weeklyReport.weekdayOf('2027-01-04'), 1);
  assert.equal(weeklyReport.weekKey('2027-01-08'), '2027-01-04');
  assert.equal(weeklyReport.shiftDay('2027-01-01', -1), '2026-12-31');
  assert.equal(weeklyReport.pctDelta(150, 100), 50);
  assert.equal(weeklyReport.pctDelta(100, 0), 100);
});

test('buildReport 聚合流量 / 热门文章 / 互动 / 零访问 / 收录 / 友链 / 证书', () => {
  seedTraffic();
  const report = weeklyReport.buildReport({ now: FIXED_NOW });
  assert.deepEqual(report.range, {
    start: '2027-01-01',
    end: '2027-01-07',
    prevStart: '2026-12-25',
    prevEnd: '2026-12-31',
    today: '2027-01-08',
  });
  assert.match(report.title, /内容运营周报 2027-01-01 ~ 2027-01-07/);

  const t = report.data.traffic;
  assert.equal(t.pv, 300);
  assert.equal(t.human, 200);
  assert.equal(t.uv, 4);
  assert.equal(t.sessions, 35);
  assert.equal(t.bounces, 8);
  assert.equal(t.avgDwell, Math.round(2000 / 35));
  assert.equal(t.delta.pv, 100, '300 vs 上周 150 → +100%');
  assert.equal(t.delta.human, 122.2);

  assert.deepEqual(
    report.data.topPages.map((p) => [p.title, p.pv]),
    [
      ['文章 A', 4],
      ['文章 B', 1],
    ]
  );

  assert.equal(report.data.engage.like, 2);
  assert.equal(report.data.engage.collect, 1);
  assert.equal(report.data.engage.useful, 0);

  assert.equal(report.data.lowVisit.available, true);
  assert.equal(report.data.lowVisit.total, 4);
  assert.equal(report.data.lowVisit.count, 2, 'post-c 和 post-d 本周没有访问');
  assert.deepEqual(
    report.data.lowVisit.sample.map((u) => new URL(u).pathname).sort(),
    ['/2027/01/post-c/', '/2027/01/post-d/']
  );

  assert.equal(report.data.index.total, 4);
  assert.equal(report.data.index.new_urls, 3, 'post-d 是上周发现的');
  assert.equal(report.data.index.baidu_ok, 1);
  assert.equal(report.data.index.bing_ok, 1);
  assert.equal(report.data.index.failed, 1);
  assert.equal(report.data.index.pending, 1, 'post-d 百度失败且未走 IndexNow');

  assert.equal(report.data.friends.total, 4);
  assert.equal(report.data.friends.down, 1);
  assert.equal(report.data.friends.unlinked, 1);
  assert.equal(report.data.friends.cert_expiring, 1);
  assert.equal(report.data.friends.abnormal, 3);
  assert.equal(report.data.certs.count, 1);
  assert.equal(report.data.certs.hosts[0].host, 'www.example.com');

  assert.match(report.body, /PV：300（较上周 \+100%）/);
  assert.match(report.body, /■ 热门文章/);
  assert.match(report.body, /1\. 文章 A（4 次浏览）/);
  assert.match(report.body, /有 2 个本周没有真人访问/);
  assert.match(report.body, /百度 1 \/ IndexNow 1/);
  assert.match(report.body, /友链：已通过 4 个，异常 3 个/);
  assert.match(report.body, /www\.example\.com 6 天/);
});

test('无 sitemap / 无流量时报告仍可生成且给出说明', () => {
  db.exec('DELETE FROM index_url; DELETE FROM traffic_log;');
  const report = weeklyReport.buildReport({ now: FIXED_NOW });
  assert.equal(report.data.lowVisit.available, false);
  assert.match(report.body, /尚未扫描 sitemap/);
  assert.match(report.body, /本周没有真人浏览记录/);
});

test('定时自动发送：仅在设定的星期与时间之后发一次，渠道收到 report.weekly', async () => {
  notify.createChannel({
    name: '周报 Webhook',
    type: 'webhook',
    config: { url: `http://127.0.0.1:${port}/hook` },
    scope: 'all',
    min_level: 'info',
    active: 1,
    cooldown_sec: 30,
  });
  weeklyReport.saveConfig({ auto: 1, weekday: 5, hour: 9 });

  // 时间未到（08:00）不发
  const early = await weeklyReport.autoTick(Date.parse('2027-01-08T00:00:00Z'));
  assert.equal(early.skipped, true);
  assert.equal(HOOKS.length, 0);

  // 周五 10:00 触发
  const sent = await weeklyReport.autoTick(FIXED_NOW);
  assert.equal(sent.ok, true, sent.error);
  assert.equal(sent.sent, 1);
  assert.equal(HOOKS.length, 1);
  assert.equal(HOOKS[0].event, 'report.weekly');
  assert.match(HOOKS[0].title, /内容运营周报/);
  assert.match(HOOKS[0].body, /■ 流量/);
  assert.match(HOOKS[0].body, /■ 友链与证书/);

  // 同一周不会重复自动发送
  const again = await weeklyReport.autoTick(FIXED_NOW + 3600000);
  assert.equal(again.skipped, true);
  assert.equal(HOOKS.length, 1);

  // 手动发送可以连续重发
  const manual1 = await weeklyReport.send({ manual: true, now: FIXED_NOW });
  assert.equal(manual1.ok, true, manual1.error);
  const manual2 = await weeklyReport.send({ manual: true, now: FIXED_NOW });
  assert.equal(manual2.ok, true, manual2.error);
  assert.equal(HOOKS.length, 3);

  // 关闭自动后不再发送，下次周期靠 week 切换
  weeklyReport.saveConfig({ auto: 0 });
  const off = await weeklyReport.autoTick(Date.parse('2027-01-15T02:00:00Z'));
  assert.equal(off.skipped, true);
  assert.equal(HOOKS.length, 3);
  const ov = weeklyReport.overview();
  assert.equal(ov.config.last_result.ok, true);
  assert.equal(ov.config.auto, false);
});
