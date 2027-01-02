'use strict';

const http = require('node:http');
const test = require('node:test');
const assert = require('node:assert/strict');

const policy = require('../server/domain-policy');

test('freeDomainMatch: 识别免费二级域名与免费顶级域', () => {
  assert.equal(policy.freeDomainMatch('demo.github.io'), 'github.io');
  assert.equal(policy.freeDomainMatch('GitHub.IO'), 'github.io');
  assert.equal(policy.freeDomainMatch('myblog.vercel.app'), 'vercel.app');
  assert.equal(policy.freeDomainMatch('site.pages.dev'), 'pages.dev');
  assert.equal(policy.freeDomainMatch('foo.eu.org'), 'eu.org');
  assert.equal(policy.freeDomainMatch('x.tk'), '.tk');
  assert.equal(policy.freeDomainMatch('a.b.ml'), '.ml');
  // 只是包含关键词的独立域名不能误伤
  assert.equal(policy.freeDomainMatch('mygithub.io'), '');
  assert.equal(policy.freeDomainMatch('github.io.example.com'), '');
  assert.equal(policy.freeDomainMatch('example.com'), '');
  assert.equal(policy.freeDomainMatch('blog.example.co.uk'), '');
});

test('assertAllowedDomain: 免费域名一律拒绝（检索与提交共用）', () => {
  for (const url of [
    'https://demo.github.io',
    'https://demo.github.io/posts/1',
    'https://myblog.vercel.app/',
    'https://site.pages.dev',
    'https://foo.wordpress.com',
    'https://someone.blogspot.com',
    'https://foo.tk',
    'https://bar.gq/x',
  ]) {
    assert.throws(
      () => policy.assertAllowedDomain(url),
      (err) => err.code === 'FREE_DOMAIN' && err.field === 'url' && /不接受免费域名/.test(err.message),
      url
    );
  }
});

test('assertAllowedDomain: 独立域名放行并归一化', () => {
  assert.deepEqual(policy.assertAllowedDomain('https://www.example.com/blog/'), {
    url: 'https://www.example.com/blog',
    origin: 'https://www.example.com',
    host: 'www.example.com',
  });
  assert.equal(policy.assertAllowedDomain('http://example.com').url, 'http://example.com');
});

test('assertAllowedDomain: 拒绝非法输入与 IP', () => {
  const bad = (url, re) =>
    assert.throws(() => policy.assertAllowedDomain(url), (err) => err.code === 'DOMAIN_INVALID' && re.test(err.message));
  bad('', /请填写站点网址/);
  bad('not a url', /格式不正确/);
  bad('ftp://example.com', /http/);
  bad('https://localhost', /域名/);
  bad('https://example', /域名/);
  bad('http://127.0.0.1/', /IP 地址/);
  bad('http://[::1]/', /IP 地址/);
});

test('verifyLiveDomain: 真实可达的站点通过，连不上的站点拒绝', async () => {
  process.env.ALLOW_PRIVATE_FETCH = '1';
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<html><head><title>可达站点</title></head><body>ok</body></html>');
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const ok = await policy.verifyLiveDomain(`${base}/`, { timeoutMs: 2000, noCache: true });
    assert.equal(ok.status, 200);
    assert.equal(ok.host, '127.0.0.1');

    // 免费域名在发请求之前就被拒绝
    await assert.rejects(
      () => policy.verifyLiveDomain('https://demo.github.io', { timeoutMs: 2000 }),
      (err) => err.code === 'FREE_DOMAIN'
    );

    await new Promise((resolve) => srv.close(resolve));
    await assert.rejects(
      () => policy.verifyLiveDomain(`${base}/`, { timeoutMs: 1500, noCache: true }),
      (err) => err.code === 'DOMAIN_UNREACHABLE' && /站点无法访问/.test(err.message)
    );
  } finally {
    delete process.env.ALLOW_PRIVATE_FETCH;
    try {
      srv.close();
    } catch {
      /* 已关闭 */
    }
  }
});

test('assertAllowedDomain: 拒绝带用户名密码的地址，并归一化尾部点与端口', () => {
  assert.throws(
    () => policy.assertAllowedDomain('https://user:pass@example.com/'),
    (err) => err.code === 'DOMAIN_INVALID' && /用户名或密码/.test(err.message)
  );
  assert.throws(
    () => policy.assertAllowedDomain('https://user@example.com/'),
    (err) => err.code === 'DOMAIN_INVALID' && /用户名或密码/.test(err.message)
  );
  assert.deepEqual(policy.assertAllowedDomain('https://Example.com.:8443/blog/'), {
    url: 'https://example.com:8443/blog',
    origin: 'https://example.com:8443',
    host: 'example.com',
  });
});

test('isSameSiteHost: 同域 / 父子域放行，兄弟子域、其他域名与 IP 拦截', () => {
  assert.equal(policy.isSameSiteHost('example.com', 'example.com'), true);
  assert.equal(policy.isSameSiteHost('example.com', 'www.example.com'), true);
  assert.equal(policy.isSameSiteHost('www.example.com', 'example.com'), true);
  assert.equal(policy.isSameSiteHost('blog.example.com', 'www.example.com'), false);
  assert.equal(policy.isSameSiteHost('example.com', 'example.com.evil.net'), false);
  assert.equal(policy.isSameSiteHost('example.com', 'evil-example.com'), false);
  assert.equal(policy.isSameSiteHost('foo.co.uk', 'bar.co.uk'), false);
  assert.equal(policy.isSameSiteHost('127.0.0.1', '127.0.0.1'), true);
  assert.equal(policy.isSameSiteHost('127.0.0.1', '127.0.0.2'), false);
});

test('isAdmittedStatus / looksLikeHtml: 状态与页面内容准入判定', () => {
  for (const s of [200, 204, 301, 403, 429]) assert.equal(policy.isAdmittedStatus(s), s === 301 ? false : true, String(s));
  for (const s of [0, 302, 304, 400, 401, 404, 410, 500, 502, 503]) {
    assert.equal(policy.isAdmittedStatus(s), false, String(s));
  }
  assert.equal(policy.looksLikeHtml('<!DOCTYPE html><html><head><title>x</title></head></html>'), true);
  assert.equal(policy.looksLikeHtml('<head><meta charset="utf-8"></head>'), true);
  assert.equal(policy.looksLikeHtml('   <title>only title</title>'), true);
  assert.equal(policy.looksLikeHtml(''), false);
  assert.equal(policy.looksLikeHtml('{"ok":true}'), false);
  assert.equal(policy.looksLikeHtml('hello world'), false);
});

test('verifyLiveDomain: 跳转终点必须同站且非免费域名，状态与内容都要合格', async () => {
  const probeOf = (home) => async () => home;
  const html = '<!doctype html><html><head><title>ok</title></head><body>ok</body></html>';
  const okHome = (over = {}) => ({
    ok: true,
    status: 200,
    url: 'https://www.example.com/',
    body: html,
    ...over,
  });

  // 正常：同站跳转（example.com → www.example.com）且 200 HTML
  const good = await policy.verifyLiveDomain('https://example.com/', {
    probe: probeOf(okHome()),
    noCache: true,
  });
  assert.equal(good.status, 200);
  assert.equal(good.finalUrl, 'https://www.example.com/');

  // 自定义域名跳去免费二级域名：拦截，按免费域名报错
  await assert.rejects(
    () =>
      policy.verifyLiveDomain('https://example.com/', {
        probe: probeOf(okHome({ url: 'https://demo.github.io/' })),
        noCache: true,
      }),
    (err) => err.code === 'FREE_DOMAIN' && /跳转到免费域名/.test(err.message)
  );

  // 跳到别的独立域名：拦截，并提示直接填最终地址
  await assert.rejects(
    () =>
      policy.verifyLiveDomain('https://example.com/', {
        probe: probeOf(okHome({ url: 'https://other-site.net/' })),
        noCache: true,
      }),
    (err) => err.code === 'DOMAIN_REDIRECT' && /其他域名（other-site\.net）/.test(err.message)
  );

  // 404 / 500 不能过：404 有响应不等于站点有效
  for (const status of [404, 410, 500, 503]) {
    await assert.rejects(
      () =>
        policy.verifyLiveDomain('https://example.com/', {
          probe: probeOf(okHome({ status })),
          noCache: true,
        }),
      (err) => err.code === 'DOMAIN_HTTP_ERROR' && new RegExp(`HTTP ${status}`).test(err.message),
      String(status)
    );
  }

  // 反爬 403 / 限流 429 视为站点真实存在，放行（即使没有正文）
  for (const status of [403, 429]) {
    const r = await policy.verifyLiveDomain('https://example.com/', {
      probe: probeOf(okHome({ status, body: '' })),
      noCache: true,
    });
    assert.equal(r.status, status);
  }

  // 200 但返回 JSON / 空内容：不是有效网页
  for (const body of ['', '{"ok":true}', 'plain text']) {
    await assert.rejects(
      () =>
        policy.verifyLiveDomain('https://example.com/', {
          probe: probeOf(okHome({ body })),
          noCache: true,
        }),
      (err) => err.code === 'DOMAIN_NOT_HTML' && /可识别的网页内容/.test(err.message)
    );
  }

  // 失败归类优先用结构化 errorCode，不再依赖中文文案正则
  await assert.rejects(
    () =>
      policy.verifyLiveDomain('https://example.com/', {
        probe: probeOf({ ok: false, error: '任意文案', errorCode: 'DNS_FAILED' }),
        noCache: true,
      }),
    (err) => err.code === 'DOMAIN_UNRESOLVED'
  );
  await assert.rejects(
    () =>
      policy.verifyLiveDomain('https://example.com/', {
        probe: probeOf({ ok: false, error: '任意文案', errorCode: 'PRIVATE_ADDRESS' }),
        noCache: true,
      }),
    (err) => err.code === 'DOMAIN_BLOCKED'
  );
  await assert.rejects(
    () =>
      policy.verifyLiveDomain('https://example.com/', {
        probe: probeOf({ ok: false, error: '连接被拒绝', errorCode: 'REFUSED' }),
        noCache: true,
      }),
    (err) => err.code === 'DOMAIN_UNREACHABLE' && /站点无法访问（连接被拒绝）/.test(err.message)
  );
});

test('verifyLiveDomain: 成功结果短时缓存，重复校验不再发网络请求', async () => {
  let calls = 0;
  const probe = async () => {
    calls += 1;
    return {
      ok: true,
      status: 200,
      url: 'https://cache-check.example.com/',
      body: '<html><head><title>cache</title></head><body>ok</body></html>',
    };
  };
  const url = 'https://cache-check.example.com/';
  const first = await policy.verifyLiveDomain(url, { probe });
  const second = await policy.verifyLiveDomain(url, { probe });
  assert.equal(calls, 1);
  assert.deepEqual(first, second);
  // noCache 可以跳过缓存强制重新探测
  await policy.verifyLiveDomain(url, { probe, noCache: true });
  assert.equal(calls, 2);
  policy.clearDomainCache();
});
