'use strict';

/**
 * 纯文本 / HTML 小工具（无网络、无状态），供 feed 解析与封面解析复用。
 */

const ENTITY_MAP = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
};

function decodeEntities(text) {
  return String(text).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (all, code) => {
    if (code[0] === '#') {
      const isHex = code[1] === 'x' || code[1] === 'X';
      const num = parseInt(code.slice(isHex ? 2 : 1), isHex ? 16 : 10);
      if (Number.isFinite(num) && num > 0 && num < 0x110000) {
        try {
          return String.fromCodePoint(num);
        } catch {
          return all;
        }
      }
      return all;
    }
    return Object.prototype.hasOwnProperty.call(ENTITY_MAP, code.toLowerCase())
      ? ENTITY_MAP[code.toLowerCase()]
      : all;
  });
}

function stripCdata(text) {
  return String(text).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}

function stripTags(text) {
  return String(text)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ');
}

/** 把一段 HTML / feed 文本清成单行纯文本；顺序很重要：先剥标签，再解码实体，再剥一次 */
function cleanText(raw) {
  const stripped = stripTags(stripCdata(raw));
  const decoded = decodeEntities(stripped);
  return decodeEntities(stripTags(decoded))
    .replace(/\s+/g, ' ')
    .trim();
}

/** 相对地址转绝对地址；非法地址返回 '' */
function absolutize(raw, baseUrl) {
  const value = decodeEntities(String(raw || '').trim());
  if (!value) return '';
  try {
    return new URL(value, baseUrl).toString();
  } catch {
    return '';
  }
}

module.exports = {
  ENTITY_MAP,
  decodeEntities,
  stripCdata,
  stripTags,
  cleanText,
  absolutize,
};
