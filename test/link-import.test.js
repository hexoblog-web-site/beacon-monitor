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

test('公开友链只暴露在线/失联状态，不外泄运维字段', () => {
  const { db } = require('../server/db');
  friends.importLinks(`- class_name: 状态
  link_list:
    - name: 失联站
      link: https://down.example.com
    - name: 正常站
      link: https://ok.example.com
`, { approve: true });
  const approved = friends.listLinks('approved');
  const downId = approved.find((l) => l.url === 'https://down.example.com').id;
  const okId = approved.find((l) => l.url === 'https://ok.example.com').id;
  db.prepare("UPDATE friend_link SET site_state='down', site_error='timeout', mutual=0, cert_days=3 WHERE id=?").run(downId);
  db.prepare("UPDATE friend_link SET site_state='ok', site_error=NULL, mutual=1, cert_days=80 WHERE id=?").run(okId);

  const pub = friends.publicLinks();
  const down = pub.find((l) => l.url === 'https://down.example.com');
  const ok = pub.find((l) => l.url === 'https://ok.example.com');
  assert.equal(down.site_state, 'down');
  assert.equal(ok.site_state, 'ok');
  for (const key of ['site_error', 'mutual', 'cert_days', 'checked_at', 'down_since']) {
    assert.ok(!(key in down), `公开接口不应暴露 ${key}`);
  }

  // 未检测归一为空串，不冒充正常
  db.prepare('UPDATE friend_link SET site_state = NULL WHERE id = ?').run(okId);
  assert.equal(friends.publicLinks().find((l) => l.url === 'https://ok.example.com').site_state, '');
});
