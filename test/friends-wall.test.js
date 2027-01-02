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
    cfg.tiers.map((t) => [t.min, t.name, t.emoji, t.desc]),
    [
      [20, '生产队的驴', '🐴', '劳模级更新，值得常来'],
      [10, '稳定输出中', '⚙️', '稳定产出，内容常新'],
      [5, '间歇性发作', '⚡', '灵感来了就更一篇'],
      [1, '诈尸式更新', '🧟', '常年潜水，偶尔冒泡'],
      [0, '已金盆洗手', '🧼', '已经封笔，江湖再见'],
    ]
  );
  assert.equal(cfg.roam, '周游列国中');
  assert.equal(cfg.roam_emoji, '🌍');
  assert.equal(cfg.roam_desc, '暂时取不到 RSS，去向成谜');
  assert.equal(cfg.hole_emoji, '👻');
  assert.equal(cfg.hole_days, 7);
  assert.equal(cfg.hero_kicker, '友情链接');
  assert.equal(cfg.hero_title, '与数百名博主无限进步');
  assert.equal(cfg.hero_random_text, '随机访问');
  assert.equal(cfg.hero_apply_text, '申请友链');
  assert.equal(cfg.hero_apply_icon, '');
  assert.equal(cfg.hero_apply_url, '#bf-apply');
  assert.equal(cfg.hero_avatars, true);
  assert.equal(cfg.hero_bg, '');
});

test('wallConfig: 可自定义并校验（门槛递减、组名不重复、最后一档为 0）', () => {
  const custom = {
    tiers: [
      { min: 30, name: '大佬', emoji: '🏆', desc: '大佬带带我' },
      { min: 12, name: '勤更', emoji: '📝', desc: '稳定更新' },
      { min: 6, name: '常客', emoji: '👋', desc: '经常路过' },
      { min: 1, name: '路人', emoji: '🌱', desc: '偶尔出现' },
      { min: 0, name: '隐退', emoji: '🛌', desc: '' },
    ],
    roam: '云游四方',
    roam_emoji: '🧳',
    roam_desc: '在外云游中',
    hole_emoji: '🚪',
    hole_days: 14,
    hero_kicker: '朋友',
    hero_title: '和朋友们一起进步',
    hero_random_text: '随便逛逛',
    hero_apply_text: '加个友链',
    hero_apply_icon: '📮',
    hero_apply_url: 'https://www.example.com/apply/',
    hero_avatars: false,
    hero_bg: '/uploads/hero-abcdef1234567890.jpg',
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
  delete noEmoji.hole_emoji;
  const filled = friends.saveWallConfig(noEmoji);
  assert.equal(filled.tiers[0].emoji, '🐴');
  assert.equal(filled.roam_emoji, '🌍');
  assert.equal(filled.hole_emoji, '👻');
  assert.throws(
    () => friends.saveWallConfig({ ...custom, tiers: [{ ...custom.tiers[0], emoji: '🐴🐴🐴🐴🐴' }, ...custom.tiers.slice(1)] }),
    /最多 4 个字符/
  );
  assert.throws(
    () => friends.saveWallConfig({ ...custom, hole_emoji: '🐴🐴🐴🐴🐴' }),
    /小黑屋的图标最多 4 个字符/
  );
  // 旧配置没有 desc 字段时回退默认副文案；显式留空则保留空串（不显示）；超 40 字报错
  const noDesc = JSON.parse(JSON.stringify(custom));
  noDesc.tiers.forEach((t) => delete t.desc);
  delete noDesc.roam_desc;
  const withDesc = friends.saveWallConfig(noDesc);
  assert.equal(withDesc.tiers[0].desc, '劳模级更新，值得常来');
  assert.equal(withDesc.roam_desc, '暂时取不到 RSS，去向成谜');
  assert.equal(withDesc.tiers[4].desc, '已经封笔，江湖再见');
  assert.deepEqual(friends.saveWallConfig(custom).tiers[4].desc, '');
  assert.throws(
    () => friends.saveWallConfig({ ...custom, tiers: [{ ...custom.tiers[0], desc: '字'.repeat(41) }, ...custom.tiers.slice(1)] }),
    /副文案不能超过 40 个字/
  );
  // 头图字段：缺少时回退默认，留空也回退默认；超长报错；走马灯开关缺省开
  const noHero = JSON.parse(JSON.stringify(custom));
  delete noHero.hero_kicker;
  delete noHero.hero_title;
  delete noHero.hero_random_text;
  delete noHero.hero_apply_text;
  delete noHero.hero_apply_icon;
  delete noHero.hero_apply_url;
  delete noHero.hero_avatars;
  delete noHero.hero_bg;
  const hero = friends.saveWallConfig(noHero);
  assert.equal(hero.hero_kicker, '友情链接');
  assert.equal(hero.hero_title, '与数百名博主无限进步');
  assert.equal(hero.hero_random_text, '随机访问');
  assert.equal(hero.hero_apply_text, '申请友链');
  assert.equal(hero.hero_apply_icon, '');
  assert.equal(hero.hero_apply_url, '#bf-apply');
  assert.equal(hero.hero_avatars, true);
  assert.equal(hero.hero_bg, '');
  const blankHero = friends.saveWallConfig({
    ...custom,
    hero_kicker: '  ',
    hero_title: '',
    hero_random_text: ' ',
    hero_apply_text: '',
    hero_apply_icon: '  ',
    hero_apply_url: ' ',
    hero_avatars: '0',
    hero_bg: '  ',
  });
  assert.equal(blankHero.hero_kicker, '友情链接');
  assert.equal(blankHero.hero_title, '与数百名博主无限进步');
  assert.equal(blankHero.hero_random_text, '随机访问');
  assert.equal(blankHero.hero_apply_text, '申请友链');
  assert.equal(blankHero.hero_apply_icon, '');
  assert.equal(blankHero.hero_apply_url, '');
  assert.equal(blankHero.hero_avatars, false);
  assert.equal(blankHero.hero_bg, '');
  // 按钮文字最多 10 个字；申请链接支持 http(s)、站内 / 路径与 # 锚点，其他协议报错
  assert.throws(() => friends.saveWallConfig({ ...custom, hero_random_text: '字'.repeat(11) }), /按钮文字不能超过 10 个字/);
  assert.throws(() => friends.saveWallConfig({ ...custom, hero_apply_text: '字'.repeat(11) }), /按钮文字不能超过 10 个字/);
  assert.equal(friends.saveWallConfig({ ...custom, hero_apply_icon: '🔗' }).hero_apply_icon, '🔗');
  assert.throws(() => friends.saveWallConfig({ ...custom, hero_apply_icon: '📮📮📮📮📮' }), /图标最多 4 个字符/);
  assert.equal(friends.saveWallConfig({ ...custom, hero_apply_url: '/apply' }).hero_apply_url, '/apply');
  assert.equal(friends.saveWallConfig({ ...custom, hero_apply_url: '#bf-apply' }).hero_apply_url, '#bf-apply');
  assert.throws(() => friends.saveWallConfig({ ...custom, hero_apply_url: 'javascript:alert(1)' }), /申请友链链接需为/);
  assert.throws(() => friends.saveWallConfig({ ...custom, hero_apply_url: 'https://a.example.com/a b' }), /申请友链链接需为/);
  assert.throws(() => friends.saveWallConfig({ ...custom, hero_apply_url: '/' + 'a'.repeat(300) }), /申请友链链接不能超过 300 个字符/);
  assert.equal(friends.saveWallConfig({ ...custom, hero_avatars: 0 }).hero_avatars, false);
  assert.throws(() => friends.saveWallConfig({ ...custom, hero_kicker: '字'.repeat(17) }), /头图小字不能超过 16 个字/);
  assert.throws(() => friends.saveWallConfig({ ...custom, hero_title: '字'.repeat(31) }), /头图大标题不能超过 30 个字/);
  // 头图背景图：站内路径 / 外链 / none 可保存；非法协议、空格、超长报错
  assert.equal(friends.saveWallConfig({ ...custom, hero_bg: 'none' }).hero_bg, 'none');
  const httpsBg = friends.saveWallConfig({ ...custom, hero_bg: 'https://img.example.com/hero.jpg?w=1600' });
  assert.equal(httpsBg.hero_bg, 'https://img.example.com/hero.jpg?w=1600');
  assert.throws(() => friends.saveWallConfig({ ...custom, hero_bg: 'javascript:alert(1)' }), /头图背景图需为/);
  assert.throws(() => friends.saveWallConfig({ ...custom, hero_bg: 'https://img.example.com/a b.jpg' }), /头图背景图需为/);
  assert.throws(() => friends.saveWallConfig({ ...custom, hero_bg: '/' + 'a'.repeat(600) }), /头图背景图地址不能超过 600 个字符/);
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

test('fishingPosts: 只取已通过且未失联友链的文章，字段精简', () => {
  const fed = friends.fishingPosts(40);
  assert.ok(fed.length >= 5);
  assert.ok(fed.every((p) => p.url && p.title && p.name));
  assert.ok(fed.every((p) => Object.keys(p).sort().join(',') === 'avatar,name,title,url'));
  assert.ok(fed.some((p) => p.name === '勤更站' && p.title === '新文章一'));

  // 失联站的文章不进「钓鱼」；空标题也过滤
  const downId = db.prepare("SELECT id FROM friend_link WHERE url = 'https://down.example.com'").get().id;
  db.prepare('INSERT INTO friend_post (link_id, title, url, summary, published_at, fetched_at) VALUES (?, ?, ?, NULL, ?, ?)').run(
    downId,
    '失联站的文章',
    'https://down.example.com/p1',
    Date.now(),
    Date.now()
  );
  db.prepare('INSERT INTO friend_post (link_id, title, url, summary, published_at, fetched_at) VALUES (?, ?, ?, NULL, ?, ?)').run(
    db.prepare("SELECT id FROM friend_link WHERE url = 'https://nofeed.example.com'").get().id,
    '   ',
    'https://nofeed.example.com/p-blank',
    Date.now(),
    Date.now()
  );
  const again = friends.fishingPosts(40);
  assert.ok(!again.some((p) => p.title === '失联站的文章'));
  assert.ok(!again.some((p) => !p.title));
  assert.equal(friends.fishingPosts(2).length, 2);
});
