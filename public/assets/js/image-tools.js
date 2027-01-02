'use strict';

/**
 * 浏览器端图片操作模块（上传前校验 / 解码 / 缩放裁剪 / 压缩编码）
 * 统一挂到 window.BeaconImage；后台所有本地图片上传都走这里，页面脚本不再直接操作 Canvas / ObjectURL。
 *
 * 纯计算函数（checkImageUrl / previewSrc / fitSize / computeCrop / validateFile）不依赖 DOM，
 * 在 Node 中可直接 require 做单元测试。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BeaconImage = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  const ACCEPT = ALLOWED_TYPES.join(',');
  const MAX_INPUT_BYTES = 20 * 1024 * 1024;
  const EXT_RE = /\.(jpe?g|png|webp)$/i;
  const LOAD_TIMEOUT_MS = 20000;
  const DEFAULT_OPTIONS = Object.freeze({
    maxWidth: 1920,
    maxHeight: 1920,
    quality: 0.86,
    type: 'image/jpeg',
    background: '#ffffff',
    aspect: 0, // > 0 时按该宽高比居中裁剪（宽 / 高）
  });

  /** 校验手动填写的图片地址：合法或留空返回 ''，否则返回错误文案 */
  function checkImageUrl(url) {
    const v = String(url == null ? '' : url).trim();
    if (!v) return '';
    if (/\s/.test(v) || !/^(https?:\/\/|\/)[^\s]+$/i.test(v)) {
      return '图片地址需以 http(s):// 或 / 开头，且不能包含空格';
    }
    if (v.length > 600) return '图片地址不能超过 600 个字符';
    return '';
  }

  /** 后台预览用地址：'' / 'none' 返回空，站内相对路径补前导 / */
  function previewSrc(value) {
    const v = String(value == null ? '' : value).trim();
    if (!v || v === 'none') return '';
    if (/^https?:\/\//i.test(v)) return v;
    return v.charAt(0) === '/' ? v : '/' + v;
  }

  function detectType(file) {
    const type = String((file && file.type) || '').toLowerCase();
    if (ALLOWED_TYPES.indexOf(type) >= 0) return type;
    const name = String((file && file.name) || '');
    // 某些系统选择文件时拿不到可靠 MIME，以扩展名兜底（最终仍由服务端按文件头校验）
    if (EXT_RE.test(name)) return 'image/jpeg';
    return '';
  }

  /** 上传前校验文件类型与体积；不通过直接抛带中文文案的 Error */
  function validateFile(file, options) {
    const maxBytes = Number(options && options.maxBytes) || MAX_INPUT_BYTES;
    if (!file || typeof file.size !== 'number') throw new Error('没有选择图片，请重新选择');
    if (!detectType(file)) throw new Error('只支持 JPG / PNG / WebP 图片');
    if (file.size <= 0) throw new Error('图片文件为空，请重新选择');
    if (file.size > maxBytes) {
      throw new Error('图片太大（超过 ' + Math.round(maxBytes / 1024 / 1024) + 'MB），请先压缩后再上传');
    }
  }

  /** 等比缩放到最大宽高以内，不放大；非法输入兜底为 1px */
  function fitSize(width, height, maxWidth, maxHeight) {
    const w = Math.max(1, Math.floor(Number(width) || 0));
    const h = Math.max(1, Math.floor(Number(height) || 0));
    const maxW = Math.max(1, Math.floor(Number(maxWidth) || w));
    const maxH = Math.max(1, Math.floor(Number(maxHeight) || h));
    const scale = Math.min(1, maxW / w, maxH / h);
    return {
      width: Math.max(1, Math.round(w * scale)),
      height: Math.max(1, Math.round(h * scale)),
    };
  }

  /** 按目标宽高比计算居中裁剪的源矩形；aspect 非法时返回整图 */
  function computeCrop(width, height, aspect) {
    const w = Math.max(1, Math.floor(Number(width) || 0));
    const h = Math.max(1, Math.floor(Number(height) || 0));
    const a = Number(aspect);
    if (!Number.isFinite(a) || a <= 0) return { sx: 0, sy: 0, sw: w, sh: h };
    if (w / h > a) {
      const sw = Math.max(1, Math.round(h * a));
      return { sx: Math.floor((w - sw) / 2), sy: 0, sw, sh: h };
    }
    const sh = Math.max(1, Math.round(w / a));
    return { sx: 0, sy: Math.floor((h - sh) / 2), sw: w, sh };
  }

  /** 加载本地图片文件；resolve { img, release }，release 负责回收 ObjectURL */
  function loadImage(file) {
    return new Promise((resolve, reject) => {
      if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof Image === 'undefined') {
        reject(new Error('当前环境不支持图片处理'));
        return;
      }
      let objectUrl = '';
      let timer = 0;
      const img = new Image();
      const cleanup = (err) => {
        if (timer) {
          clearTimeout(timer);
          timer = 0;
        }
        img.onload = null;
        img.onerror = null;
        if (err) {
          if (objectUrl && URL.revokeObjectURL) URL.revokeObjectURL(objectUrl);
          reject(err);
          return;
        }
        resolve({
          img,
          release() {
            if (objectUrl && URL.revokeObjectURL) URL.revokeObjectURL(objectUrl);
            objectUrl = '';
          },
        });
      };
      timer = setTimeout(() => cleanup(new Error('读取图片超时，请换一张小一点的图片再试')), LOAD_TIMEOUT_MS);
      img.onload = () => {
        if (!img.naturalWidth || !img.naturalHeight) {
          cleanup(new Error('无法读取这张图片，请换一张试试'));
          return;
        }
        cleanup(null);
      };
      img.onerror = () => cleanup(new Error('无法读取这张图片，请换一张试试'));
      try {
        objectUrl = URL.createObjectURL(file);
        img.src = objectUrl;
      } catch {
        cleanup(new Error('无法读取这张图片，请换一张试试'));
      }
    });
  }

  /** Canvas → Blob，统一处理 toBlob 为空与异常 */
  function encodeCanvas(canvas, type, quality) {
    return new Promise((resolve, reject) => {
      if (!canvas || typeof canvas.toBlob !== 'function') {
        reject(new Error('当前浏览器不支持图片导出，请更换浏览器后重试'));
        return;
      }
      try {
        canvas.toBlob(
          (blob) => {
            if (blob && blob.size > 0) resolve(blob);
            else reject(new Error('图片处理失败，请换一张试试'));
          },
          type,
          quality
        );
      } catch {
        reject(new Error('图片处理失败，请换一张试试'));
      }
    });
  }

  /**
   * 缩放 / 裁剪 / 压缩一张本地图片
   * @param {File|Blob} file
   * @param {{ maxWidth?: number, maxHeight?: number, quality?: number, type?: string, background?: string, aspect?: number, maxBytes?: number }} [options]
   * @returns {Promise<{ blob: Blob, width: number, height: number, originalWidth: number, originalHeight: number, bytes: number }>}
   */
  async function compress(file, options) {
    const opts = Object.assign({}, DEFAULT_OPTIONS, options || {});
    validateFile(file, opts);
    const loaded = await loadImage(file);
    try {
      const img = loaded.img;
      const crop = computeCrop(img.naturalWidth, img.naturalHeight, opts.aspect);
      const size = fitSize(crop.sw, crop.sh, opts.maxWidth, opts.maxHeight);
      const canvas = document.createElement('canvas');
      canvas.width = size.width;
      canvas.height = size.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('当前浏览器不支持图片处理');
      if (opts.background) {
        ctx.fillStyle = opts.background;
        ctx.fillRect(0, 0, size.width, size.height);
      }
      ctx.imageSmoothingEnabled = true;
      if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, size.width, size.height);
      const type = ALLOWED_TYPES.indexOf(opts.type) >= 0 ? opts.type : 'image/jpeg';
      const quality = Math.min(1, Math.max(0.1, Number(opts.quality) || DEFAULT_OPTIONS.quality));
      const blob = await encodeCanvas(canvas, type, quality);
      return {
        blob,
        width: size.width,
        height: size.height,
        originalWidth: img.naturalWidth,
        originalHeight: img.naturalHeight,
        bytes: blob.size,
      };
    } finally {
      loaded.release();
    }
  }

  return {
    ALLOWED_TYPES,
    ACCEPT,
    MAX_INPUT_BYTES,
    DEFAULT_OPTIONS,
    checkImageUrl,
    previewSrc,
    validateFile,
    fitSize,
    computeCrop,
    compress,
  };
});
