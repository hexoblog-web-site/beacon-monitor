'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const image = require('../server/image');
const tools = require('../public/assets/js/image-tools.js');

// ---------- 最小合法图片样本（只包含解析所需的结构字段） ----------

function png(width, height) {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8;
  buf[25] = 6;
  return buf;
}

function jpeg(width, height) {
  const app0 = Buffer.concat([
    Buffer.from([0xff, 0xe0, 0x00, 0x10]),
    Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1'),
  ]);
  const sof = Buffer.alloc(19);
  sof[0] = 0xff;
  sof[1] = 0xc0;
  sof.writeUInt16BE(17, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  sof[9] = 3;
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.from([0xff, 0xd9])]);
}

function webpLossy(width, height) {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(22, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8 ', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  buf[23] = 0x9d;
  buf[24] = 0x01;
  buf[25] = 0x2a;
  buf.writeUInt16LE(width, 26);
  buf.writeUInt16LE(height, 28);
  return buf;
}

function webpLossless(width, height) {
  const buf = Buffer.alloc(25);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(17, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8L', 12, 'ascii');
  buf.writeUInt32LE(5, 16);
  buf[20] = 0x2f;
  buf.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 21);
  return buf;
}

function webpExtended(width, height) {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(22, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  const w = width - 1;
  const h = height - 1;
  buf[24] = w & 0xff;
  buf[25] = (w >> 8) & 0xff;
  buf[26] = (w >> 16) & 0xff;
  buf[27] = h & 0xff;
  buf[28] = (h >> 8) & 0xff;
  buf[29] = (h >> 16) & 0xff;
  return buf;
}

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bm-image-test-'));
}

test('sniffType: 按文件头识别三种格式，拒绝其它格式与残缺内容', () => {
  assert.equal(image.sniffType(png(10, 10)), 'png');
  assert.equal(image.sniffType(jpeg(10, 10)), 'jpg');
  assert.equal(image.sniffType(webpLossy(10, 10)), 'webp');
  assert.equal(image.sniffType(webpLossless(10, 10)), 'webp');
  assert.equal(image.sniffType(webpExtended(10, 10)), 'webp');
  assert.equal(image.sniffType(Buffer.from('GIF89a0000000000')), '');
  assert.equal(image.sniffType(Buffer.from('<html>hello</html>')), '');
  assert.equal(image.sniffType(Buffer.alloc(0)), '');
  assert.equal(image.sniffType(Buffer.from([0xff, 0xd8, 0xff])), '');
  assert.equal(image.sniffType(null), '');
  assert.equal(image.sniffType('not a buffer'), '');
});

test('readSize / inspect: JPG / PNG / WebP 各变体宽高解析正确', () => {
  const cases = [
    ['png', png(800, 600), 800, 600, 'image/png'],
    ['jpg', jpeg(1280, 720), 1280, 720, 'image/jpeg'],
    ['webp', webpLossy(640, 480), 640, 480, 'image/webp'],
    ['webp', webpLossless(320, 200), 320, 200, 'image/webp'],
    ['webp', webpExtended(400, 300), 400, 300, 'image/webp'],
  ];
  for (const [type, buf, width, height, mime] of cases) {
    const meta = image.inspect(buf);
    assert.equal(meta.type, type);
    assert.equal(meta.ext, type);
    assert.equal(meta.mime, mime);
    assert.equal(meta.width, width);
    assert.equal(meta.height, height);
    assert.equal(meta.bytes, buf.length);
    assert.deepEqual(image.readSize(buf, type), { width, height });
  }
});

test('inspect: 空内容、超限、损坏、超大尺寸都抛 ImageError 且带状态码', () => {
  const expectErr = (fn, code, status) => {
    assert.throws(fn, (err) => {
      assert.ok(err instanceof image.ImageError, `应抛 ImageError，实际 ${err && err.name}`);
      assert.equal(err.code, code);
      assert.equal(err.status, status);
      assert.ok(err.message.length > 0);
      return true;
    });
  };
  expectErr(() => image.inspect(null), 'EMPTY_UPLOAD', 400);
  expectErr(() => image.inspect(Buffer.alloc(0)), 'EMPTY_UPLOAD', 400);
  expectErr(() => image.inspect(Buffer.from('plain text payload')), 'UNSUPPORTED_TYPE', 400);
  expectErr(() => image.inspect(Buffer.from('GIF89a0000000000')), 'UNSUPPORTED_TYPE', 400);
  expectErr(() => image.inspect(Buffer.alloc(image.MAX_UPLOAD_BYTES + 1)), 'TOO_LARGE', 413);

  // PNG 签名正确但 IHDR 被破坏
  const brokenPng = Buffer.from(png(100, 100));
  brokenPng.writeUInt32BE(99, 8);
  expectErr(() => image.inspect(brokenPng), 'BAD_IMAGE', 400);

  // JPEG 只有文件头，没有 SOF
  expectErr(() => image.inspect(Buffer.from([0xff, 0xd8, 0xff, 0xd9, 0, 0, 0, 0, 0, 0, 0, 0])), 'BAD_IMAGE', 400);

  // WebP 块类型合法但起始码不对
  const brokenWebp = Buffer.from(webpLossy(100, 100));
  brokenWebp[23] = 0;
  expectErr(() => image.inspect(brokenWebp), 'BAD_IMAGE', 400);

  // 单边超 12000
  expectErr(() => image.inspect(png(13000, 100)), 'BAD_DIMENSIONS', 400);
  // 总像素超 6000 万
  expectErr(() => image.inspect(png(10000, 7000)), 'BAD_DIMENSIONS', 400);
});

test('inspect: 随机畸形输入只抛 ImageError，不出现未预期异常', () => {
  let seed = 20270102;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % 256;
  };
  const prefixes = [
    [],
    [0xff, 0xd8, 0xff],
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    Buffer.from('RIFFxxxxxxxxWEBP', 'latin1'),
  ];
  for (let i = 0; i < 300; i += 1) {
    const prefix = prefixes[i % prefixes.length];
    const len = (i % 48) + 1;
    const buf = Buffer.alloc(len);
    for (let j = 0; j < len; j += 1) buf[j] = rand();
    for (let j = 0; j < prefix.length && j < len; j += 1) buf[j] = prefix[j];
    try {
      const meta = image.inspect(buf);
      assert.ok(meta.width >= 1 && meta.height >= 1);
    } catch (err) {
      assert.ok(err instanceof image.ImageError, `畸形输入抛出了非 ImageError：${err && err.stack}`);
    }
  }
});

test('createStore.save: 落盘、哈希命名、同图去重，locate 做白名单校验', () => {
  const dir = makeTmpDir();
  try {
    const store = image.createStore({ dir, prefix: 'hero', keep: 8 });
    const buf = png(800, 600);
    const first = store.save(buf);
    assert.match(first.name, /^hero-[0-9a-f]{16}\.png$/);
    assert.equal(first.url, `/uploads/${first.name}`);
    assert.equal(first.width, 800);
    assert.equal(first.height, 600);
    assert.equal(first.bytes, buf.length);
    assert.equal(first.deduped, false);
    assert.deepEqual(fs.readFileSync(path.join(dir, first.name)), buf);

    const second = store.save(buf);
    assert.equal(second.name, first.name);
    assert.equal(second.deduped, true);

    const jpg = store.save(jpeg(1280, 720));
    assert.match(jpg.name, /^hero-[0-9a-f]{16}\.jpg$/);
    assert.equal(jpg.mime, 'image/jpeg');

    const located = store.locate(first.name);
    assert.equal(located.mime, 'image/png');
    assert.equal(located.file, path.join(dir, first.name));

    // 非法文件名、越界路径、错前缀、错扩展名、空值都返回 null
    assert.equal(store.locate('../' + first.name), null);
    assert.equal(store.locate('..\\' + first.name), null);
    assert.equal(store.locate(first.name.replace('.png', '.gif')), null);
    assert.equal(store.locate(first.name.replace('hero-', 'other-')), null);
    assert.equal(store.locate(first.name + '?x=1'), null);
    assert.equal(store.locate(''), null);
    assert.equal(store.locate(null), null);
    assert.equal(store.locate('hero-0000000000000000.png'), null);

    assert.equal(store.remove(first.name), true);
    assert.equal(store.locate(first.name), null);
    assert.equal(store.remove(first.name), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createStore.prune / save: 只清理本前缀旧图并保留最近 keep 张', () => {
  const dir = makeTmpDir();
  try {
    const store = image.createStore({ dir, prefix: 'hero', keep: 10 });
    const metas = [100, 200, 300, 400].map((w) => store.save(png(w, 100)));
    fs.writeFileSync(path.join(dir, 'other-deadbeef.png'), 'keep me');
    fs.writeFileSync(path.join(dir, '.hero-tmp.tmp'), 'keep me too');

    // 固定修改时间，让顺序确定：index 越大越新
    const base = Date.now() - 100000;
    metas.forEach((m, i) => {
      const t = new Date(base + i * 1000);
      fs.utimesSync(path.join(dir, m.name), t, t);
    });

    assert.equal(store.prune(2), 2);
    assert.equal(fs.existsSync(path.join(dir, metas[0].name)), false);
    assert.equal(fs.existsSync(path.join(dir, metas[1].name)), false);
    assert.equal(fs.existsSync(path.join(dir, metas[2].name)), true);
    assert.equal(fs.existsSync(path.join(dir, metas[3].name)), true);
    // 非本前缀文件不受影响
    assert.equal(fs.existsSync(path.join(dir, 'other-deadbeef.png')), true);
    assert.equal(fs.existsSync(path.join(dir, '.hero-tmp.tmp')), true);

    // save 自动按 keep 清理
    const small = image.createStore({ dir, prefix: 'hero', keep: 2 });
    const latest = small.save(png(500, 100));
    const left = fs.readdirSync(dir).filter((n) => small.nameRe.test(n));
    assert.equal(left.length, 2);
    assert.ok(left.includes(latest.name));

    // 不存在的目录 prune 直接返回 0，不抛错
    const ghost = image.createStore({ dir: path.join(dir, 'not-exists'), prefix: 'hero', keep: 2 });
    assert.equal(ghost.prune(), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createStore.save: 非法内容不落盘；目录不可写抛 SAVE_FAILED', () => {
  const dir = makeTmpDir();
  try {
    const store = image.createStore({ dir: path.join(dir, 'uploads'), keep: 4 });
    assert.throws(() => store.save(Buffer.from('not an image')), (err) => err.code === 'UNSUPPORTED_TYPE');
    assert.throws(() => store.save(null), (err) => err.code === 'EMPTY_UPLOAD');
    assert.equal(fs.existsSync(path.join(dir, 'uploads')), false);

    // 用一个普通文件占据上传目录路径，模拟目录无法创建 / 不可写
    const blocker = path.join(dir, 'blocker');
    fs.writeFileSync(blocker, 'x');
    const bad = image.createStore({ dir: blocker, prefix: 'hero', keep: 4 });
    assert.throws(() => bad.save(png(100, 100)), (err) => {
      assert.ok(err instanceof image.ImageError);
      assert.equal(err.code, 'SAVE_FAILED');
      assert.equal(err.status, 500);
      return true;
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- 浏览器端模块（纯计算函数） ----------

test('image-tools: checkImageUrl / previewSrc 地址校验与预览归一', () => {
  assert.equal(tools.checkImageUrl(''), '');
  assert.equal(tools.checkImageUrl('   '), '');
  assert.equal(tools.checkImageUrl('https://cdn.example.com/hero.jpg'), '');
  assert.equal(tools.checkImageUrl('/uploads/hero-1234567890abcdef.jpg'), '');
  assert.match(tools.checkImageUrl('ftp://example.com/a.jpg'), /http\(s\)/);
  assert.match(tools.checkImageUrl('hero image.jpg'), /不能包含空格/);
  assert.match(tools.checkImageUrl('https://example.com/' + 'a'.repeat(600)), /600/);

  assert.equal(tools.previewSrc(''), '');
  assert.equal(tools.previewSrc(null), '');
  assert.equal(tools.previewSrc('none'), '');
  assert.equal(tools.previewSrc('https://example.com/a.jpg'), 'https://example.com/a.jpg');
  assert.equal(tools.previewSrc('/uploads/a.jpg'), '/uploads/a.jpg');
  assert.equal(tools.previewSrc('uploads/a.jpg'), '/uploads/a.jpg');
});

test('image-tools: fitSize 等比缩放不放大，computeCrop 居中裁剪', () => {
  assert.deepEqual(tools.fitSize(3840, 2160, 1920, 1920), { width: 1920, height: 1080 });
  assert.deepEqual(tools.fitSize(1000, 500, 1920, 1920), { width: 1000, height: 500 });
  assert.deepEqual(tools.fitSize(500, 4000, 1920, 1920), { width: 240, height: 1920 });
  assert.deepEqual(tools.fitSize(0, 0, 1920, 1920), { width: 1, height: 1 });
  assert.deepEqual(tools.fitSize(100, 100, 1, 1), { width: 1, height: 1 });

  assert.deepEqual(tools.computeCrop(1920, 1080, 16 / 9), { sx: 0, sy: 0, sw: 1920, sh: 1080 });
  assert.deepEqual(tools.computeCrop(1000, 1000, 2), { sx: 0, sy: 250, sw: 1000, sh: 500 });
  assert.deepEqual(tools.computeCrop(1000, 1000, 0.5), { sx: 250, sy: 0, sw: 500, sh: 1000 });
  assert.deepEqual(tools.computeCrop(1000, 1000, 0), { sx: 0, sy: 0, sw: 1000, sh: 1000 });
  assert.deepEqual(tools.computeCrop(1000, 1000, 'bad'), { sx: 0, sy: 0, sw: 1000, sh: 1000 });
});

test('image-tools: validateFile 校验类型、空文件与体积上限', () => {
  assert.doesNotThrow(() => tools.validateFile({ type: 'image/png', name: 'a.png', size: 1024 }));
  assert.doesNotThrow(() => tools.validateFile({ type: '', name: 'photo.JPG', size: 1024 }));
  assert.doesNotThrow(() => tools.validateFile({ type: 'application/octet-stream', name: 'a.webp', size: 1024 }));
  assert.throws(() => tools.validateFile(null), /没有选择图片/);
  assert.throws(() => tools.validateFile({ type: 'image/gif', name: 'a.gif', size: 10 }), /只支持 JPG \/ PNG \/ WebP/);
  assert.throws(() => tools.validateFile({ type: 'image/png', name: 'a.png', size: 0 }), /为空/);
  assert.throws(
    () => tools.validateFile({ type: 'image/png', name: 'a.png', size: tools.MAX_INPUT_BYTES + 1 }),
    /太大/
  );
});

test('图片模块接线：前后端入口统一，页面脚本不再直接操作 Canvas / ObjectURL', () => {
  const root = path.join(__dirname, '..');
  const adminHtml = fs.readFileSync(path.join(root, 'public', 'admin.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(root, 'public', 'assets', 'js', 'admin.js'), 'utf8');
  const routesJs = fs.readFileSync(path.join(root, 'server', 'routes', 'friends.js'), 'utf8');

  const toolsIdx = adminHtml.indexOf('/assets/js/image-tools.js');
  const adminIdx = adminHtml.indexOf('/assets/js/admin.js');
  assert.ok(toolsIdx > 0 && adminIdx > 0, '页面应加载图片模块与后台脚本');
  assert.ok(toolsIdx < adminIdx, 'image-tools.js 必须在 admin.js 之前加载');
  assert.match(adminHtml, /image-tools\.js\?v=/);

  assert.ok(adminJs.includes('window.BeaconImage'), '后台脚本应通过 BeaconImage 处理图片');
  assert.ok(!adminJs.includes('compressWallBg'), '旧的压缩函数应已移除');
  assert.ok(!/canvas\.toBlob|URL\.createObjectURL/.test(adminJs), 'Canvas / ObjectURL 操作应收口到图片模块');

  assert.ok(routesJs.includes("require('../image')"));
  assert.ok(routesJs.includes('image.createStore'));
  assert.ok(!routesJs.includes('imageExtOf'));
  assert.ok(!routesJs.includes('pruneHeroUploads'));
  assert.ok(routesJs.includes("router.post('/api/admin/friends/wall/hero-bg', ...uploadHeroBg)"));
  assert.ok(routesJs.includes("router.post('/api/admin/moments/banner/bg', ...uploadHeroBg)"));
});
