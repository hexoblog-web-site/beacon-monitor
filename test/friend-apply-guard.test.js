'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

process.env.ALLOW_PRIVATE_FETCH = '1';
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-apply-guard-test-'));
process.env.DATA_DIR = TMP_DIR;

const db = require('../server/db');
require('../server/migrations').runMigrations();
const friends = require('../server/friends');
const routes = require('../server/routes/friends');

let api = '';
let site = '';
let siteServer;
let apiServer;
let closedBase = '';

async function httpJson(url, options) {
  const res = await fetch(api + url, options);
  return { status: res.status, body: await res.json() };
}

function postApply(payload) {
  return httpJson('/api/e/friend-apply', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

test.before(async () => {
  siteServer = http.createServer((req, res) => {
    if (req.url === '/atom.xml') {
      res.writeHead(200, { 'content-type': 'application/atom+xml' });
      res.end('<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"></feed>');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      '<html><head><title>本地测试站</title><meta name="description" content="用来测真实域名校验">' +
        '<link rel="alternate" type="application/atom+xml" href="/atom.xml"></head><body></body></html>'
    );
  });
  await new Promise((resolve) => siteServer.listen(0, '127.0.0.1', resolve));
  site = `http://127.0.0.1:${siteServer.address().port}`;

  // 一个确定关着的端口，用来模拟「域名真实存在但站打不开」
  const dead = http.createServer();
  await new Promise((resolve) => dead.listen(0, '127.0.0.1', resolve));
  closedBase = `http://127.0.0.1:${dead.address().port}`;
  await new Promise((resolve) => dead.close(resolve));

  const app = express();
  app.use(express.json());
  app.use(routes);
  apiServer = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => apiServer.once('listening', resolve));
  api = `http://127.0.0.1:${apiServer.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => apiServer.close(resolve));
  await new Promise((resolve) => siteServer.close(resolve));
  delete process.env.ALLOW_PRIVATE_FETCH;
  try {
    db.close();
  } catch {
    /* 已关闭 */
  }
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {
    /* Windows 下 SQLite 文件可能仍被占用 */
  }
});

test('自动检索：免费域名直接拒绝，不发网络请求', async () => {
  const r = await httpJson('/api/e/site-info?url=' + encodeURIComponent('https://demo.github.io'));
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, false);
  assert.equal(r.body.code, 'FREE_DOMAIN');
  assert.match(r.body.error, /不接受免费域名/);
});

test('自动检索：真实可达站点返回标题 / 简介 / RSS', async () => {
  const r = await httpJson('/api/e/site-info?url=' + encodeURIComponent(site));
  assert.equal(r.body.ok, true);
  assert.equal(r.body.name, '本地测试站');
  assert.equal(r.body.desc, '用来测真实域名校验');
  assert.equal(r.body.rss, `${site}/atom.xml`);
});

test('提交申请：免费域名被拒，不落库', async () => {
  const before = friends.listLinks('pending').length;
  const r = await postApply({ name: '免费站', url: 'https://demo.vercel.app/' });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'FREE_DOMAIN');
  assert.equal(r.body.field, 'url');
  assert.match(r.body.error, /不接受免费域名/);
  assert.equal(friends.listLinks('pending').length, before);
});

test('提交申请：域名打不开被拒，不落库', async () => {
  const before = friends.listLinks('pending').length;
  const r = await postApply({ name: '打不开的站', url: closedBase });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'DOMAIN_UNREACHABLE');
  assert.equal(r.body.field, 'url');
  assert.equal(friends.listLinks('pending').length, before);
});

test('提交申请：头像必填，真实站点通过，字段缺失 / 格式不对给出字段级错误', async () => {
  const AVATAR = 'https://cdn.example.com/a.png';
  const r = await postApply({ name: '本地测试站', url: site, avatar: AVATAR });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  const saved = friends.listLinks('pending').find((l) => l.url === site);
  assert.ok(saved);
  assert.equal(saved.avatar, AVATAR);
  assert.equal(saved.rss, null);
  assert.equal(saved.desc, null);
  assert.equal(saved.email, null);

  // 必填：名称为空
  const noName = await postApply({ name: '', url: site });
  assert.equal(noName.status, 400);
  assert.equal(noName.body.field, 'name');

  // 必填：头像为空 → 字段级错误，不落库
  const before = friends.listLinks('pending').length;
  const noAvatar = await postApply({ name: '无头像站', url: site + '/no-avatar' });
  assert.equal(noAvatar.status, 400);
  assert.equal(noAvatar.body.code, 'INVALID_FIELD');
  assert.equal(noAvatar.body.field, 'avatar');
  assert.match(noAvatar.body.error, /头像地址必填/);
  assert.equal(friends.listLinks('pending').length, before);

  // 头像格式不对同样落不到库里
  assert.throws(
    () => friends.apply({ name: '测试站', url: site + '/p', avatar: 'not-a-url' }),
    (err) => err.field === 'avatar' && err.code === 'INVALID_FIELD'
  );
  assert.throws(
    () => friends.apply({ name: '测试站', url: site + '/p1', avatar: '   ' }),
    (err) => err.field === 'avatar' && err.code === 'INVALID_FIELD'
  );

  // 选填：RSS / 简介 / 邮箱留空则忽略，填了非法地址才报错
  const okOptional = friends.apply({
    name: '测试站2',
    url: site + '/p2',
    avatar: AVATAR,
    rss: '',
    desc: '  ',
    email: '',
  });
  assert.equal(okOptional.kind, 'new');
  assert.equal(okOptional.link.avatar, AVATAR);
  assert.equal(okOptional.link.rss, null);
  assert.equal(okOptional.link.desc, null);
  assert.equal(okOptional.link.email, null);
  assert.throws(
    () => friends.apply({ name: '测试站4', url: site + '/p4', avatar: AVATAR, rss: 'not-a-url' }),
    (err) => err.field === 'rss' && err.code === 'INVALID_FIELD'
  );

  // 同一 IP 十分钟限 5 次，邮箱校验直接走 apply 避免撞限流
  assert.throws(
    () => friends.apply({ name: '测试站3', url: site + '/p3', avatar: AVATAR, email: 'not-an-email' }),
    (err) => err.field === 'email' && err.code === 'INVALID_FIELD'
  );
});
