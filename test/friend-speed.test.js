'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const test = require('node:test');
const assert = require('node:assert/strict');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-friend-speed-'));
process.env.DATA_DIR = TMP_DIR;
process.env.ALLOW_PRIVATE_FETCH = '1';

require('../server/migrations').runMigrations();
const { db, setSetting } = require('../server/db');
const friends = require('../server/friends');

let srv;
let base;

test.before(async () => {
  srv = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (p === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<html><head><title>Test</title></head><body>hello myblog.example</body></html>');
      return;
    }
    res.writeHead(404);
    res.end('nope');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

test.after(() => {
  srv.close();
  delete process.env.ALLOW_PRIVATE_FETCH;
});

let seq = 0;
function insertLink(over = {}) {
  seq += 1;
  const row = {
    name: `测试站${seq}`,
    url: `${base}/?n=${seq}`,
    status: 'approved',
    created_at: Date.now() + seq,
    site_state: 'down',
    site_error: '旧的错误',
    mutual: 0,
    cert_days: 5,
    ...over,
  };
  const info = db
    .prepare(
      `INSERT INTO friend_link (name, url, status, created_at, site_state, site_error, mutual, cert_days)
       VALUES (@name, @url, @status, @created_at, @site_state, @site_error, @mutual, @cert_days)`
    )
    .run(row);
  return Number(info.lastInsertRowid);
}

test('测速：只更新 speed_ms / speed_at / http_status，不改可达、互链、证书', async () => {
  const id = insertLink();
  const r = await friends.speedTest(id);
  assert.equal(r.total, 1);
  assert.equal(r.ok, 1);
  assert.ok(Number.isFinite(r.results[0].speedMs) && r.results[0].speedMs >= 0);

  const row = db.prepare('SELECT * FROM friend_link WHERE id = ?').get(id);
  assert.ok(Number.isFinite(row.speed_ms) && row.speed_ms >= 0);
  assert.ok(row.speed_at > 0);
  assert.equal(row.http_status, 200);
  // 不改巡检结论
  assert.equal(row.site_state, 'down');
  assert.equal(row.site_error, '旧的错误');
  assert.equal(row.mutual, 0);
  assert.equal(row.cert_days, 5);
});

test('测速：不传 id 测全部已通过友链，不含待审核；不存在的 id 报错', async () => {
  const a = insertLink();
  const b = insertLink();
  const pending = insertLink({ status: 'pending' });
  const r = await friends.speedTest();
  const ids = r.results.map((x) => x.id);
  assert.ok(ids.includes(a) && ids.includes(b));
  assert.ok(!ids.includes(pending));
  await assert.rejects(() => friends.speedTest(99999999), /友链不存在/);
});

test('单条检测：统一探测写入速度、最终地址、HTTP 状态并识别互链', async () => {
  setSetting('owner_url', 'https://www.myblog.example');
  const id = insertLink({ site_state: null, site_error: null, mutual: null, cert_days: null });
  try {
    const r = await friends.check(id);
    assert.equal(r.site, 'ok');
    assert.equal(r.mutual, true);
    assert.equal(r.httpStatus, 200);
    assert.equal(r.finalUrl, `${base}/`);
    assert.ok(Number.isFinite(r.speedMs) && r.speedMs >= 0);
  } finally {
    setSetting('owner_url', '');
  }

  const row = db.prepare('SELECT * FROM friend_link WHERE id = ?').get(id);
  assert.equal(row.site_state, 'ok');
  assert.equal(row.site_error, null);
  assert.equal(row.mutual, 1);
  assert.equal(row.http_status, 200);
  assert.equal(row.final_url, `${base}/`);
  assert.ok(Number.isFinite(row.speed_ms) && row.speed_ms >= 0);
  assert.ok(row.speed_at > 0);
});
