'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-link-import-test-'));
process.env.DATA_DIR = TMP_DIR;

const { parseLinkYml } = require('../server/link-yml');
const friends = require('../server/friends');
require('../server/migrations').runMigrations();

test.after(() => {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch (err) {
    /* Windows 下 SQLite 文件可能仍被占用，忽略 */
  }
});

test('parseLinkYml: Butterfly 分组结构', () => {
  const links = parseLinkYml(`
# 友链
- class_name: 推荐博客
  class_desc: 值得推荐的博客
  link_list:
    - name: 张三
      link: https://example.com
      avatar: https://example.com/avatar.png
      descr: 写代码的，也写诗
    - name: 李四
      link: https://lisi.example.com/
      descr: 折腾各种东西
- class_name: 框架
  link_list:
    - name: Hexo
      link: https://hexo.io
`);
  assert.equal(links.length, 3);
  assert.deepEqual(links[0], {
    name: '张三',
    url: 'https://example.com',
    avatar: 'https://example.com/avatar.png',
    desc: '写代码的，也写诗',
    group: '推荐博客',
    siteshot: '',
    tag: '',
    color: '',
  });
  assert.equal(links[1].group, '推荐博客');
  assert.equal(links[2].group, '框架');
});

test('parseLinkYml: 扁平列表、分组映射与 JSON', () => {
  const flat = parseLinkYml(`
- name: A
  url: https://a.example.com
  desc: 描述A
  group: 分组1
- name: B
  link: https://b.example.com
  descr: 描述B
`);
  assert.equal(flat.length, 2);
  assert.equal(flat[0].group, '分组1');
  assert.equal(flat[0].desc, '描述A');
  assert.equal(flat[1].desc, '描述B');

  const mapped = parseLinkYml(`
推荐组:
  - name: C
    link: https://c.example.com
    avatar: https://c.example.com/c.png
`);
  assert.equal(mapped.length, 1);
  assert.equal(mapped[0].group, '推荐组');

  const fromJson = parseLinkYml(
    JSON.stringify([{ class_name: 'G', link_list: [{ name: 'J', link: 'https://j.example.com' }] }])
  );
  assert.deepEqual(fromJson, [
    {
      name: 'J',
      url: 'https://j.example.com',
      avatar: '',
      desc: '',
      group: 'G',
      siteshot: '',
      tag: '',
      color: '',
    },
  ]);
});

test('parseLinkYml: 引号、注释与错误输入', () => {
  const links = parseLinkYml(`
- name: "带: 冒号 #井号"
  link: https://q.example.com
  descr: '单引号 '' 描述' # 行尾注释
`);
  assert.equal(links.length, 1);
  assert.equal(links[0].name, '带: 冒号 #井号');
  assert.equal(links[0].desc, "单引号 ' 描述");

  assert.throws(() => parseLinkYml('   '), /内容为空/);
  assert.throws(() => parseLinkYml('# 只有注释'), /没有解析到有效内容/);
});

test('importLinks: 自动去重、待审核与直接通过审核', () => {
  const yml = `
- class_name: 推荐博客
  link_list:
    - name: A
      link: https://a.example.com
      descr: 站点A
    - name: A 重复
      link: https://a.example.com/
    - name: B
      link: https://b.example.com
    - name: 坏地址
      link: ftp://bad.example.com
- name: C
  link: https://c.example.com
`;

  // 不勾选直接通过：进入待审核；文件内重复（含末尾斜杠归一化后）与无效地址被处理
  const r1 = friends.importLinks(yml, { approve: false });
  assert.equal(r1.total, 5);
  assert.equal(r1.imported, 3);
  assert.equal(r1.skipped, 1);
  assert.equal(r1.failed, 1);
  assert.equal(r1.errors.length, 1);

  const pending = friends.listLinks('pending');
  assert.equal(pending.length, 3);
  assert.ok(pending.every((l) => l.status === 'pending'));

  // 再导一次同一份：已存在的全部跳过，不产生重复
  const r2 = friends.importLinks(yml, { approve: true });
  assert.equal(r2.imported, 0);
  assert.equal(r2.skipped, 4);
  assert.equal(r2.failed, 1);

  // 新站点勾选直接通过：status=approved 且记录 reviewed_at
  const r3 = friends.importLinks(`- name: D\n  link: https://d.example.com\n`, { approve: true });
  assert.equal(r3.imported, 1);
  const approved = friends.listLinks('approved');
  assert.equal(approved.length, 1);
  assert.equal(approved[0].name, 'D');
  assert.equal(approved[0].status, 'approved');
  assert.ok(approved[0].reviewed_at);
});

test('parseLinkYml: 主流主题扩展字段（siteshot / type / color）', () => {
  const links = parseLinkYml(`
- class_name: 朋友们
  class_desc: 常来常往
  link_list:
    - name: E
      link: https://e.example.com
      avatar: https://e.example.com/a.png
      descr: 扩展字段
      siteshot: https://e.example.com/shot.png
      type: 技术
      color: '#425AEF'
`);
  assert.equal(links.length, 1);
  assert.equal(links[0].group, '朋友们');
  assert.equal(links[0].siteshot, 'https://e.example.com/shot.png');
  assert.equal(links[0].tag, '技术');
  assert.equal(links[0].color, '#425AEF');
});

test('导入扩展字段、分组输出与导出一致', () => {
  const yml = `
- class_name: 技术圈
  link_list:
    - name: F
      link: https://f.example.com
      avatar: https://f.example.com/a.png
      descr: 写前端
      siteshot: https://f.example.com/shot.png
      type: 前端
      color: '#425AEF'
`;
  const res = friends.importLinks(yml, { approve: true });
  assert.equal(res.imported, 1);
  const f = friends.listLinks('approved').find((l) => l.url === 'https://f.example.com');
  assert.ok(f);
  assert.equal(f.group_name, '技术圈');
  assert.equal(f.siteshot, 'https://f.example.com/shot.png');
  assert.equal(f.tag, '前端');
  assert.equal(f.color, '#425AEF');

  const groups = friends.linkGroups();
  const tech = groups.find((g) => g.class_name === '技术圈');
  assert.ok(tech);
  assert.equal(tech.class_desc, '');
  const item = tech.link_list.find((l) => l.name === 'F');
  assert.deepEqual(item, {
    link: 'https://f.example.com',
    name: 'F',
    avatar: 'https://f.example.com/a.png',
    descr: '写前端',
    siteshot: 'https://f.example.com/shot.png',
    type: '前端',
    tag: '前端',
    color: '#425AEF',
  });

  // YAML 导出可被自身解析器读回，字段不丢
  const exported = friends.exportLinks('yml');
  assert.match(exported, /class_name: '技术圈'/);
  const back = parseLinkYml(exported).find((l) => l.url === 'https://f.example.com');
  assert.equal(back.name, 'F');
  assert.equal(back.group, '技术圈');
  assert.equal(back.siteshot, 'https://f.example.com/shot.png');
  assert.equal(back.tag, '前端');
  assert.equal(back.color, '#425AEF');

  // JSON 导出与 link.json 同构
  const json = JSON.parse(friends.exportLinks('json'));
  assert.ok(Array.isArray(json) && json.some((g) => g.class_name === '技术圈'));

  // 随机顺序不丢数据
  const shuffled = friends.linkGroups({ random: true });
  const names = shuffled.flatMap((g) => g.link_list.map((l) => l.name));
  assert.equal(names.length, friends.publicLinks().length);
  assert.ok(names.includes('F'));

  // 失联天数：当天算 1 天，向上取整
  const now = Date.now();
  assert.equal(friends.downDays(null, now), 0);
  assert.equal(friends.downDays(now, now), 1);
  assert.equal(friends.downDays(now - 86400000 - 60000, now), 2);
});

test('latestBySite: 每站最新内容，区分正常有内容 / 正常暂无 / 异常站点', () => {
  const { db } = require('../server/db');
  const mk = (o) => friends.createLink({ group_name: '未分组', status: 'approved', ...o });
  const ok = mk({ name: 'L-有文章', url: 'https://latest-a.example.com' });
  const emptyNone = mk({ name: 'L-无RSS', url: 'https://latest-b.example.com' });
  mk({ name: 'L-未抓取', url: 'https://latest-c.example.com' });
  const down = mk({ name: 'L-失联', url: 'https://latest-d.example.com' });
  const feedErr = mk({ name: 'L-RSS失败', url: 'https://latest-e.example.com' });
  mk({ name: 'L-待审核', url: 'https://latest-pending.example.com', status: 'pending' });

  const now = Date.now();
  const ins = db.prepare(
    'INSERT INTO friend_post (link_id, title, url, summary, published_at, fetched_at) VALUES (?,?,?,?,?,?)'
  );
  ins.run(ok.id, '旧文章', 'https://latest-a.example.com/p/old', null, now - 86400000, now);
  ins.run(ok.id, '最新文章', 'https://latest-a.example.com/p/new', null, now - 1000, now);
  // 异常站点即使留有旧文章，也不作为有效内容返回
  ins.run(down.id, '失联站旧文章', 'https://latest-d.example.com/p/old', null, now - 5000, now);

  db.prepare("UPDATE friend_link SET feed_state='ok', feed_fetched_at=? WHERE id=?").run(now, ok.id);
  db.prepare("UPDATE friend_link SET site_state='ok', feed_state='none', feed_fetched_at=? WHERE id=?").run(
    now,
    emptyNone.id
  );
  db.prepare(
    "UPDATE friend_link SET site_state='down', site_error='connect ETIMEDOUT', down_since=?, feed_state='ok' WHERE id=?"
  ).run(now - 86400000 - 3600000, down.id);
  db.prepare(
    "UPDATE friend_link SET site_state='ok', feed_state='error', feed_error='HTTP 403 Forbidden' WHERE id=?"
  ).run(feedErr.id);

  const sites = friends.latestBySite();
  const byUrl = (u) => sites.find((s) => s.url === u);
  assert.equal(sites.some((s) => s.url === 'https://latest-pending.example.com'), false);

  const a = byUrl('https://latest-a.example.com');
  assert.equal(a.state, 'ok');
  assert.equal(a.post.title, '最新文章');
  assert.equal(a.post.url, 'https://latest-a.example.com/p/new');

  const b = byUrl('https://latest-b.example.com');
  assert.equal(b.state, 'empty');
  assert.equal(b.post, null);
  assert.equal(b.miss_reason, '未发现 RSS');

  const c = byUrl('https://latest-c.example.com');
  assert.equal(c.state, 'empty');
  assert.equal(c.miss_reason, '尚未抓取');

  const d = byUrl('https://latest-d.example.com');
  assert.equal(d.state, 'error');
  assert.equal(d.error_kind, 'site');
  assert.equal(d.post, null);
  assert.match(d.error, /站点无法访问/);
  assert.match(d.error, /ETIMEDOUT/);
  assert.equal(d.down_days, 2);

  const e = byUrl('https://latest-e.example.com');
  assert.equal(e.state, 'error');
  assert.equal(e.error_kind, 'feed');
  assert.match(e.error, /RSS 抓取失败/);
  assert.match(e.error, /403/);

  // 排序：有内容（按时间倒序）→ 正常暂无 → 异常
  const idx = (u) => sites.findIndex((s) => s.url === u);
  assert.ok(idx('https://latest-a.example.com') < idx('https://latest-b.example.com'));
  assert.ok(idx('https://latest-b.example.com') < idx('https://latest-d.example.com'));
});

test('朋友圈与公开文章只输出正常站点的内容', () => {
  // 接上一个用例的数据：L-失联 留有旧文章、L-RSS失败 为异常
  const cards = friends.momentCards({ perFriend: 10, limit: 60 });
  const names = cards.map((c) => c.name);
  assert.ok(names.includes('L-有文章'));
  assert.equal(names.includes('L-失联'), false);
  assert.equal(names.includes('L-RSS失败'), false);

  const posts = friends.latestPosts(200);
  const friendsWithPosts = new Set(posts.map((p) => p.friend.name));
  assert.ok(friendsWithPosts.has('L-有文章'));
  assert.equal(friendsWithPosts.has('L-失联'), false);
  assert.equal(friendsWithPosts.has('L-RSS失败'), false);

  // 指定站点读取同样过滤异常站点
  const downId = friends.latestBySite().find((s) => s.name === 'L-失联').id;
  assert.equal(friends.latestPosts(200, downId).length, 0);
});
