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
    const ok = await policy.verifyLiveDomain(`${base}/`, { timeoutMs: 2000 });
    assert.equal(ok.status, 200);
    assert.equal(ok.host, '127.0.0.1');

    // 免费域名在发请求之前就被拒绝
    await assert.rejects(
      () => policy.verifyLiveDomain('https://demo.github.io', { timeoutMs: 2000 }),
      (err) => err.code === 'FREE_DOMAIN'
    );

    await new Promise((resolve) => srv.close(resolve));
    await assert.rejects(
      () => policy.verifyLiveDomain(`${base}/`, { timeoutMs: 1500 }),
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
