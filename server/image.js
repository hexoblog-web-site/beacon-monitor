'use strict';

/**
 * 图片上传与存储模块（服务端唯一图片操作入口）
 *
 * 职责：
 *  1. 识别与校验：按文件头（魔数）识别 JPG / PNG / WebP，解析真实宽高，
 *     拦截空内容、体积超限、格式不符、文件损坏与超大尺寸（防解压炸弹）
 *  2. 安全落盘：内容哈希命名、临时文件 + 原子重命名、同图去重、按前缀滚动清理旧图
 *  3. 安全读取：文件名白名单 + 目录越界校验 + Content-Type 映射
 *
 * 设计约定：
 *  - 零第三方图片库依赖，所有二进制解析都做边界检查，任何输入都不会抛非预期异常
 *  - 业务错误统一抛 ImageError（带 status / code），路由层直接映射为 JSON 响应
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const MAX_DIMENSION = 12000;
const MAX_PIXELS = 60 * 1000 * 1000;

const FORMATS = Object.freeze({
  jpg: Object.freeze({ ext: 'jpg', mime: 'image/jpeg' }),
  png: Object.freeze({ ext: 'png', mime: 'image/png' }),
  webp: Object.freeze({ ext: 'webp', mime: 'image/webp' }),
});

class ImageError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'ImageError';
    this.code = code;
    this.status = status;
  }
}

/** 按文件头识别图片格式：返回 'jpg' | 'png' | 'webp' | ''（不信任扩展名与 Content-Type） */
function sniffType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return '';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'png';
  }
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return '';
}

function pngSize(buf) {
  if (buf.length < 24) return null;
  // 首个数据块必须是 IHDR（长度 13），宽高为大端 32 位
  if (buf.readUInt32BE(8) !== 13 || buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

function jpegSize(buf) {
  let off = 2; // 跳过 SOI
  for (let guard = 0; guard < 2048 && off + 1 < buf.length; guard += 1) {
    if (buf[off] !== 0xff) return null;
    while (off < buf.length && buf[off] === 0xff) off += 1; // 跳过填充字节
    if (off >= buf.length) return null;
    const marker = buf[off];
    off += 1;
    // 无长度字段的独立标记
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd8) continue;
    // SOS 之后是熵编码数据，SOF 必须在 SOS 之前出现
    if (marker === 0xd9 || marker === 0xda) return null;
    if (off + 2 > buf.length) return null;
    const segLen = buf.readUInt16BE(off);
    if (segLen < 2 || off + segLen > buf.length) return null;
    if (JPEG_SOF_MARKERS.has(marker)) {
      if (segLen < 7) return null;
      return { width: buf.readUInt16BE(off + 5), height: buf.readUInt16BE(off + 3) };
    }
    off += segLen;
  }
  return null;
}

function webpSize(buf) {
  if (buf.length < 25) return null;
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8 ') {
    if (buf.length < 30) return null;
    if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
    return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    if (buf[20] !== 0x2f) return null;
    const bits = buf.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8X') {
    if (buf.length < 30) return null;
    const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    return { width, height };
  }
  return null;
}

/** 解析真实宽高：无法解析返回 null（调用方按“图片损坏”处理） */
function readSize(buf, type) {
  if (!Buffer.isBuffer(buf)) return null;
  try {
    if (type === 'png') return pngSize(buf);
    if (type === 'jpg') return jpegSize(buf);
    if (type === 'webp') return webpSize(buf);
  } catch {
    return null;
  }
  return null;
}

/** 校验上传内容：通过返回标准化元数据，不通过抛 ImageError */
function inspect(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    throw new ImageError('EMPTY_UPLOAD', '请上传 JPG / PNG / WebP 图片');
  }
  if (buf.length > MAX_UPLOAD_BYTES) {
    throw new ImageError('TOO_LARGE', '图片不能超过 8MB，请压缩后再试', 413);
  }
  const type = sniffType(buf);
  if (!type) throw new ImageError('UNSUPPORTED_TYPE', '只支持 JPG / PNG / WebP 图片');
  const size = readSize(buf, type);
  if (!size || !size.width || !size.height) {
    throw new ImageError('BAD_IMAGE', '图片文件不完整或已损坏，请换一张图片');
  }
  if (size.width > MAX_DIMENSION || size.height > MAX_DIMENSION || size.width * size.height > MAX_PIXELS) {
    throw new ImageError('BAD_DIMENSIONS', '图片尺寸过大（单边不超过 12000 像素、总像素不超过 6000 万），请先缩小后再上传');
  }
  const format = FORMATS[type];
  return { type, ext: format.ext, mime: format.mime, width: size.width, height: size.height, bytes: buf.length };
}

function escapeRe(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function safeUnlink(file) {
  try {
    fs.unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

function touch(file) {
  try {
    const now = new Date();
    fs.utimesSync(file, now, now);
  } catch {
    /* 忽略时间更新失败 */
  }
}

/**
 * 创建上传目录的存储实例。
 * @param {{ dir: string, prefix?: string, keep?: number }} options
 *   dir    上传目录（通常为 DATA_DIR/uploads）
 *   prefix 文件名前缀，默认 hero（兼容历史文件 hero-<hash>.<ext>）
 *   keep   保留最近多少张历史图片，默认 8
 */
function createStore(options = {}) {
  if (!options || !options.dir) throw new Error('createStore 需要指定 dir');
  const dir = path.resolve(String(options.dir));
  const prefix = String(options.prefix || 'hero').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'hero';
  const keep = Math.max(1, Math.floor(Number(options.keep)) || 8);
  const exts = Object.keys(FORMATS).join('|');
  const nameRe = new RegExp(`^${escapeRe(prefix)}-[0-9a-f]{8,32}\\.(${exts})$`);

  /** 只清理本前缀的历史图片，保留最近的 limit 张；返回删除数量 */
  function prune(limit = keep) {
    let files;
    try {
      files = fs.readdirSync(dir).filter((name) => nameRe.test(name));
    } catch {
      return 0;
    }
    const max = Math.max(1, Math.floor(Number(limit)) || keep);
    if (files.length <= max) return 0;
    const mtimes = new Map();
    for (const name of files) {
      try {
        mtimes.set(name, fs.statSync(path.join(dir, name)).mtimeMs);
      } catch {
        mtimes.set(name, 0);
      }
    }
    files.sort((a, b) => mtimes.get(b) - mtimes.get(a) || (a < b ? 1 : a > b ? -1 : 0));
    let removed = 0;
    for (const name of files.slice(max)) {
      if (safeUnlink(path.join(dir, name))) removed += 1;
    }
    return removed;
  }

  /** 校验并保存图片：返回 { url, name, bytes, width, height, ext, mime, deduped } */
  function save(buf) {
    const meta = inspect(buf);
    const digest = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
    const name = `${prefix}-${digest}.${meta.ext}`;
    const file = path.join(dir, name);
    let deduped = false;
    try {
      fs.mkdirSync(dir, { recursive: true });
      let exists = false;
      try {
        exists = fs.statSync(file).isFile();
      } catch {
        exists = false;
      }
      if (exists) {
        touch(file);
        deduped = true;
      } else {
        const tmp = path.join(dir, `.${name}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
        try {
          fs.writeFileSync(tmp, buf);
          try {
            fs.renameSync(tmp, file);
          } catch (err) {
            // 并发上传同一张图时另一请求可能已先落盘，按去重处理
            let landed = false;
            try {
              landed = fs.existsSync(file);
            } catch {
              landed = false;
            }
            if (!landed) throw err;
            touch(file);
            deduped = true;
          }
        } finally {
          if (fs.existsSync(tmp)) safeUnlink(tmp);
        }
      }
    } catch (err) {
      if (err instanceof ImageError) throw err;
      throw new ImageError('SAVE_FAILED', '保存图片失败：' + ((err && err.message) || '未知错误'), 500);
    }
    prune(keep);
    return { ...meta, name, url: `/uploads/${name}`, deduped };
  }

  /** 把请求里的文件名解析为可发送的本地文件；非法名 / 越界 / 不存在返回 null */
  function locate(name) {
    const n = String(name == null ? '' : name);
    if (!nameRe.test(n)) return null;
    const file = path.join(dir, n);
    const rel = path.relative(dir, file);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      return null;
    }
    if (!stat.isFile()) return null;
    const ext = path.extname(n).slice(1).toLowerCase();
    const format = FORMATS[ext];
    if (!format) return null;
    return { file, name: n, mime: format.mime };
  }

  /** 删除单张已上传图片（白名单校验，失败不抛错） */
  function remove(name) {
    const hit = locate(name);
    if (!hit) return false;
    return safeUnlink(hit.file);
  }

  return { dir, prefix, keep, nameRe, save, prune, locate, remove };
}

module.exports = {
  ImageError,
  MAX_UPLOAD_BYTES,
  MAX_DIMENSION,
  MAX_PIXELS,
  FORMATS,
  sniffType,
  readSize,
  inspect,
  createStore,
};
