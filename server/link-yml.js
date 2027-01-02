'use strict';

/**
 * 轻量 link.yml 解析器（不引入第三方 YAML 依赖）
 *
 * 支持 Hexo / Butterfly 等主题常见的友链写法：
 *   - class_name: 推荐博客
 *     class_desc: 值得推荐的博客
 *     link_list:
 *       - name: 张三
 *         link: https://example.com
 *         avatar: https://example.com/avatar.png
 *         descr: 一句话简介
 * 同时兼容扁平列表（每项直接带 name/link/avatar/descr）、按分组做顶层键的映射，
 * 以及内容本身就是 JSON 的情况。
 *
 * 只实现友链文件用得到的 YAML 子集：块状映射、块状列表、引号字符串、注释、
 * 文档分隔符与 | / > 块文本；复杂语法（锚点、多文档、流式映射）不保证支持。
 */

const MAX_DEPTH = 24;

function stripComment(content) {
  let quote = '';
  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (quote) {
      if (quote === '"' && ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) {
        if (quote === "'" && content[i + 1] === "'") {
          i++;
          continue;
        }
        quote = '';
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#' && (i === 0 || content[i - 1] === ' ' || content[i - 1] === '\t')) {
      return content.slice(0, i).trimEnd();
    }
  }
  return content;
}

function parseScalar(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.length >= 2 && s[0] === "'" && s[s.length - 1] === "'") {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s === 'null' || s === '~' || s === 'Null' || s === 'NULL') return null;
  if (s === 'true' || s === 'True' || s === 'TRUE') return true;
  if (s === 'false' || s === 'False' || s === 'FALSE') return false;
  if ((s[0] === '[' && s[s.length - 1] === ']') || (s[0] === '{' && s[s.length - 1] === '}')) {
    try {
      return JSON.parse(s);
    } catch {
      /* 保持原字符串 */
    }
  }
  return s;
}

/** 在引号之外找第一个「后面跟空格或行尾」的冒号，拆成 key / value */
function splitKeyValue(text) {
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (quote === '"' && ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) {
        if (quote === "'" && text[i + 1] === "'") {
          i++;
          continue;
        }
        quote = '';
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ':' && (i === text.length - 1 || text[i + 1] === ' ' || text[i + 1] === '\t')) {
      const rawKey = text.slice(0, i).trim();
      if (!rawKey) return null;
      let key = rawKey;
      if (
        rawKey.length >= 2 &&
        ((rawKey[0] === '"' && rawKey[rawKey.length - 1] === '"') ||
          (rawKey[0] === "'" && rawKey[rawKey.length - 1] === "'"))
      ) {
        key = String(parseScalar(rawKey));
      }
      return { key, value: text.slice(i + 1).trim() };
    }
  }
  return null;
}

function tokenize(text) {
  const out = [];
  const rawLines = String(text == null ? '' : text)
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/);
  for (let n = 0; n < rawLines.length; n++) {
    const line = rawLines[n].replace(/^[ \t]+/, (ws) => ws.replace(/\t/g, '  '));
    const m = line.match(/^( *)(.*)$/);
    const indent = m[1].length;
    const content = stripComment(m[2]).trim();
    if (!content) continue;
    if (/^(---|\.\.\.)$/.test(content)) continue;
    if (content === '-' || content.startsWith('- ')) {
      const rest = content.slice(1).trim();
      // 「- key: value」拆成「-」+ 映射行，交给统一的映射解析；
      // 映射行缩进按「短横线 + 实际空格数」计算，保证后续同列字段（-   name: /     link:）能对齐
      if (rest && splitKeyValue(rest)) {
        const afterDash = content.slice(1);
        const lead = afterDash.length - afterDash.replace(/^ +/, '').length;
        out.push({ indent, content: '-', line: n + 1 });
        out.push({ indent: indent + 1 + lead, content: rest, line: n + 1 });
        continue;
      }
    }
    out.push({ indent, content, line: n + 1 });
  }
  return out;
}

function parseBlock(lines, i, indent, depth) {
  if (depth > MAX_DEPTH) throw new Error('YAML 嵌套层级过深，无法解析');
  if (i >= lines.length) return { value: null, next: i };
  const first = lines[i];
  if (first.indent < indent) return { value: null, next: i };
  if (first.content === '-' || first.content.startsWith('- ')) {
    return parseList(lines, i, first.indent, depth);
  }
  const kv = splitKeyValue(first.content);
  if (!kv) return { value: parseScalar(first.content), next: i + 1 };
  return parseMap(lines, i, first.indent, depth);
}

function parseList(lines, i, indent, depth) {
  const arr = [];
  while (i < lines.length) {
    const L = lines[i];
    if (L.indent !== indent || !(L.content === '-' || L.content.startsWith('- '))) break;
    if (L.content !== '-') {
      const rest = L.content.slice(1).trim();
      const kv = splitKeyValue(rest);
      if (kv) {
        // 兜底：未拆分的「- key: value」按单项映射处理，后续更深缩进的键并入同一项
        const obj = Object.create(null);
        if (kv.key !== '__proto__' && kv.key !== 'prototype' && kv.key !== 'constructor') {
          obj[kv.key] = kv.value === '' ? null : parseScalar(kv.value);
        }
        i += 1; // 必须先推进行号，避免异常行导致死循环
        if (i < lines.length && lines[i].indent > indent) {
          const r = parseMap(lines, i, lines[i].indent, depth + 1);
          if (r.value && typeof r.value === 'object') Object.assign(obj, r.value);
          i = r.next;
        }
        arr.push(obj);
      } else {
        arr.push(parseScalar(rest));
        i += 1;
      }
      continue;
    }
    i++;
    if (i < lines.length && lines[i].indent > indent) {
      const r = parseBlock(lines, i, lines[i].indent, depth + 1);
      arr.push(r.value);
      i = r.next;
    } else {
      arr.push(null);
    }
  }
  return { value: arr, next: i };
}

function parseMap(lines, i, indent, depth) {
  const obj = Object.create(null);
  while (i < lines.length) {
    const L = lines[i];
    if (L.indent < indent) break;
    if (L.indent > indent) throw new Error(`第 ${L.line} 行缩进不一致，无法解析`);
    if (L.content === '-' || L.content.startsWith('- ')) break;
    const kv = splitKeyValue(L.content);
    if (!kv) throw new Error(`第 ${L.line} 行格式不正确（应为「键: 值」）`);
    i++;
    let val;
    if (kv.value === '') {
      if (i < lines.length && lines[i].indent > indent) {
        const r = parseBlock(lines, i, lines[i].indent, depth + 1);
        val = r.value;
        i = r.next;
      } else {
        val = null;
      }
    } else if (/^[|>][+-]?$/.test(kv.value)) {
      const parts = [];
      while (i < lines.length && lines[i].indent > indent) {
        parts.push(lines[i].content);
        i++;
      }
      val = kv.value[0] === '>' ? parts.join(' ') : parts.join('\n');
    } else {
      val = parseScalar(kv.value);
    }
    if (kv.key !== '__proto__' && kv.key !== 'prototype' && kv.key !== 'constructor') {
      obj[kv.key] = val;
    }
  }
  return { value: obj, next: i };
}

// ---------- 把解析结果归一成扁平友链列表 ----------

function asText(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

function pick(obj, keys) {
  for (const k of keys) {
    const v = obj[k];
    if (v == null || typeof v === 'object') continue;
    const s = asText(v);
    if (s) return s;
  }
  return '';
}

function listOf(item) {
  if (Array.isArray(item.link_list)) return item.link_list;
  if (Array.isArray(item.links)) return item.links;
  if (Array.isArray(item.list)) return item.list;
  return null;
}

function pushLink(item, group, out) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return;
  const url = pick(item, ['link', 'url', 'href', 'site', 'website']);
  if (!url) return;
  out.push({
    name: pick(item, ['name', 'title', 'nickname']),
    url,
    avatar: pick(item, ['avatar', 'img', 'logo', 'icon', 'picture']),
    desc: pick(item, ['descr', 'desc', 'description', 'intro', 'note']),
    group: pick(item, ['group', 'group_name', 'class_name', 'category']) || group || '',
    siteshot: pick(item, ['siteshot', 'screenshot', 'shot', 'cover']),
    tag: pick(item, ['type', 'tag', 'label']),
    color: pick(item, ['color', 'brand', 'theme_color']),
  });
}

function collect(root, out) {
  if (Array.isArray(root)) {
    for (const item of root) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const list = listOf(item);
      if (list) {
        const group = pick(item, ['class_name', 'group_name', 'group', 'name', 'title']);
        for (const l of list) pushLink(l, group, out);
      } else {
        pushLink(item, '', out);
      }
    }
    return;
  }
  if (!root || typeof root !== 'object') return;

  if (Array.isArray(root.link_list)) {
    const group = pick(root, ['class_name', 'group_name', 'group', 'name', 'title']);
    for (const l of root.link_list) pushLink(l, group, out);
    return;
  }
  if (Array.isArray(root.links)) {
    for (const l of root.links) pushLink(l, pick(root, ['class_name', 'group']), out);
    return;
  }
  if (pick(root, ['link', 'url', 'href'])) {
    pushLink(root, '', out);
    return;
  }
  // { 分组名: [ { name, link, ... } ] } 或 { 分组名: { link_list: [...] } }
  for (const key of Object.keys(root)) {
    const v = root[key];
    if (Array.isArray(v)) {
      for (const item of v) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const list = listOf(item);
        if (list) {
          const group = pick(item, ['class_name', 'group_name', 'group', 'name', 'title']) || key;
          for (const l of list) pushLink(l, group, out);
        } else {
          pushLink(item, key, out);
        }
      }
    } else if (v && typeof v === 'object') {
      if (Array.isArray(v.link_list)) {
        for (const l of v.link_list) pushLink(l, key, out);
      } else {
        pushLink(v, key, out);
      }
    }
  }
}

/**
 * 解析 link.yml 文本，返回统一结构的友链数组：
 * [{ name, url, avatar, desc, group, siteshot, tag, color }]
 * 后三个字段对应主流主题的扩展项（Butterfly 的 siteshot / type、Solitude 的 tag / color 等）。
 */
function parseLinkYml(text) {
  const src = String(text == null ? '' : text).replace(/^\uFEFF/, '');
  const trimmed = src.trim();
  if (!trimmed) throw new Error('内容为空，请粘贴 link.yml 内容或选择文件');

  let data;
  if (trimmed[0] === '[' || trimmed[0] === '{') {
    try {
      data = JSON.parse(trimmed);
    } catch {
      /* 不是合法 JSON，按 YAML 继续解析 */
    }
  }
  if (data === undefined) {
    const lines = tokenize(src);
    if (!lines.length) throw new Error('没有解析到有效内容，请检查 link.yml 格式');
    data = parseBlock(lines, 0, lines[0].indent, 0).value;
  }

  const out = [];
  collect(data, out);
  return out;
}

module.exports = { parseLinkYml };
