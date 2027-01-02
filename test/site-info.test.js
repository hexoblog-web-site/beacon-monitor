'use strict';

const http = require('node:http');
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.ALLOW_PRIVATE_FETCH = '1';
const siteInfo = require('../server/site-info');

const FEED_XML = '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>t</title></feed>';

// 站点 A / B：同一个服务用路径区分
let hitsA = 0;
const serverA = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/a') {
    hitsA += 1;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(
      '<!doctype html><html><head>' +
        '<title>备用标题</title>' +
        '<meta content="站点A &amp; 副标题" property="og:site_name">' +
        '<meta name="description" content="站点 A 的  简介">' +
        '<link href="/img/apple.png" rel="apple-touch-icon">' +
        '<link rel="alternate" type="application/atom+xml" href="/a/atom.xml">' +
        '</head><body></body></html>'
    );
  }
  if (url === '/b') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(
      '<html><head><title>B 站</title><link rel="icon" href="/b/icon.png"></head><body></body></html>'
    );
  }
  if (url === '/atom.xml') {
    res.writeHead(200, { 'content-type': 'application/atom+xml' });
    return res.end(FEED_XML);
  }
  res.writeHead(404);
  res.end('not found');
});

// 站点 C：没有 meta / feed / 图标，只有 favicon.ico 和标题
const serverC = http.createServer((req, res) => {
  if (req.url === '/c') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end('<html><head><title>C 的小站</title></head><body></body></html>');
  }
  if (req.url === '/favicon.ico') {
    res.writeHead(200, { 'content-type': 'image/x-icon' });
    return res.end('\x00\x00\x01\x00binary');
  }
  res.writeHead(404);
  res.end('not found');
});

let baseA = '';
let baseC = '';

test.before(async () => {
  await new Promise((resolve) => serverA.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve) => serverC.listen(0, '127.0.0.1', resolve));
  baseA = `http://127.0.0.1:${serverA.address().port}`;
  baseC = `http://127.0.0.1:${serverC.address().port}`;
});

test.after(() => {
  serverA.close();
  serverC.close();
});

test('fetchSiteInfo: 读取 og:site_name / 简介 / apple-touch-icon / 首页 RSS 链接', async () => {
  const info = await siteInfo.fetchSiteInfo(`${baseA}/a`);
  assert.equal(info.url, `${baseA}/a`);
  assert.equal(info.name, '站点A & 副标题');
  assert.equal(info.desc, '站点 A 的 简介');
  assert.equal(info.avatar, `${baseA}/img/apple.png`);
  assert.equal(info.rss, `${baseA}/a/atom.xml`);
});

test('fetchSiteInfo: 名称回退到 <title>，头像取 icon，RSS 走常见路径探测', async () => {
  const info = await siteInfo.fetchSiteInfo(`${baseA}/b`);
  assert.equal(info.name, 'B 站');
  assert.equal(info.desc, '');
  assert.equal(info.avatar, `${baseA}/b/icon.png`);
  assert.equal(info.rss, `${baseA}/atom.xml`);
});

test('fetchSiteInfo: 没有 feed 与图标时，favicon.ico 兜底，读不到字段留空', async () => {
  const info = await siteInfo.fetchSiteInfo(`${baseC}/c`);
  assert.equal(info.name, 'C 的小站');
  assert.equal(info.desc, '');
  assert.equal(info.rss, '');
  assert.equal(info.avatar, `${baseC}/favicon.ico`);
});

test('fetchSiteInfo: 站点返回 404 时把原因抛给调用方', async () => {
  await assert.rejects(() => siteInfo.fetchSiteInfo(`${baseA}/missing`), /HTTP 404/);
});

test('normalizeInput: 拒绝非 http(s) 与不完整域名', () => {
  assert.throws(() => siteInfo.normalizeInput('ftp://example.com'), /http/);
  assert.throws(() => siteInfo.normalizeInput('not a url'), /格式/);
  assert.throws(() => siteInfo.normalizeInput('https://localhost'), /域名/);
  assert.deepEqual(siteInfo.normalizeInput('https://example.com/blog/'), {
    url: 'https://example.com/blog',
    origin: 'https://example.com',
  });
});

test('fetchSiteInfo: 成功结果短时缓存，重复识别同一地址不再访问对方站点', async () => {
  const first = await siteInfo.fetchSiteInfo(`${baseA}/a`);
  const second = await siteInfo.fetchSiteInfo(`${baseA}/a`);
  assert.deepEqual(first, second);
  assert.equal(hitsA, 1);
  assert.notEqual(first, second, '返回副本，调用方修改不影响缓存');
  siteInfo.clearSiteInfoCache();
});
