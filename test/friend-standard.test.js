'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-friend-standard-test-'));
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

test('迁移：friend_link 补齐 weight / source / updated_at 三列并建排序索引', () => {
  const cols = db.prepare('PRAGMA table_info(friend_link)').all();
  const names = cols.map((c) => c.name);
  for (const col of ['weight', 'source', 'updated_at']) assert.ok(names.includes(col), `缺少列 ${col}`);

  const weightCol = cols.find((c) => c.name === 'weight');
  assert.equal(weightCol.notnull, 1);
  assert.equal(String(weightCol.dflt_value), '0');
  const sourceCol = cols.find((c) => c.name === 'source');
  assert.equal(sourceCol.notnull, 1);
  assert.match(String(sourceCol.dflt_value), /manual/);

  const idx = db.prepare("PRAGMA index_list('friend_link')").all().map((i) => i.name);
  assert.ok(idx.includes('idx_friend_link_weight'));
});

test('迁移：旧库无三列时自动 ALTER，老数据回填 weight=0 / source=manual / updated_at', () => {
  const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-friend-legacy-'));
  try {
    const script = `
      const Database = require('better-sqlite3');
      const path = require('path');
      const raw = new Database(path.join(process.env.DATA_DIR, 'beacon-monitor.db'));
      raw.exec(\`
        CREATE TABLE friend_link (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          url TEXT NOT NULL UNIQUE,
          avatar TEXT,
          desc TEXT,
          email TEXT,
          rss TEXT,
          status TEXT NOT NULL DEFAULT 'pending',
          mutual INTEGER,
          note TEXT,
          ip_hash TEXT,
          created_at INTEGER NOT NULL,
          reviewed_at INTEGER,
          checked_at INTEGER,
          feed_state TEXT,
          feed_error TEXT,
          feed_fetched_at INTEGER
        );
        INSERT INTO friend_link (name, url, status, created_at, reviewed_at)
          VALUES ('老站A', 'https://legacy-a.example.com', 'approved', 1700000000000, 1700000050000),
                 ('老站B', 'https://legacy-b.example.com', 'pending', 1700000900000, NULL);
      \`);
      raw.close();
      const friends = require(${JSON.stringify(path.resolve(__dirname, '../server/friends.js'))});
      friends.migrate();
      const { db } = require(${JSON.stringify(path.resolve(__dirname, '../server/db.js'))});
      const rows = db.prepare('SELECT name, weight, source, updated_at FROM friend_link ORDER BY name').all();
      console.log(JSON.stringify({ rows }));
    `;
    const out = execFileSync(process.execPath, ['-e', script], {
      env: { ...process.env, DATA_DIR: legacyDir },
      encoding: 'utf8',
    });
    const parsed = JSON.parse(out.trim().split('\n').pop());
    assert.equal(parsed.rows.length, 2);
    assert.deepEqual(parsed.rows[0], { name: '老站A', weight: 0, source: 'manual', updated_at: 1700000050000 });
    assert.deepEqual(parsed.rows[1], { name: '老站B', weight: 0, source: 'manual', updated_at: 1700000900000 });
  } finally {
    try {
      fs.rmSync(legacyDir, { recursive: true, force: true });
    } catch (err) {
      /* 忽略 Windows 文件占用 */
    }
  }
});

test('source：手动新增 / 公开申请 / 批量导入分别落库，后续编辑不改来源', () => {
  // 手动新增（默认来源）
  const manual = friends.createLink(
    { name: '手动站', url: 'https://src-manual.example.com', status: 'approved' },
    { source: 'manual' }
  );
  assert.equal(manual.source, 'manual');

  // 后台接口即便传入伪造 source 也固定为 manual
  const forced = friends.createLink(
    { name: '后台站', url: 'https://src-admin.example.com', status: 'approved', source: 'import' },
    { source: 'manual' }
  );
  assert.equal(forced.source, 'manual');

  // 公开申请
  const applied = friends.apply({
    name: '申请站',
    url: 'https://src-apply.example.com',
    avatar: 'https://src-apply.example.com/a.png',
  });
  assert.equal(applied.kind, 'new');
  assert.equal(applied.link.source, 'apply');
  assert.equal(applied.link.weight, 0);
  assert.equal(applied.link.status, 'pending');

  // 批量导入（待审核 / 直接通过都标 import）
  const imp = friends.importLinks(
    '- name: 导入站A\n  link: https://src-import-a.example.com\n- name: 导入站B\n  link: https://src-import-b.example.com\n',
    { approve: true }
  );
  assert.equal(imp.imported, 2);
  const imported = friends.listLinks('approved').filter((l) => l.url.includes('src-import-'));
  assert.equal(imported.length, 2);
  assert.ok(imported.every((l) => l.source === 'import'));

  // 编辑资料、审核都不改 source
  const edited = friends.updateLink(manual.id, { desc: '改个简介' });
  assert.equal(edited.source, 'manual');
  const reviewed = friends.review(applied.link.id, 'approved');
  assert.equal(reviewed.source, 'apply');
});

test('weight：后台列表与公开友链墙按权重降序，同权重保持原有时间顺序', () => {
  const mk = (name, url, weight) => {
    const l = friends.createLink({ name, url, weight, status: 'approved' });
    return l;
  };
  const a = mk('权重A', 'https://w-a.example.com', 0);
  const b = mk('权重B', 'https://w-b.example.com', 10);
  const c = mk('权重C', 'https://w-c.example.com', 10);
  const d = mk('权重D', 'https://w-d.example.com', 0);
  // 固定创建时间，让排序断言可复现
  const setCreated = db.prepare('UPDATE friend_link SET created_at = ? WHERE id = ?');
  setCreated.run(1000, a.id);
  setCreated.run(3000, b.id);
  setCreated.run(2000, c.id);
  setCreated.run(500, d.id);

  assert.equal(a.weight, 0);
  assert.equal(b.weight, 10);

  // 公开接口：weight DESC, created_at ASC（先加的靠前）
  const pub = friends.publicLinks().filter((l) => l.url.startsWith('https://w-'));
  assert.deepEqual(pub.map((l) => l.name), ['权重C', '权重B', '权重D', '权重A']);

  // 后台列表：weight DESC, created_at DESC（新加的靠前）
  const admin = friends.listLinks('approved').filter((l) => l.url.startsWith('https://w-'));
  assert.deepEqual(admin.map((l) => l.name), ['权重B', '权重C', '权重A', '权重D']);

  // 修改权重立刻影响排序；显式传 0 可以取消置顶
  friends.updateLink(d.id, { weight: 99 });
  assert.equal(friends.getLink(d.id).weight, 99);
  const pub2 = friends.publicLinks().filter((l) => l.url.startsWith('https://w-'));
  assert.equal(pub2[0].name, '权重D');
  const reset = friends.updateLink(d.id, { weight: 0 });
  assert.equal(reset.weight, 0);
  // 不传 weight 时保留原值
  const keep = friends.updateLink(b.id, { desc: '只改简介' });
  assert.equal(keep.weight, 10);

  // 非法权重给出明确错误而非写入 NaN
  assert.throws(() => friends.updateLink(b.id, { weight: 'abc' }), /排序权重需为数字/);
  assert.throws(() => friends.createLink({ name: '坏权重', url: 'https://w-bad.example.com', weight: 'x' }), /排序权重需为数字/);
});

test('updated_at：创建、编辑、审核、覆盖更新时自动刷新，未改动时保持不变', () => {
  const link = friends.createLink(
    { name: '时间站', url: 'https://ts.example.com', status: 'pending' },
    { source: 'manual' }
  );
  assert.equal(link.updated_at, link.created_at);

  // 造一个明显更早的时间，验证编辑会推进
  db.prepare('UPDATE friend_link SET updated_at = 1000 WHERE id = ?').run(link.id);
  const edited = friends.updateLink(link.id, { desc: '第一次编辑' });
  assert.ok(edited.updated_at > 1000 && edited.updated_at <= Date.now());

  db.prepare('UPDATE friend_link SET updated_at = 2000 WHERE id = ?').run(link.id);
  const reviewed = friends.review(link.id, 'approved');
  assert.ok(reviewed.updated_at > 2000);

  // 待确认更新覆盖后同样刷新
  db.prepare('UPDATE friend_link SET updated_at = 3000 WHERE id = ?').run(link.id);
  const upd = friends.apply(
    { name: '时间站改名', url: 'https://ts.example.com', avatar: 'https://ts.example.com/a.png' },
    { overwrite: true }
  );
  assert.equal(upd.kind, 'update');
  const applied = friends.applyUpdate(upd.id);
  assert.ok(applied.updated_at > 3000);
  assert.equal(applied.name, '时间站改名');

  // 巡检/抓取等自动观测写入不触碰 updated_at（资料修改时间不被打扰）
  db.prepare('UPDATE friend_link SET updated_at = 4000 WHERE id = ?').run(link.id);
  db.prepare("UPDATE friend_link SET feed_state = 'ok', feed_error = NULL WHERE id = ?").run(link.id);
  assert.equal(friends.getLink(link.id).updated_at, 4000);
});

test('后台接线：友链编辑弹窗提供 weight 输入，提交与列表排序/来源标识均已接上', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const html = fs.readFileSync(path.join(__dirname, '../public/admin.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '../public/assets/js/admin.js'), 'utf8');
  assert.match(html, /id="friendWeight"/);
  assert.match(html, /排序权重（越大越靠前，默认 0）/);
  assert.match(js, /friendWeight/);
  assert.match(js, /FRIEND_SOURCE_LABELS/);
  assert.match(js, /Number\(b\.weight\) \|\| 0/);
  assert.match(html, /admin\.js\?v=20270102l/);
});

test('加固：迁移自愈（updated_at 列已存在但有 NULL 值）+ 权重脏输入不落库', () => {
  // 模拟上次迁移 ADD COLUMN 后中断：列在、值为 NULL
  const l = friends.createLink({ name: '自愈站', url: 'https://selfheal.example.com', status: 'approved' });
  db.prepare('UPDATE friend_link SET updated_at = NULL WHERE id = ?').run(l.id);
  friends.migrate();
  assert.equal(friends.getLink(l.id).updated_at, l.created_at);

  // 空串 / 空白串 = 未填写：新建取 0，编辑沿用原值，不报错
  const blank = friends.createLink({ name: '空白权重', url: 'https://blank-w.example.com', weight: '   ' });
  assert.equal(blank.weight, 0);
  const kept = friends.updateLink(l.id, { weight: '   ' });
  assert.equal(kept.weight, 0);

  // 非法类型必须拒绝，且不修改原记录
  for (const bad of [true, false, {}, [1], 'abc', 'NaN', Infinity, -Infinity]) {
    assert.throws(
      () => friends.updateLink(l.id, { weight: bad }),
      /排序权重需为数字/,
      `weight=${JSON.stringify(bad)} 应被拒绝`
    );
    assert.throws(
      () => friends.createLink({ name: '坏权重站', url: 'https://bad-w.example.com', weight: bad }),
      /排序权重需为数字/,
      `weight=${JSON.stringify(bad)} 应被拒绝`
    );
  }
  assert.equal(friends.getLink(l.id).weight, 0);
  // 超界值收敛到安全范围，不会写入 Infinity
  const clamped = friends.createLink({ name: '超界权重', url: 'https://clamp-w.example.com', weight: 1e12 });
  assert.equal(clamped.weight, 1000000);
  assert.equal(friends.updateLink(clamped.id, { weight: -1e12 }).weight, -1000000);
});

test('加固：编辑友链把地址改成别的友链已占用时返回可读错误，不抛 SQLite 原文', () => {
  const one = friends.createLink({ name: '改址A', url: 'https://reurl-a.example.com', status: 'approved' });
  const two = friends.createLink({ name: '改址B', url: 'https://reurl-b.example.com', status: 'approved' });
  assert.throws(
    () => friends.updateLink(one.id, { url: two.url }),
    (err) => err.code === 'DUPLICATE' && /已经被其他友链占用/.test(err.message)
  );
  // 原记录未被破坏
  assert.equal(friends.getLink(one.id).url, 'https://reurl-a.example.com');
  assert.equal(friends.getLink(one.id).name, '改址A');
  assert.equal(friends.getLink(two.id).url, 'https://reurl-b.example.com');
});
