'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseOverride, dockerPlan, buildCandidates, normalizeUrl, cleanName } = require('../server/discovery-plan');

test('parseOverride: 读取 label（键名不区分大小写），ignore 支持布尔字符串', () => {
  const ov = parseOverride({
    'Beacon.Name': '  评论系统  ',
    'beacon.GROUP': '社区',
    'beacon.url': 'https://twikoo.example.com/api#frag',
    'BEACON.IGNORE': 'true',
  });
  assert.deepEqual(ov, {
    ignore: true,
    name: '评论系统',
    group: '社区',
    url: 'https://twikoo.example.com/api',
  });
});

test('parseOverride: 非法 url / 非 http(s) 忽略，0/false 不算 ignore', () => {
  assert.deepEqual(parseOverride({ 'beacon.url': 'not a url', 'beacon.ignore': '0' }), {
    ignore: false,
    name: '',
    group: '',
    url: '',
  });
  assert.equal(parseOverride({ 'beacon.url': 'ftp://example.com/x' }).url, '');
  assert.equal(parseOverride({ 'beacon.ignore': 'yes' }).ignore, true);
  assert.equal(parseOverride(null).ignore, false);
});

test('cleanName: 去掉 compose 自动生成的无意义后缀', () => {
  assert.equal(cleanName('/blog-web-1'), 'blog');
  assert.equal(cleanName('/twikoo'), 'twikoo');
  assert.equal(cleanName('/my_server_2'), 'my');
  assert.equal(cleanName(''), '');
});

const sampleContainers = () => [
  {
    Names: ['/beacon-monitor'],
    Image: 'ghcr.io/example/beacon-monitor:latest',
    Ports: [{ IP: '127.0.0.1', PrivatePort: 8080, PublicPort: 8090, Type: 'tcp' }],
    Labels: {},
  },
  {
    Names: ['/twikoo'],
    Image: 'imaegoo/twikoo:latest',
    Ports: [{ IP: '127.0.0.1', PrivatePort: 8080, PublicPort: 8080, Type: 'tcp' }],
    Labels: { 'beacon.name': '评论系统', 'beacon.group': '社区' },
  },
  {
    Names: ['/metrics'],
    Image: 'prom/node-exporter:latest',
    Ports: [{ IP: '127.0.0.1', PrivatePort: 9100, PublicPort: 9090, Type: 'tcp' }],
    Labels: { 'beacon.ignore': '1' },
  },
  {
    Names: ['/api'],
    Image: 'example/api:latest',
    Ports: [{ IP: '127.0.0.1', PrivatePort: 3000, PublicPort: 3000, Type: 'tcp' }],
    Labels: { 'beacon.url': 'https://api.example.com/health#frag', 'beacon.name': 'API', 'beacon.group': '后端' },
  },
  {
    Names: ['/blog-web-1'],
    Image: 'example/blog:latest',
    Ports: [
      { IP: '0.0.0.0', PrivatePort: 8000, PublicPort: 8000, Type: 'tcp' },
      { IP: '0.0.0.0', PrivatePort: 8000, PublicPort: 8000, Type: 'tcp' },
      { IP: '0.0.0.0', PrivatePort: 9000, PublicPort: 9000, Type: 'udp' },
    ],
    Labels: {},
  },
  {
    Names: ['/internal-only'],
    Image: 'redis:7',
    Ports: [{ PrivatePort: 6379, Type: 'tcp' }],
    Labels: {},
  },
];

test('dockerPlan: label 覆盖名称/分组/地址/忽略，跳过自身与无法访问的容器', () => {
  const plan = dockerPlan(sampleContainers(), { hostPort: 8090, gateway: 'host.docker.internal' });

  const byOrigin = (origin) => plan.candidates.filter((c) => c.origin === origin);
  const labels = byOrigin('label');
  assert.equal(labels.length, 1);
  assert.deepEqual(
    {
      url: labels[0].url,
      name: labels[0].name,
      labelName: labels[0].labelName,
      group: labels[0].group,
      port: labels[0].port,
    },
    { url: 'https://api.example.com/health', name: 'API', labelName: 'API', group: '后端', port: 3000 }
  );

  const docker = byOrigin('docker');
  assert.deepEqual(
    docker.map((c) => `${c.port}:${c.name}:${c.group}:${c.url}`).sort(),
    [
      '8000:blog::http://host.docker.internal:8000/',
      '8080:评论系统:社区:http://host.docker.internal:8080/',
    ]
  );

  // 自身、beacon.ignore、beacon.url 容器都不会生成普通 docker 候选
  assert.equal(plan.candidates.some((c) => c.port === 8090 || c.port === 9090), false);
  assert.equal(plan.candidates.filter((c) => c.port === 3000).length, 1);

  // 反代候选用的容器信息带 label 覆盖
  const info = plan.infoByPort.get(8080);
  assert.deepEqual(info, { name: '评论系统', labelName: '评论系统', group: '社区' });
  assert.deepEqual(plan.ignoredPorts, new Set([9090]));
  assert.deepEqual(plan.overridePorts, new Set([3000]));
  assert.equal(plan.labeled, 3);
});

test('buildCandidates: 反代域名优先，尊重 ignore / beacon.url / 自身端口，同端口去重', () => {
  const docker = dockerPlan(sampleContainers(), { hostPort: 8090, gateway: 'host.docker.internal' });
  const proxies = [
    { url: 'https://self.example.com/', host: 'self.example.com', port: 8090, file: 'self.conf' },
    { url: 'https://twikoo.example.com/', host: 'twikoo.example.com', port: 8080, file: 'twikoo.conf' },
    { url: 'https://metrics.example.com/', host: 'metrics.example.com', port: 9090, file: 'metrics.conf' },
    { url: 'https://api.example.com/', host: 'api.example.com', port: 3000, file: 'api.conf' },
    { url: 'https://blog.example.com/', host: 'blog.example.com', port: 8000, file: 'blog.conf' },
  ];
  const portCandidates = [
    { url: 'http://host.docker.internal:8080/', port: 8080, name: '端口 8080', origin: 'port' },
    { url: 'http://host.docker.internal:9090/', port: 9090, name: '端口 9090', origin: 'port' },
    { url: 'http://host.docker.internal:3000/', port: 3000, name: '端口 3000', origin: 'port' },
    { url: 'http://host.docker.internal:9000/', port: 9000, name: '端口 9000', origin: 'port' },
  ];

  const all = buildCandidates({ docker, proxies, portCandidates, hostPort: 8090 });
  const brief = all.map((c) => `${c.origin}|${c.url}|${c.port}|${c.name}|${c.group || ''}`);

  assert.deepEqual(brief, [
    // 反代域名优先：twikoo 带容器 label 名称/分组
    'nginx|https://twikoo.example.com/|8080|评论系统|社区',
    // 反代域名优先：blog 端口被反代覆盖，用公网域名与容器名，不再生成 host.docker.internal 候选
    'nginx|https://blog.example.com/|8000|blog|',
    // beacon.url 显式地址保留（容器 label 优先级最高）
    'label|https://api.example.com/health|3000|API|后端',
    // 只有未被覆盖的端口走端口探测
    'port|http://host.docker.internal:9000/|9000|端口 9000|',
  ]);

  // 被反代覆盖的 docker 候选不再出现
  assert.equal(all.some((c) => c.origin === 'docker'), false);
  // 自身、ignore、beacon.url 对应端口的反代候选都不会生成
  for (const excluded of [
    'https://self.example.com/',
    'https://metrics.example.com/',
    'https://api.example.com/',
  ]) {
    assert.equal(all.some((c) => c.url === excluded), false, excluded);
  }
  // 端口探测不重复覆盖 8080 / 8000 / 9090 / 3000
  assert.equal(all.filter((c) => c.origin === 'port').length, 1);
});

test('buildCandidates: 反代端口未命中容器时回退用域名当名称', () => {
  const all = buildCandidates({
    docker: { candidates: [], infoByPort: new Map(), ignoredPorts: new Set(), overridePorts: new Set() },
    proxies: [{ url: 'https://panel.example.com/', host: 'panel.example.com', port: 12345, file: 'panel.conf' }],
    portCandidates: [],
    hostPort: 8090,
  });
  assert.equal(all.length, 1);
  assert.equal(all[0].name, 'panel.example.com');
  assert.equal(all[0].url, 'https://panel.example.com/');
});

test('normalizeUrl: 去掉 hash 并规范化结尾斜杠', () => {
  assert.equal(normalizeUrl('https://twikoo.example.com'), 'https://twikoo.example.com/');
  assert.equal(normalizeUrl('https://twikoo.example.com/#top'), 'https://twikoo.example.com/');
  assert.equal(normalizeUrl('not a url'), null);
});
