'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-friends-wall-test-'));
process.env.DATA_DIR = TMP_DIR;

const friends = require('../server/friends');
const { db } = require('../server/db');
require('../server/migrations').runMigrations();

test.after(() => {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch (err) {
    /* Windows 下 SQLite 文件可能仍被占用，忽略 */
  }
});

const DAY = 86400000;

test('wallConfig: 默认阶梯', () => {
  const cfg = friends.wallConfig();
  assert.deepEqual(
    cfg.tiers.map((t) => [t.min, t.name, t.emoji]),
    [
      [20, '生产队的驴', '🐴'],
      [10, '稳定输出中', '⚙️'],
      [5, '间歇性发作', '⚡'],
      [1, '诈尸式更新', '🧟'],
      [0, '已金盆洗手', '🧼'],
    ]
  );
  assert.equal(cfg.roam, '周游列国中');
  assert.equal(cfg.roam_emoji, '🌍');
  assert.equal(cfg.hole_days, 7);
});

test('wallConfig: 可自定义并校验（门槛递减、组名不重复、最后一档为 0）', () => {
  const custom = {
    tiers: [
      { min: 30, name: '大佬', emoji: '🏆' },
      { min: 12, name: '勤更', emoji: '📝' },
      { min: 6, name: '常客', emoji: '👋' },
      { min: 1, name: '路人', emoji: '🌱' },
      { min: 0, name: '隐退', emoji: '🛌' },
    ],
    roam: '云游四方',
    roam_emoji: '🧳',
    hole_days: 14,
  };
  const saved = friends.saveWallConfig(custom);
  assert.deepEqual(saved, custom);
  assert.deepEqual(friends.wallConfig(), custom);

  const base = custom.tiers.map((t) => ({ ...t }));
  assert.throws(
    () => friends.saveWallConfig({ ...custom, tiers: base.slice(0, 4) }),
    /正好 5 档/
  );
  assert.throws(
    () =>
      friends.saveWallConfig({
        ...custom,
        tiers: [base[1], base[0], base[2], base[3], base[4]], // 门槛没有从大到小
      }),
    /依次变小/
  );
  assert.throws(
    () =>
      friends.saveWallConfig({
        ...custom,
        tiers: [base[0], base[1], base[2], base[3], { min: 0, name: '大佬' }], // 组名重复
      }),
    /组名重复/
  );
  assert.throws(
    () =>
      friends.saveWallConfig({
        ...custom,
        tiers: [base[0], base[1], base[2], base[3], { min: 1, name: base[4].name }],
      }),
    /依次变小|固定为 0/
  );
  assert.throws(
    () => friends.saveWallConfig({ ...custom, tiers: [base[0], base[1], base[2], { min: 1, name: '' }, base[4]] }),
    /组名不能为空/
  );
  assert.throws(() => friends.saveWallConfig({ ...custom, roam: '大佬' }), /不能和前面的档位重名/);
  assert.throws(() => friends.saveWallConfig({ ...custom, hole_days: 0 }), /小黑屋天数/);
  // emoji 留空回退默认；超过 4 个字符报错
  const noEmoji = JSON.parse(JSON.stringify(custom));
  noEmoji.tiers.forEach((t) => delete t.emoji);
  delete noEmoji.roam_emoji;
  const filled = friends.saveWallConfig(noEmoji);
  assert.equal(filled.tiers[0].emoji, '🐴');
  assert.equal(filled.roam_emoji, '🌍');
  assert.throws(
    () => friends.saveWallConfig({ ...custom, tiers: [{ ...custom.tiers[0], emoji: '🐴🐴🐴🐴🐴' }, ...custom.tiers.slice(1)] }),
    /最多 4 个字符/
  );
  friends.saveWallConfig(custom);

  // 存坏数据（手改 settings 表）时读配置回退默认，不把坏配置下发到博客
  db.prepare("UPDATE settings SET value = ? WHERE key = 'friend_wall_config'").run('{broken');
  const back = friends.wallConfig();
  assert.equal(back.tiers[0].name, '生产队的驴');
  assert.equal(back.hole_days, 7);
});

test('publicLinks: 带出近一年发文数、测速结果、失联天数、RSS 是否可用，且不外泄运维字段', () => {
  friends.importLinks(
    `- class_name: 测试
  link_list:
    - name: 勤更站
      link: https://busy.example.com
    - name: 失联站
      link: https://down.example.com
    - name: 无RSS站
      link: https://nofeed.example.com
    - name: 未检测站
      link: https://untested.example.com
`,
    { approve: true }
  );
  const now = Date.now();
  const idOf = (url) => db.prepare('SELECT id FROM friend_link WHERE url = ?').get(url).id;
  const busy = idOf('https://busy.example.com');
  const down = idOf('https://down.example.com');
  const nofeed = idOf('https://nofeed.example.com');

  const ins = db.prepare(
    'INSERT INTO friend_post (link_id, title, url, summary, published_at, fetched_at) VALUES (?, ?, ?, NULL, ?, ?)'
  );
  ins.run(busy, '新文章一', 'https://busy.example.com/p1', now - 1 * DAY, now);
  ins.run(busy, '新文章二', 'https://busy.example.com/p2', now - 30 * DAY, now);
  ins.run(busy, '新文章三', 'https://busy.example.com/p3', now - 300 * DAY, now);
  ins.run(busy, '一年前', 'https://busy.example.com/p4', now - 400 * DAY, now);
  ins.run(busy, '没日期', 'https://busy.example.com/p5', null, now);

  db.prepare(
    `UPDATE friend_link SET site_state = 'ok', speed_ms = 320, speed_at = ?, feed_state = 'ok', feed_fetched_at = ? WHERE id = ?`
  ).run(now, now, busy);
  db.prepare(
    `UPDATE friend_link SET site_state = 'down', site_error = 'timeout', speed_ms = 999, speed_at = ?, down_since = ?,
       feed_state = 'ok', feed_fetched_at = ? WHERE id = ?`
  ).run(now, now - 3 * DAY - 60000, now - 8 * DAY, down);
  db.prepare("UPDATE friend_link SET feed_state = 'none', feed_fetched_at = NULL WHERE id = ?").run(nofeed);

  const pub = friends.publicLinks();
  const byUrl = (url) => pub.find((l) => l.url === url);

  const b = byUrl('https://busy.example.com');
  assert.equal(b.site_state, 'ok');
  assert.equal(b.posts_365, 3);
  assert.equal(b.last_post_at, now - 1 * DAY);
  assert.equal(b.speed_ms, 320);
  assert.equal(b.down_days, 0);
  assert.equal(b.rss_ok, true);

  // 失联站不暴露测速结果；失联天数按首次失联时间向上取整
  const d = byUrl('https://down.example.com');
  assert.equal(d.site_state, 'down');
  assert.equal(d.speed_ms, null);
  assert.equal(d.down_days, 4);
  assert.equal(d.rss_ok, false); // RSS 8 天没抓成功 → 数据过期

  assert.equal(byUrl('https://nofeed.example.com').rss_ok, false);

  const u = byUrl('https://untested.example.com');
  assert.equal(u.site_state, '');
  assert.equal(u.speed_ms, null);
  assert.equal(u.posts_365, 0);
  assert.equal(u.down_days, 0);

  for (const item of pub) {
    for (const key of ['site_error', 'mutual', 'cert_days', 'checked_at', 'down_since', 'feed_error']) {
      assert.ok(!(key in item), `公开接口不应暴露 ${key}`);
    }
  }

  // Butterfly 用的 link.json 结构不受影响
  const groups = friends.linkGroups();
  const flat = groups.flatMap((g) => g.link_list);
  assert.equal(flat.length, 4);
  assert.ok(!('posts_365' in flat[0]));
  assert.ok(!('speed_ms' in flat[0]));
});
