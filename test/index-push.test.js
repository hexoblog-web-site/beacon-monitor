'use strict';

// 独立数据目录：必须在 require 服务端模块之前设置
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const test = require('node:test');
const assert = require('node:assert/strict');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-index-push-'));
const KEY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-blog-root-'));
process.env.DATA_DIR = TMP_DIR;
process.env.BLOG_ROOT = KEY_DIR;
process.env.ALLOW_PRIVATE_FETCH = '1';

let sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>http://127.0.0.1/2027/01/post-1/</loc></url>
  <url><loc>http://127.0.0.1/2027/01/post-2/</loc></url>
  <url><loc>https://other.example.com/not-mine/</loc></url>
</urlset>`;

const calls = { baidu: [], indexnow: [], baiduFail: false };
let port = 0;
let localSitemapXml = '';

const server = http.createServer((req, res) => {
  if (req.url === '/sitemap.xml') {
    res.writeHead(200, { 'content-type': 'application/xml' });
    const host = String(req.headers.host || '');
    return res.end(host.startsWith('localhost') ? localSitemapXml : sitemapXml);
  }
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (req.url.startsWith('/baidu')) {
      const urls = String(body).split('\n').filter(Boolean);
      calls.baidu.push({ urls, query: req.url });
      if (calls.baiduFail) {
        res.writeHead(401, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: 401, message: 'token is not valid' }));
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ remain: 98, success: urls.length }));
    }
    if (req.url === '/indexnow') {
      let json = {};
      try {
        json = JSON.parse(body);
      } catch {
        json = {};
      }
      calls.indexnow.push(json);
      res.writeHead(200);
      return res.end('OK');
    }
    res.writeHead(404);
    res.end('not found');
  });
});

let indexPush;
let dbmod;

test.before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
  process.env.BAIDU_SUBMIT_ENDPOINT = `http://127.0.0.1:${port}/baidu`;
  process.env.INDEXNOW_ENDPOINT = `http://127.0.0.1:${port}/indexnow`;
  sitemapXml = sitemapXml.replace(/http:\/\/127\.0\.0\.1/g, `http://127.0.0.1:${port}`);
  localSitemapXml = `<?xml version="1.0"?><urlset><url><loc>http://localhost:${port}/local-1/</loc></url></urlset>`;
  require('../server/migrations').runMigrations();
  dbmod = require('../server/db');
  indexPush = require('../server/index-push');
});

test.after(() => {
  server.close();
});

test('sitemap 解析：urlset / sitemapindex / CDATA / 实体转义', () => {
  const urlset = indexPush.parseSitemap(
    `<urlset><url><loc>https://a.com/x?a=1&amp;b=2</loc></url><url><loc><![CDATA[https://a.com/cdata/]]></loc></url></urlset>`
  );
  assert.equal(urlset.isIndex, false);
  assert.deepEqual(urlset.locs, ['https://a.com/x?a=1&b=2', 'https://a.com/cdata/']);

  const idx = indexPush.parseSitemap(
    `<sitemapindex><sitemap><loc>https://a.com/sitemap-1.xml</loc></sitemap></sitemapindex>`
  );
  assert.equal(idx.isIndex, true);
  assert.deepEqual(idx.locs, ['https://a.com/sitemap-1.xml']);
});

test('IndexNow Key 格式校验', () => {
  assert.throws(() => indexPush.saveConfig({ bing_key: 'short' }), /8-128/);
  assert.throws(() => indexPush.saveConfig({ sitemap: 'ftp://example.com/sitemap.xml' }), /sitemap 地址格式不正确/);
  assert.doesNotThrow(() => indexPush.saveConfig({ bing_key: 'abcd-1234-efgh' }));
  indexPush.saveConfig({ bing_key: '' });
});

test('IndexNow Key 保存时自动写入站点根目录 <Key>.txt，换 Key 清理旧文件', () => {
  indexPush.saveConfig({ bing_key: '' });
  const saved = indexPush.saveConfig({ bing_key: 'key-aaaa-1111' });
  const fileA = path.join(KEY_DIR, 'key-aaaa-1111.txt');
  assert.equal(fs.readFileSync(fileA, 'utf8'), 'key-aaaa-1111');
  assert.equal(saved.key_file.ok, true);
  assert.equal(saved.key_file.file, fileA);
  const info = indexPush.overview().key_file;
  assert.equal(info.ok, true);
  assert.equal(info.file, fileA);

  // 换 Key：写入新文件并删除旧校验文件
  indexPush.saveConfig({ bing_key: 'key-bbbb-2222' });
  const fileB = path.join(KEY_DIR, 'key-bbbb-2222.txt');
  assert.equal(fs.readFileSync(fileB, 'utf8'), 'key-bbbb-2222');
  assert.equal(fs.existsSync(fileA), false);

  // 清空 Key：校验文件一并移除
  const cleared = indexPush.saveConfig({ bing_key: '' });
  assert.equal(cleared.key_file, null);
  assert.equal(fs.existsSync(fileB), false);
  assert.equal(indexPush.overview().key_file, null);
});

test('首次扫描记为 baseline 不提交；新 URL 自动提交到百度与 IndexNow', async () => {
  dbmod.setSetting('owner_url', `http://127.0.0.1:${port}`);
  indexPush.saveConfig({ sitemap: '', baidu_token: '', bing_key: '', auto: 1 });
  const first = await indexPush.scan({ manual: true });
  assert.equal(first.ok, true, first.error);
  assert.equal(first.found, 2, '只收集本站 host 的 URL');
  assert.equal(first.added, 2);
  assert.equal(first.baseline_added, 2);
  assert.equal(calls.baidu.length, 0);
  assert.equal(calls.indexnow.length, 0);

  // 配置两个引擎，sitemap 新增一篇
  indexPush.saveConfig({ baidu_token: 'token-abc', bing_key: 'abcd-1234-efgh', auto: 1 });
  sitemapXml = sitemapXml.replace(
    '</urlset>',
    `<url><loc>http://127.0.0.1:${port}/2027/01/post-3/</loc></url></urlset>`
  );
  const second = await indexPush.scan({ manual: true });
  assert.equal(second.ok, true, second.error);
  assert.equal(second.added, 1);
  assert.equal(second.baseline_added, 0);
  assert.equal(second.submitted.baidu.submitted, 1);
  assert.equal(second.submitted.bing.submitted, 1);

  assert.equal(calls.baidu.length, 1);
  assert.deepEqual(calls.baidu[0].urls, [`http://127.0.0.1:${port}/2027/01/post-3/`]);
  assert.match(calls.baidu[0].query, /site=http:\/\/127\.0\.0\.1/);
  assert.equal(calls.indexnow.length, 1);
  assert.deepEqual(calls.indexnow[0].urlList, [`http://127.0.0.1:${port}/2027/01/post-3/`]);
  assert.equal(calls.indexnow[0].host, '127.0.0.1');
  assert.equal(calls.indexnow[0].key, 'abcd-1234-efgh');
  assert.equal(calls.indexnow[0].keyLocation, `http://127.0.0.1:${port}/abcd-1234-efgh.txt`);

  const overview = indexPush.overview();
  assert.equal(overview.counts.total, 3);
  assert.equal(overview.counts.baseline, 2);
  assert.equal(overview.counts.baidu_ok, 1);
  assert.equal(overview.counts.bing_ok, 1);
  assert.equal(overview.counts.pending, 0);
  assert.equal(overview.last.ok, true);

  // 再次扫描不重复提交
  const third = await indexPush.scan({ manual: true });
  assert.equal(third.added, 0);
  assert.equal(calls.baidu.length, 1);
  assert.equal(calls.indexnow.length, 1);
});

test('百度提交失败时记录原因并可重试成功', async () => {
  calls.baiduFail = true;
  sitemapXml = sitemapXml.replace(
    '</urlset>',
    `<url><loc>http://127.0.0.1:${port}/2027/01/post-4/</loc></url></urlset>`
  );
  const failed = await indexPush.scan({ manual: true });
  assert.equal(failed.ok, true, failed.error);
  assert.equal(failed.submitted.baidu.failed, 1);
  assert.match(failed.submitted.baidu.error, /token is not valid/);
  assert.equal(failed.submitted.bing.submitted, 1);

  const mid = indexPush.overview();
  assert.equal(mid.counts.baidu_fail, 1);
  assert.equal(mid.counts.bing_ok, 2);
  // 已成功推给 IndexNow，但百度仍失败 → 不算 pending（至少一个引擎成功）
  assert.equal(mid.counts.pending, 0);
  const row = mid.rows.find((r) => r.url.endsWith('/post-4/'));
  assert.equal(row.baidu_state, 'fail');
  assert.match(row.baidu_error, /token is not valid/);

  // 恢复百度接口后重试，只重推失败的那条
  calls.baiduFail = false;
  const retry = await indexPush.submitPending();
  assert.equal(retry.baidu.submitted, 1);
  assert.equal(retry.bing.submitted, 0);
  assert.equal(calls.baidu.length, 3);
  assert.deepEqual(calls.baidu[2].urls, [`http://127.0.0.1:${port}/2027/01/post-4/`]);
  assert.equal(indexPush.overview().counts.baidu_ok, 2);
});

test('未配置引擎时扫描只发现不提交；sitemap 缺失给出可读错误', async () => {
  indexPush.saveConfig({ baidu_token: '', bing_key: '' });
  sitemapXml = sitemapXml.replace(
    '</urlset>',
    `<url><loc>http://127.0.0.1:${port}/2027/01/post-5/</loc></url></urlset>`
  );
  const scanned = await indexPush.scan({ manual: true });
  assert.equal(scanned.ok, true);
  assert.equal(scanned.added, 1);
  assert.match(scanned.submit_skipped, /未配置/);
  assert.equal(indexPush.overview().counts.pending, 1);

  // 配置引擎后提交待提交
  indexPush.saveConfig({ bing_key: 'abcd-1234-efgh' });
  const sub = await indexPush.submitPending();
  assert.equal(sub.bing.submitted, 1);
  assert.equal(indexPush.overview().counts.pending, 0);

  indexPush.saveConfig({ sitemap: `http://127.0.0.1:${port}/no-such-sitemap.xml` });
  const missing = await indexPush.scan({ manual: true });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /读取 sitemap 失败/);
  assert.equal(dbmod.getSetting('index_last_result').includes('ok":false'), true);
});

test('多站点隔离：只统计并提交当前站点的记录，切换站点不串台', async () => {
  const beforeBaidu = calls.baidu.length;
  const beforeIndexNow = calls.indexnow.length;
  const localOrigin = `http://localhost:${port}`;
  const oldOrigin = `http://127.0.0.1:${port}`;
  // 切换博客主域名（友链设置里的站点域名）：收录记录按新站点隔离
  dbmod.setSetting('owner_url', localOrigin);
  indexPush.saveConfig({ sitemap: '', baidu_token: 'token-abc', bing_key: 'abcd-1234-efgh', auto: 1 });

  // 新站点第一次扫描：虽然库里已有别的站点记录，本站首页仍记为基线不推送
  const first = await indexPush.scan({ manual: true });
  assert.equal(first.ok, true, first.error);
  assert.equal(first.found, 1);
  assert.equal(first.added, 1);
  assert.equal(first.baseline_added, 1);
  assert.equal(calls.baidu.length, beforeBaidu);
  assert.equal(calls.indexnow.length, beforeIndexNow);

  // 其它站点留一条待提交记录：不应出现在当前站点统计/列表，也不会被提交
  dbmod.db
    .prepare(
      `INSERT INTO index_url (url, site, first_seen, last_seen, baseline, baidu_state, bing_state)
       VALUES (?, ?, ?, ?, 0, NULL, NULL)`
    )
    .run(`${oldOrigin}/other-pending/`, oldOrigin, Date.now(), Date.now());
  const ov = indexPush.overview();
  assert.equal(ov.site, localOrigin);
  assert.equal(ov.counts.total, 1);
  assert.equal(ov.counts.pending, 0);
  assert.equal(ov.rows.length, 1);
  assert.equal(ov.rows[0].url.startsWith(`${localOrigin}/`), true);

  // 当前站点新增一篇：只提交本站新文章
  localSitemapXml = localSitemapXml.replace(
    '</urlset>',
    `<url><loc>${localOrigin}/local-2/</loc></url></urlset>`
  );
  const second = await indexPush.scan({ manual: true });
  assert.equal(second.ok, true, second.error);
  assert.equal(second.added, 1);
  assert.equal(second.baseline_added, 0);
  assert.equal(second.submitted.baidu.submitted, 1);
  assert.equal(second.submitted.bing.submitted, 1);
  assert.deepEqual(calls.baidu[calls.baidu.length - 1].urls, [`${localOrigin}/local-2/`]);
  assert.deepEqual(calls.indexnow[calls.indexnow.length - 1].urlList, [`${localOrigin}/local-2/`]);
  assert.equal(calls.indexnow[calls.indexnow.length - 1].host, 'localhost');
  assert.match(calls.baidu[calls.baidu.length - 1].query, /site=http:\/\/localhost/);
  assert.equal(indexPush.overview().counts.total, 2);
});
