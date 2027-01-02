'use strict';

const http = require('node:http');
const test = require('node:test');
const assert = require('node:assert/strict');

const probe = require('../server/link-probe');

const MYHOST = 'https://www.myblog.example';

function startServer(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => {
      resolve({ srv, base: `http://127.0.0.1:${srv.address().port}` });
    });
  });
}

const servers = [];
async function serve(handler) {
  const s = await startServer(handler);
  servers.push(s.srv);
  return s.base;
}

test.before(() => {
  process.env.ALLOW_PRIVATE_FETCH = '1';
});

test.after(() => {
  for (const s of servers) s.close();
  delete process.env.ALLOW_PRIVATE_FETCH;
});

const FAST = { retryDelays: [10, 20], timeoutMs: 2000 };

test('首页可达且含本站链接：ok + 速度 + finalUrl + httpStatus', async () => {
  const base = await serve((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<html><body>home of myblog.example</body></html>`);
  });
  const r = await probe.probeSite(base, { myHost: MYHOST, ...FAST });
  assert.equal(r.site, 'ok');
  assert.equal(r.httpStatus, 200);
  assert.equal(r.finalUrl, `${base}/`);
  assert.equal(r.mutual, true);
  assert.equal(r.siteError, null);
  assert.ok(Number.isFinite(r.speedMs) && r.speedMs >= 0);
  assert.equal(r.attempts, 1);
});

test('首页没有，但首页的友链入口页里有本站：互链检出', async () => {
  const base = await serve((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html><body>home <a href="/friends/">友情链接</a></body></html>');
      return;
    }
    if (req.url === '/friends/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html><body>partner: myblog.example</body></html>');
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  const r = await probe.probeSite(base, { myHost: MYHOST, ...FAST });
  assert.equal(r.site, 'ok');
  assert.equal(r.mutual, true);
});

test('首页与友链页都没有本站：互链为 false', async () => {
  const base = await serve((req, res) => {
    res.writeHead(req.url === '/' ? 200 : 404, { 'content-type': 'text/html' });
    res.end('<html><body>nothing here</body></html>');
  });
  const r = await probe.probeSite(base, { myHost: MYHOST, ...FAST });
  assert.equal(r.site, 'ok');
  assert.equal(r.mutual, false);
});

test('301 跳转：finalUrl 指向跳转后的地址，证书与互链按最终地址', async () => {
  const base = await serve((req, res) => {
    if (req.url === '/') {
      res.writeHead(302, { location: '/home' });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html><body>redirect target myblog.example</body></html>');
  });
  const r = await probe.probeSite(base, { myHost: MYHOST, ...FAST });
  assert.equal(r.site, 'ok');
  assert.equal(r.finalUrl, `${base}/home`);
  assert.equal(r.mutual, true);
  assert.equal(r.httpStatus, 200);
});

test('403 / 402 算可访问，原因如实写在 siteError，不判无法访问', async () => {
  const base403 = await serve((req, res) => {
    res.writeHead(403, { 'content-type': 'text/plain' });
    res.end('forbidden');
  });
  const r403 = await probe.probeSite(base403, { myHost: MYHOST, ...FAST });
  assert.equal(r403.site, 'ok');
  assert.equal(r403.httpStatus, 403);
  assert.match(r403.siteError, /HTTP 403/);

  const base402 = await serve((req, res) => {
    res.writeHead(402, { 'content-type': 'text/plain' });
    res.end('Payment required');
  });
  const r402 = await probe.probeSite(base402, { myHost: MYHOST, ...FAST });
  assert.equal(r402.site, 'ok');
  assert.equal(r402.httpStatus, 402);
  assert.match(r402.siteError, /HTTP 402/);
});

test('偶发连接重置：重试后成功，attempts=2', async () => {
  let hits = 0;
  const base = await serve((req, res) => {
    hits += 1;
    if (hits === 1) {
      req.socket.destroy();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html><body>recovered myblog.example</body></html>');
  });
  const r = await probe.probeSite(base, { myHost: MYHOST, ...FAST });
  assert.equal(r.site, 'ok');
  assert.equal(r.attempts, 2);
});

test('持续连不上：重试后判 down，原因写明', async () => {
  let hits = 0;
  const base = await serve((req) => {
    hits += 1;
    req.socket.destroy();
  });
  const r = await probe.probeSite(base, { myHost: MYHOST, ...FAST, retries: 2 });
  assert.equal(r.site, 'down');
  assert.equal(r.attempts, 3);
  assert.equal(hits, 3);
  assert.ok(r.siteError && r.siteError !== '地址不合法');
});

test('超时：重试后判 down，原因含超时秒数', async () => {
  let hits = 0;
  const base = await serve((req, res) => {
    hits += 1;
    const t = setTimeout(() => {
      res.writeHead(200);
      res.end('late');
    }, 500);
    req.on('close', () => clearTimeout(t));
  });
  const r = await probe.probeSite(base, { myHost: MYHOST, timeoutMs: 100, retries: 1, retryDelays: [10] });
  assert.equal(r.site, 'down');
  assert.equal(r.attempts, 2);
  assert.equal(hits, 2);
  assert.match(r.siteError, /请求超时/);
});

test('speedOnly 只测首页耗时，不查互链', async () => {
  const base = await serve((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html><body>home myblog.example</body></html>');
  });
  const r = await probe.probeSite(base, { myHost: MYHOST, speedOnly: true, ...FAST });
  assert.equal(r.site, 'ok');
  assert.equal(r.mutual, null);
  assert.equal(r.certDays, null);
  assert.ok(Number.isFinite(r.speedMs) && r.speedMs >= 0);
});

test('地址不合法与 SSRF 内网拦截', async () => {
  const bad = await probe.probeSite('not a url', { ...FAST });
  assert.equal(bad.site, 'down');
  assert.equal(bad.siteError, '地址不合法');

  const base = await serve((req, res) => {
    res.writeHead(200);
    res.end('ok');
  });
  delete process.env.ALLOW_PRIVATE_FETCH;
  try {
    const blocked = await probe.probeSite(base, { ...FAST });
    assert.equal(blocked.site, 'down');
    assert.match(blocked.siteError, /内网或保留地址/);
  } finally {
    process.env.ALLOW_PRIVATE_FETCH = '1';
  }
});

test('httpHint / discoverFriendPages 纯函数', () => {
  assert.equal(probe.httpHint(200), '');
  assert.match(probe.httpHint(403), /反爬/);
  assert.match(probe.httpHint(429), /限流/);
  assert.equal(probe.stripHost('https://www.ManinBlog.cn/path'), 'maninblog.cn');
  const pages = probe.discoverFriendPages(
    '<a href="/links/">Links</a><a href="/about">About</a><a href="/my-friends">我的朋友</a><a href="https://other.example/links">外站</a>',
    'https://blog.example'
  );
  assert.ok(pages.includes('https://blog.example/links/'));
  assert.ok(pages.includes('https://blog.example/my-friends'));
  assert.ok(pages.includes('https://blog.example/link/'));
  assert.ok(!pages.some((p) => p.includes('other.example')));
});
