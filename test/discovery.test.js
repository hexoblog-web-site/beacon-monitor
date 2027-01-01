'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseSsPorts, buildCandidates, normalizeUrl } = require('../server/discovery-plan');

const SAMPLE_SS = `State  Recv-Q Send-Q Local Address:Port  Peer Address:Port Process
LISTEN 0      511          0.0.0.0:80         0.0.0.0:*         users:(("nginx",pid=115572,fd=9))
LISTEN 0      4096   127.0.0.53%lo:53        0.0.0.0:*         users:(("systemd-resolve",pid=484,fd=14))
LISTEN 0      128        127.0.0.1:8080      0.0.0.0:*         users:(("docker-proxy",pid=3135945,fd=7))
LISTEN 0      511          0.0.0.0:24255     0.0.0.0:*         users:(("BT-Panel",pid=2150888,fd=5))
LISTEN 0      4096       127.0.0.1:3306      127.0.0.1:*       users:(("mysqld",pid=1160457,fd=32))
LISTEN 0      128           [::]:443         [::]:*            users:(("nginx",pid=115572,fd=33))
LISTEN 0      511              *:8081             *:*         users:(("node",pid=999,fd=10))
`;

test('parseSsPorts: 只取 LISTEN 端口，跳过非 HTTP 端口与面板/数据库进程', () => {
  assert.deepEqual(parseSsPorts(SAMPLE_SS), [80, 443, 8080, 8081]);
});

test('parseSsPorts: 无进程信息（非 root）也能解析，空输入返回空数组', () => {
  const text = 'LISTEN 0 511 0.0.0.0:80 0.0.0.0:*\nLISTEN 0 128 127.0.0.1:6379 0.0.0.0:*\n';
  assert.deepEqual(parseSsPorts(text), [80]);
  assert.deepEqual(parseSsPorts(''), []);
  assert.deepEqual(parseSsPorts(null), []);
});

test('buildCandidates: nginx 反代/静态站优先，同端口端口探测被覆盖，跳过自身端口', () => {
  const proxies = [
    { url: 'https://twikoo.example.com/', host: 'twikoo.example.com', port: 8080, file: 'twikoo.conf', static: false },
    { url: 'https://www.example.com/', host: 'www.example.com', port: null, file: 'www.conf', static: true },
    { url: 'https://self.example.com/', host: 'self.example.com', port: 8081, file: 'self.conf', static: false },
  ];
  const portCandidates = [
    { url: 'http://127.0.0.1:8080/', port: 8080, name: '端口 8080', origin: 'port' },
    { url: 'http://127.0.0.1:9000/', port: 9000, name: '端口 9000', origin: 'port' },
  ];
  const all = buildCandidates({ proxies, portCandidates, selfPorts: new Set([8081]) });
  assert.deepEqual(
    all.map((c) => `${c.origin}|${c.url}|${c.port}|${c.name}`),
    [
      'nginx|https://twikoo.example.com/|8080|twikoo.example.com',
      'nginx-static|https://www.example.com/|null|www.example.com',
      'port|http://127.0.0.1:9000/|9000|端口 9000',
    ]
  );
});

test('buildCandidates: 反代指向自身端口的站点被跳过', () => {
  const all = buildCandidates({
    proxies: [{ url: 'https://self.example.com/', host: 'self.example.com', port: 8081, static: false }],
    portCandidates: [],
    selfPorts: new Set([8081]),
  });
  assert.equal(all.length, 0);
});

test('buildCandidates: 兼容 hostPort 参数（旧调用方式）', () => {
  const all = buildCandidates({
    proxies: [{ url: 'https://self.example.com/', host: 'self.example.com', port: 8090, static: false }],
    portCandidates: [{ url: 'http://127.0.0.1:9000/', port: 9000, name: '端口 9000', origin: 'port' }],
    hostPort: 8090,
  });
  assert.deepEqual(
    all.map((c) => c.url),
    ['http://127.0.0.1:9000/']
  );
});

test('normalizeUrl: 去掉 hash 并规范化结尾斜杠', () => {
  assert.equal(normalizeUrl('https://twikoo.example.com'), 'https://twikoo.example.com/');
  assert.equal(normalizeUrl('https://twikoo.example.com/#top'), 'https://twikoo.example.com/');
  assert.equal(normalizeUrl('not a url'), null);
});
