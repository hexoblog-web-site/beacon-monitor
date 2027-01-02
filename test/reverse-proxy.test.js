'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const rpPath = require.resolve('../server/reverse-proxy');
const { parse } = require(rpPath);

test('parse: http 与 https 同域名时保留 https 反代映射', () => {
  const conf = `
    server {
      listen 80;
      server_name twikoo.example.com;
      location /.well-known/acme-challenge/ { root /tmp; }
      location / { return 301 https://$host$request_uri; }
    }
    server {
      listen 443 ssl;
      http2 on;
      server_name twikoo.example.com;
      ssl_certificate /etc/cert/fullchain.pem;
      location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
      }
    }
  `;
  const items = parse(conf, 'twikoo.conf');
  assert.deepEqual(
    items.map((i) => ({ url: i.url, host: i.host, port: i.port })),
    [{ url: 'https://twikoo.example.com/', host: 'twikoo.example.com', port: 8080 }]
  );
});

test('parse: 只监听 80 的 http 反代', () => {
  const conf = `
    server {
      listen 80;
      server_name plain.example.com;
      location / { proxy_pass http://localhost:3001; }
    }
  `;
  const items = parse(conf);
  assert.equal(items.length, 1);
  assert.equal(items[0].url, 'http://plain.example.com/');
  assert.equal(items[0].port, 3001);
});

test('parse: 支持 [::1] / 0.0.0.0 / 非标准监听端口', () => {
  const conf = `
    server {
      listen 8443 ssl;
      server_name api.example.com;
      location / { proxy_pass http://[::1]:8081/; }
    }
    server {
      listen 8888;
      server_name dash.example.com;
      location / { proxy_pass http://0.0.0.0:5000/; }
    }
  `;
  const items = parse(conf);
  const byHost = Object.fromEntries(items.map((i) => [i.host, i]));
  assert.equal(byHost['api.example.com'].url, 'https://api.example.com:8443/');
  assert.equal(byHost['api.example.com'].port, 8081);
  assert.equal(byHost['dash.example.com'].url, 'http://dash.example.com:8888/');
  assert.equal(byHost['dash.example.com'].port, 5000);
});

test('parse: 忽略通配 / 下划线域名、非 loopback 上游、注释与 80/443 上游端口', () => {
  const conf = `
    server {
      listen 443 ssl;
      server_name _ ;
      location / { proxy_pass http://127.0.0.1:8080; }
    }
    server {
      listen 443 ssl;
      server_name *.example.com;
      location / { proxy_pass http://127.0.0.1:8080; }
    }
    server {
      listen 443 ssl;
      server_name remote.example.com;
      location / { proxy_pass http://10.0.0.8:8080; }
    }
    server {
      listen 443 ssl;
      server_name edge.example.com;
      location / { proxy_pass https://example.com:443; }
    }
    server {
      listen 443 ssl;
      server_name commented.example.com;
      # proxy_pass http://127.0.0.1:9000;
      location / { return 200 "ok"; }
    }
  `;
  assert.deepEqual(parse(conf), []);
});

test('parse: 多个 server_name 取第一个合法域名，忽略 localhost', () => {
  const conf = `
    server {
      listen 443 ssl;
      server_name localhost www.example.com alias.example.com;
      location / { proxy_pass http://127.0.0.1:7000; }
    }
  `;
  const items = parse(conf);
  assert.equal(items.length, 1);
  assert.equal(items[0].host, 'www.example.com');
});

test('scan: 递归读取配置目录，跳过 ssl 子目录与备份文件，并去重', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beacon-nginx-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'twikoo.conf'),
      `server { listen 80; server_name twikoo.example.com; location / { return 301 https://$host$request_uri; } }
       server { listen 443 ssl; server_name twikoo.example.com; location / { proxy_pass http://127.0.0.1:8080; } }`
    );
    fs.writeFileSync(
      path.join(dir, 'twikoo.conf.bak.123'),
      `server { listen 443 ssl; server_name old.example.com; location / { proxy_pass http://127.0.0.1:8080; } }`
    );
    fs.mkdirSync(path.join(dir, 'sub'));
    fs.writeFileSync(
      path.join(dir, 'sub', 'app.conf'),
      `server { listen 443 ssl; server_name app.example.com; location / { proxy_pass http://127.0.0.1:9001; } }`
    );
    fs.mkdirSync(path.join(dir, 'ssl'));
    fs.writeFileSync(
      path.join(dir, 'ssl', 'secret.conf'),
      `server { listen 443 ssl; server_name leak.example.com; location / { proxy_pass http://127.0.0.1:9999; } }`
    );

    const oldEnv = process.env.NGINX_HOST_DIR;
    process.env.NGINX_HOST_DIR = dir;
    delete require.cache[rpPath];
    const fresh = require(rpPath);
    const results = fresh.scan().map((r) => `${r.host}:${r.port}`).sort();
    if (oldEnv === undefined) delete process.env.NGINX_HOST_DIR;
    else process.env.NGINX_HOST_DIR = oldEnv;

    assert.deepEqual(results, ['app.example.com:9001', 'twikoo.example.com:8080']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('parse: 静态站点（root/alias）收录，80 跳转块不收录', () => {
  const conf = `
    server {
      listen 80 default_server;
      server_name www.example.com;
      root /www/wwwroot/www;
      location /.well-known/acme-challenge/ { root /www/wwwroot/www; }
      location / { return 301 https://$host$request_uri; }
    }
    server {
      listen 443 ssl;
      http2 on;
      server_name www.example.com;
      ssl_certificate /www/server/panel/vhost/cert/www/fullchain.pem;
      ssl_certificate_key /www/server/panel/vhost/cert/www/privkey.pem;
      root /www/wwwroot/www;
      index index.html index.htm;
      location / { try_files $uri $uri/ =404; }
    }
    server {
      listen 443 ssl;
      server_name files.example.com;
      root /var/www/files;
      location / { }
    }
  `;
  const items = parse(conf, 'www.conf');
  assert.deepEqual(
    items.map((i) => ({ url: i.url, host: i.host, port: i.port, static: i.static })),
    [
      { url: 'https://www.example.com/', host: 'www.example.com', port: null, static: true },
      { url: 'https://files.example.com/', host: 'files.example.com', port: null, static: true },
    ]
  );
});

test('parse: 有 proxy_pass 但上游非本机的块不算静态站', () => {
  const conf = `
    server {
      listen 443 ssl;
      server_name remote.example.com;
      root /var/www/remote;
      location / { proxy_pass http://10.0.0.8:8080; }
    }
  `;
  assert.deepEqual(parse(conf), []);
});

test('scan: 静态站与反代站混合时去重并保留 https', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beacon-nginx-static-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'www.conf'),
      `server { listen 80; server_name www.example.com; root /www/wwwroot/www; location / { return 301 https://$host$request_uri; } }
       server { listen 443 ssl; server_name www.example.com; root /www/wwwroot/www; index index.html; location / { try_files $uri =404; } }`
    );
    fs.writeFileSync(
      path.join(dir, 'twikoo.conf'),
      `server { listen 443 ssl; server_name twikoo.example.com; location / { proxy_pass http://127.0.0.1:8080; } }`
    );
    const oldEnv = process.env.NGINX_HOST_DIR;
    process.env.NGINX_HOST_DIR = dir;
    delete require.cache[rpPath];
    const fresh = require(rpPath);
    const results = fresh.scan().map((r) => `${r.host}|${r.url}|${r.port}|${r.static ? 'static' : 'proxy'}`).sort();
    if (oldEnv === undefined) delete process.env.NGINX_HOST_DIR;
    else process.env.NGINX_HOST_DIR = oldEnv;
    assert.deepEqual(results, [
      'twikoo.example.com|https://twikoo.example.com/|8080|proxy',
      'www.example.com|https://www.example.com/|null|static',
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('siteRoot: 按域名返回 nginx 静态站 root（反代站忽略，www 与非 www 互相兼容）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-rp-root-'));
  try {
    const webroot = path.join(dir, 'wwwroot');
    fs.mkdirSync(webroot);
    const conf = path.join(dir, 'conf');
    fs.mkdirSync(conf);
    fs.writeFileSync(
      path.join(conf, 'site.conf'),
      `
      server {
        listen 80;
        server_name www.example.com;
        root ${webroot};
        location / { try_files $uri $uri/ =404; }
      }
      server {
        listen 443 ssl;
        server_name beacon.example.com;
        location /.well-known/acme-challenge/ { root ${webroot}; }
        location / { proxy_pass http://127.0.0.1:8090; }
      }
      `
    );
    const oldEnv = process.env.NGINX_HOST_DIR;
    process.env.NGINX_HOST_DIR = conf;
    try {
      const rp = require(rpPath);
      assert.equal(rp.siteRoot('www.example.com'), webroot.replace(/[\\/]+$/, ''));
      assert.equal(rp.siteRoot('example.com'), webroot.replace(/[\\/]+$/, ''));
      assert.equal(rp.siteRoot('app.example.com'), null);
      assert.equal(rp.siteRoot('beacon.example.com'), null);
    } finally {
      if (oldEnv === undefined) delete process.env.NGINX_HOST_DIR;
      else process.env.NGINX_HOST_DIR = oldEnv;
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
