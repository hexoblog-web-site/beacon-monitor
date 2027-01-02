/*!
 * Beacon 友链申请 0.7.0 — 在博客里嵌一个申请表单
 *
 * 两种用法，二选一：
 *   1) 嵌进现有页面：<div data-friend-apply></div>  然后，e.js 会自动加载本文件
 *   2) 直接用托管页：https://你的监控域名/apply
 *
 * 可选参数（写在容器上）：
 *   data-title="申请友链"          表单标题，留空则不显示
 *   data-note="先加我，再加你"      标题下面的一行说明
 *   data-required-email            强制要求填邮箱
 * 网址栏填域名（或粘贴链接）后会自动检索站点信息（名称 / 头像 / RSS / 简介）并填表：
 * 输入停顿约 0.9 秒、失焦、回车，或点「自动检索」都会触发；用户自己填过的字段不覆盖。
 * 提交时的字段规则：网址、名称、头像必填；RSS、简介、邮箱选填，留空直接忽略（不随请求提交）。
 * 样式全部带 bma- 前缀，颜色跟随主题，不污染博客样式
 */
(function () {
  'use strict';

  if (window.BeaconApply) return;

  var script =
    document.currentScript ||
    (function () {
      var all = document.getElementsByTagName('script');
      for (var i = all.length - 1; i >= 0; i -= 1) {
        if (/\/e\/apply\.js(\?|$)/.test(all[i].src)) return all[i];
      }
      return null;
    })();

  var DATA = script && script.getAttribute('data-server');
  var SERVER = DATA
    ? DATA.replace(/\/+$/, '')
    : script && script.src
      ? new URL(script.src).origin
      : location.origin;

  var TARGET = (script && script.getAttribute('data-target')) || '[data-friend-apply],[data-friendlink-apply]';

  var FIELDS = [
    {
      name: 'url',
      label: '网址',
      placeholder: '填域名即可，如 example.com',
      type: 'text',
      maxlength: 200,
      required: true,
    },
    {
      name: 'name',
      label: '名称',
      placeholder: '网站名称',
      maxlength: 40,
      required: true,
    },
    {
      name: 'avatar',
      label: '头像',
      placeholder: '头像 / Logo 地址（自动检索会带出）',
      maxlength: 300,
      required: true,
    },
    {
      name: 'rss',
      label: 'RSS',
      placeholder: 'RSS 地址',
      maxlength: 300,
    },
    {
      name: 'desc',
      label: '简介',
      placeholder: '一句话介绍',
      maxlength: 120,
    },
    {
      name: 'email',
      label: '邮箱',
      placeholder: '接收审核结果，不填也能提交',
      type: 'email',
      maxlength: 120,
    },
  ];

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // ---------- 粘贴文本自动识别 ----------

  var KEY_ALIASES = {
    name: ['名称', '站点名称', '网站名称', '站名', 'name', 'title', 'sitename'],
    url: ['网址', '站点地址', '网站地址', '地址', '链接', 'url', 'link', 'site', 'website', 'href'],
    avatar: ['头像', '站点头像', '头像地址', '头像/logo', 'logo', 'avatar', 'icon'],
    rss: ['rss', 'rss地址', '订阅', '订阅地址', 'feed', 'feedurl'],
    desc: ['简介', '站点简介', '描述', '一句话介绍', '一句话简介', 'desc', 'description', 'descr', 'bio', 'intro'],
    email: ['邮箱', '电子邮箱', 'email', 'mail', 'e-mail'],
  };

  var ALIAS_MAP = {};
  Object.keys(KEY_ALIASES).forEach(function (key) {
    KEY_ALIASES[key].forEach(function (alias) {
      ALIAS_MAP[alias.toLowerCase()] = key;
    });
  });

  function normalizeKey(raw) {
    var k = String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/[\s*_\-]+/g, '');
    return ALIAS_MAP[k] || '';
  }

  function stripWrapping(v) {
    return String(v == null ? '' : v)
      .trim()
      .replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, '')
      .trim();
  }

  function cleanUrlValue(v) {
    var s = stripWrapping(v).replace(/[，。；;、]+$/g, '');
    var md = s.match(/^\[[^\]]*\]\((https?:\/\/[^)\s]+)\)$/i) || s.match(/\((https?:\/\/[^)\s]+)\)/i);
    if (md) s = md[1];
    if (/^https?:\/\/\S+$/i.test(s)) return s;
    return '';
  }

  /** 裸域名自动补 https://，其余原样返回 */
  function normalizeUrlText(v) {
    var s = String(v == null ? '' : v).trim();
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) return s;
    if (/^[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:[/?#].*)?$/i.test(s)) return 'https://' + s;
    return s;
  }

  /** 网址栏的值是否像一个可检索的站点域名；返回补全协议后的地址，否则返回空串 */
  function domainLookupUrl(raw) {
    var s = normalizeUrlText(String(raw == null ? '' : raw).trim()).replace(/\s+/g, '');
    if (!/^https?:\/\//i.test(s)) return '';
    var u;
    try {
      u = new URL(s);
    } catch (e) {
      return '';
    }
    if (!u.hostname) return '';
    var host = u.hostname;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return s;
    if (host.indexOf('.') === -1) return '';
    var tld = host.split('.').pop();
    if (!/^[a-z]{2,}$/i.test(tld) && !/^xn--[a-z0-9-]+$/i.test(tld)) return '';
    return s;
  }

  function parsePaste(raw) {
    var out = {};
    var text = String(raw == null ? '' : raw).replace(/\r\n?/g, '\n').trim();
    if (!text) return out;

    // JSON 贴入
    if (/^[\[{]/.test(text)) {
      try {
        var parsed = JSON.parse(text);
        var obj = Array.isArray(parsed) ? parsed[0] : parsed;
        if (obj && typeof obj === 'object') {
          var jsonGot = false;
          ['name', 'url', 'link', 'avatar', 'rss', 'desc', 'descr', 'description', 'email'].forEach(function (k) {
            var target = k === 'link' ? 'url' : k === 'descr' || k === 'description' ? 'desc' : k;
            if (obj[k] == null || out[target]) return;
            if (target === 'url' || target === 'avatar' || target === 'rss') {
              var clean = cleanUrlValue(obj[k]);
              if (clean) {
                out[target] = clean;
                jsonGot = true;
              }
            } else if (String(obj[k]).trim()) {
              out[target] = String(obj[k]).trim();
              jsonGot = true;
            }
          });
          if (jsonGot) return out;
        }
      } catch (err) {
        /* 不是 JSON，继续按行解析 */
      }
    }

    var lines = text.split('\n');
    for (var i = 0; i < lines.length; i += 1) {
      var line = lines[i].trim();
      if (!line) continue;
      line = line.replace(/^[-*•·]\s*/, '').replace(/\*\*|__/g, '').trim();
      if (!line) continue;

      // Markdown 链接：[名称](https://...)
      var mdOnly = line.match(/^\[([^\]]{1,80})\]\((https?:\/\/[^)\s]+)\)$/i);
      if (mdOnly) {
        if (!out.name) out.name = mdOnly[1].trim();
        if (!out.url) out.url = mdOnly[2];
        continue;
      }

      var m = line.match(/^([^:：]{1,24})\s*[:：]\s*(.*)$/);
      if (m) {
        var key = normalizeKey(m[1]);
        if (key && m[2] != null) {
          var rawVal = m[2].trim();
          if (!rawVal) continue;
          if (key === 'url' || key === 'avatar' || key === 'rss') {
            var u = cleanUrlValue(rawVal);
            if (u && !out[key]) out[key] = u;
            continue;
          }
          if (key === 'name') {
            var mdName = rawVal.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/i);
            if (mdName) {
              if (!out.name) out.name = mdName[1].trim();
              if (!out.url) out.url = mdName[2];
            } else if (!out.name) {
              out.name = stripWrapping(rawVal);
            }
            continue;
          }
          if (key === 'email') {
            var em = stripWrapping(rawVal);
            if (em && !out.email) out.email = em;
            continue;
          }
          if (key === 'desc') {
            if (!out.desc) out.desc = stripWrapping(rawVal);
            continue;
          }
        }
      }

      // 独立一行 URL
      if (/^https?:\/\/\S+$/i.test(line)) {
        if (!out.url) out.url = line;
      }
    }
    return out;
  }

  function injectStyle() {
    if (document.getElementById('beacon-apply-style')) return;
    var css =
      '.bma{max-width:100%;font-size:14px;line-height:1.6;color:inherit}' +
      '.bma-title{margin:0 0 6px;font-size:20px;font-weight:700;line-height:1.45;color:var(--text-heading,inherit)}' +
      '.bma-note{margin:0 0 20px;font-size:13px;line-height:1.7;color:var(--text-muted,rgba(128,128,128,.85))}' +
      '.bma-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:14px 16px;margin-bottom:16px}' +
      '.bma-row{display:block;margin:0;min-width:0}' +
      '.bma-row label{display:block;margin:0 0 6px;font-size:12.5px;font-weight:600;line-height:1.5;' +
      'color:var(--text-heading,var(--text,#16202c))}' +
      '.bma-row label b{display:none}' +
      '.bma-req{color:#dc2626;margin-left:3px;font-weight:700}' +
      '.bma-opt{margin-left:6px;font-size:11.5px;font-weight:400;color:var(--text-muted,rgba(128,128,128,.7))}' +
      '.bma-legend{margin:-6px 0 14px;font-size:12px;line-height:1.6;color:var(--text-muted,rgba(128,128,128,.85))}' +
      '.bma-field{min-width:0}' +
      '.bma-row input{width:100%;box-sizing:border-box;height:42px;' +
      'padding:9px 13px;border-radius:10px;border:1px solid var(--line,rgba(128,128,128,.24));' +
      'background:var(--bg-subtle,rgba(128,128,128,.05));color:inherit;font:inherit;font-size:13.5px;outline:none;' +
      'transition:border-color .18s,box-shadow .18s,background .18s}' +
      '.bma-row input:focus{border-color:var(--brand,#18a999);' +
      'box-shadow:0 0 0 3px color-mix(in srgb,var(--brand,#18a999) 16%,transparent);' +
      'background:var(--bg-card,#fff)}' +
      '.bma-row input::placeholder{color:rgba(128,128,128,.62)}' +
      '.bma-url-row{display:flex;align-items:stretch;gap:8px;min-width:0}' +
      '.bma-row .bma-url-row input{flex:1;min-width:0;width:auto}' +
      '.bma-url-btn{flex:none;height:42px;padding:0 13px;border-radius:10px;' +
      'border:1px solid color-mix(in srgb,var(--brand,#18a999) 45%,transparent);' +
      'background:color-mix(in srgb,var(--brand,#18a999) 9%,transparent);' +
      'color:var(--brand,#18a999);font:inherit;font-size:12.5px;font-weight:600;line-height:1;' +
      'white-space:nowrap;cursor:pointer;transition:background .18s,border-color .18s,opacity .18s}' +
      '.bma-url-btn:hover{background:color-mix(in srgb,var(--brand,#18a999) 16%,transparent)}' +
      '.bma-url-btn[disabled]{opacity:.55;cursor:default}' +
      '.bma-autofill{display:block;margin-top:6px;font-size:12px;line-height:1.55;' +
      'color:var(--brand,#18a999);min-height:1em}' +
      '.bma-autofill.is-loading{color:var(--text-muted,rgba(128,128,128,.85))}' +
      '.bma-autofill.is-error{color:#dc2626}' +
      '.bma-paste{margin-top:4px}' +
      '.bma-paste label{display:block;margin:0 0 7px;font-size:12.5px;line-height:1.6;' +
      'color:var(--text-muted,rgba(128,128,128,.9))}' +
      '.bma-paste textarea{width:100%;box-sizing:border-box;min-height:96px;padding:11px 13px;' +
      'border-radius:10px;border:1px solid var(--line,rgba(128,128,128,.24));background:var(--bg-subtle,rgba(128,128,128,.05));' +
      'color:inherit;font:inherit;font-size:13px;line-height:1.75;resize:vertical;outline:none}' +
      '.bma-paste textarea:focus{border-color:var(--brand,#18a999);' +
      'box-shadow:0 0 0 3px color-mix(in srgb,var(--brand,#18a999) 16%,transparent);background:var(--bg-card,#fff)}' +
      '.bma-paste textarea::placeholder{color:rgba(128,128,128,.62)}' +
      '.bma-fill{display:block;margin-top:6px;font-size:12px;color:var(--brand,#18a999);min-height:1em}' +
      '.bma-foot{display:block;margin-top:18px}' +
      '.bma-btn{display:inline-flex;align-items:center;justify-content:center;width:100%;height:46px;padding:0 20px;' +
      'border-radius:12px;border:1px solid var(--brand,#18a999);background:var(--brand,#18a999);' +
      'color:#fff;font:inherit;font-size:14.5px;font-weight:600;cursor:pointer;letter-spacing:.2px;' +
      'transition:background .18s,border-color .18s,transform .12s,box-shadow .18s}' +
      '.bma-btn:hover{background:var(--brand-deep,#139488);border-color:var(--brand-deep,#139488);' +
      'box-shadow:0 8px 20px color-mix(in srgb,var(--brand,#18a999) 28%,transparent)}' +
      '.bma-btn:active{transform:scale(.995)}' +
      '.bma-btn[disabled]{opacity:.55;cursor:default;box-shadow:none}' +
      '.bma-msg{display:block;margin-top:10px;font-size:12.5px;line-height:1.5;text-align:center}' +
      '.bma-msg.is-error{color:#dc2626}' +
      '.bma-msg.is-ok{color:#16a34a}' +
      '.bma-done{padding:22px 18px;border-radius:12px;border:1px dashed var(--line,rgba(128,128,128,.34));text-align:center}' +
      '.bma-done strong{display:block;margin-bottom:6px;font-size:15px}' +
      '.bma-done span{font-size:13px;opacity:.66}' +
      '@media (max-width:480px){' +
      '.bma-title{font-size:18px}' +
      '.bma-grid{grid-template-columns:1fr;gap:12px}' +
      '.bma-paste{margin-left:0}' +
      '}';
    var tag = document.createElement('style');
    tag.id = 'beacon-apply-style';
    tag.textContent = css;
    document.head.appendChild(tag);
  }

  function formHtml(root) {
    // 用 hasAttribute 判断：写了 data-title="" 表示「我自己的页面已经有标题了，别再画一个」
    var title = root.hasAttribute('data-title') ? root.getAttribute('data-title') : '申请友链';
    var note = root.hasAttribute('data-note') ? root.getAttribute('data-note') : '';
    var needEmail = root.hasAttribute('data-required-email');

    var rows = FIELDS.map(function (f) {
      var required = f.required || (f.name === 'email' && needEmail);
      var input =
        '<input id="bma-' +
        f.name +
        '" name="' +
        f.name +
        '" type="' +
        (f.type || 'text') +
        '" maxlength="' +
        f.maxlength +
        '" placeholder="' +
        esc(f.placeholder) +
        '" autocomplete="off"' +
        (required ? ' required aria-required="true"' : '') +
        '>';
      var field =
        f.name === 'url'
          ? '<div class="bma-url-row">' +
            input +
            '<button type="button" class="bma-url-btn" data-bma-fetch>自动检索</button>' +
            '</div>' +
            '<span class="bma-autofill" data-autofill></span>'
          : input;
      return (
        '<div class="bma-row">' +
        '<label for="bma-' +
        f.name +
        '">' +
        esc(f.label) +
        (required ? '<span class="bma-req" aria-hidden="true">*</span>' : '<span class="bma-opt">选填</span>') +
        '</label>' +
        '<div class="bma-field">' +
        field +
        '</div>' +
        '</div>'
      );
    }).join('');

    var pasteBox =
      '<div class="bma-paste">' +
      '<label for="bma-paste">✧ 粘贴友链信息，自动识别填充（名称、网址、头像、RSS、简介、邮箱）</label>' +
      '<textarea id="bma-paste" rows="4" placeholder="把友链信息整段粘进来即可，例如：&#10;名称：张三的小站&#10;网址：https://example.com&#10;也支持 Markdown / yaml 格式的友链块"></textarea>' +
      '<span class="bma-fill" data-fill></span>' +
      '</div>';

    return (
      (title ? '<div class="bma-title">' + esc(title) + '</div>' : '') +
      (note ? '<div class="bma-note">' + esc(note) + '</div>' : '') +
      '<div class="bma-legend">带 <span class="bma-req">*</span> 的为必填项；选填项留空即可忽略</div>' +
      '<div class="bma-grid">' + rows + '</div>' +
      pasteBox +
      '<div class="bma-foot">' +
      '<button class="bma-btn" type="submit">✈ 提交申请</button>' +
      '<span class="bma-msg" data-msg></span>' +
      '</div>'
    );
  }

  function mount(root) {
    if (root.getAttribute('data-bma-ready')) return;
    root.setAttribute('data-bma-ready', '1');
    root.classList.add('bma');

    var form = document.createElement('form');
    form.noValidate = true;
    form.innerHTML = formHtml(root);
    root.appendChild(form);

    var button = form.querySelector('.bma-btn');
    var msg = form.querySelector('[data-msg]');
    var fillHint = form.querySelector('[data-fill]');
    var pasteArea = form.querySelector('#bma-paste');

    function setField(name, value) {
      var el = form.querySelector('[name="' + name + '"]');
      if (el && value) el.value = value;
    }

    // 粘贴/输入友链信息 → 自动识别填充
    if (pasteArea) {
      var timer = null;
      var lastText = '';
      var autoFill = function () {
        var text = pasteArea.value;
        if (!text.trim() || text === lastText) return;
        lastText = text;
        var data = parsePaste(text);
        var filled = [];
        FIELDS.forEach(function (f) {
          if (data[f.name]) {
            setField(f.name, data[f.name]);
            filled.push(f.label);
          }
        });
        if (fillHint) {
          fillHint.textContent = filled.length
            ? '已自动识别并填充：' + filled.join('、')
            : '没有识别到友链字段，可直接手动填写上方表单';
        }
      };
      pasteArea.addEventListener('input', function () {
        if (timer) clearTimeout(timer);
        timer = setTimeout(autoFill, 180);
      });
      pasteArea.addEventListener('paste', function () {
        setTimeout(autoFill, 30);
      });
    }

    // 网址栏填域名自动检索：补全协议 → 读 /api/e/site-info 自动填名称 / 头像 / RSS / 简介；
    // 输入停顿约 0.9 秒、失焦、回车或点「自动检索」触发；同一地址结果缓存在当前页面
    var urlHint = form.querySelector('[data-autofill]');
    var fetchBtn = form.querySelector('[data-bma-fetch]');
    var urlInput = form.querySelector('[name="url"]');
    var fillState = { key: '', seq: 0, fields: {} };
    var lookupCache = {};
    var checkedExisting = {};
    var typeTimer = null;

    function setUrlHint(text, state) {
      if (!urlHint) return;
      urlHint.textContent = text || '';
      urlHint.className = 'bma-autofill' + (state ? ' is-' + state : '');
    }

    function setFetchBusy(busy) {
      if (!fetchBtn) return;
      fetchBtn.disabled = !!busy;
      fetchBtn.textContent = busy ? '检索中…' : '自动检索';
    }

    /** 把检索到的站点信息填进表单：用户自己填过的字段不覆盖，自动带出的旧值可被新域名更新或清空 */
    function applySiteInfo(info) {
      var labels = { name: '名称', avatar: '头像', rss: 'RSS', desc: '简介' };
      var limits = { name: 40, avatar: 300, rss: 300, desc: 120 };
      var filled = [];
      ['name', 'avatar', 'rss', 'desc'].forEach(function (key) {
        var el = form.querySelector('[name="' + key + '"]');
        if (!el) return;
        var val = String(info[key] || '').trim();
        if (val.length > limits[key]) val = Array.from(val).slice(0, limits[key]).join('').trim();
        var cur = el.value.trim();
        var auto = fillState.fields[key];
        if (cur && cur !== auto) return;
        if (!val) {
          if (auto) {
            el.value = '';
            delete fillState.fields[key];
            filled.push(labels[key] + '（清空）');
          }
          return;
        }
        if (cur === val) {
          fillState.fields[key] = val;
          return;
        }
        el.value = val;
        fillState.fields[key] = val;
        filled.push(labels[key]);
      });
      return filled;
    }

    function showLookupResult(info) {
      var filled = applySiteInfo(info);
      var siteName = String(info.name || '').trim();
      // 检索成功后顺手把网址补成完整的 https:// 形式，提交时不用再等失焦
      if (urlInput) {
        var normalized = normalizeUrlText(urlInput.value);
        if (normalized && normalized !== urlInput.value) urlInput.value = normalized;
      }
      setUrlHint(
        filled.length
          ? '已自动检索并填充：' + filled.join('、') + '（可修改）'
          : '已检索到站点' + (siteName ? '「' + siteName + '」' : '') + '，所需信息已填好（可修改）',
        ''
      );
    }

    function checkExisting(url) {
      if (checkedExisting[url]) return;
      checkedExisting[url] = true;
      fetch(SERVER + '/api/e/friend-check?url=' + encodeURIComponent(url), {
        mode: 'cors',
        credentials: 'omit',
      })
        .then(function (r) {
          return r.json();
        })
        .then(function (b) {
          if (b && b.exists && msg && msg.className.indexOf('is-error') === -1) {
            msg.className = 'bma-msg';
            msg.textContent = '该站点已在友链中，提交将申请更新资料';
          }
        })
        .catch(function () {});
    }

    function lookupSite(force) {
      if (!urlInput) return;
      var url = domainLookupUrl(urlInput.value);
      if (!url) {
        fillState.key = '';
        setFetchBusy(false);
        if (force) setUrlHint('请先填写完整域名，例如 example.com', 'error');
        return;
      }
      var key = url.replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();
      if (!force && key === fillState.key) return;
      fillState.key = key;
      var seq = (fillState.seq += 1);
      checkExisting(url);
      if (lookupCache[key]) {
        setFetchBusy(false);
        showLookupResult(lookupCache[key]);
        return;
      }
      setFetchBusy(true);
      setUrlHint('正在检索站点信息…', 'loading');
      fetch(SERVER + '/api/e/site-info?url=' + encodeURIComponent(url), {
        mode: 'cors',
        credentials: 'omit',
      })
        .then(function (r) {
          return r.json();
        })
        .then(function (info) {
          if (!info || !info.ok) throw new Error((info && info.error) || '未能识别该站点信息');
          lookupCache[key] = info;
          if (seq !== fillState.seq) return;
          setFetchBusy(false);
          showLookupResult(info);
        })
        .catch(function (err) {
          if (seq !== fillState.seq) return;
          fillState.key = '';
          setFetchBusy(false);
          setUrlHint(err && err.message ? err.message : '未能识别该站点信息', 'error');
        });
    }

    if (urlInput) {
      var normalizeInput = function () {
        var v = normalizeUrlText(urlInput.value);
        if (v && v !== urlInput.value) urlInput.value = v;
      };
      urlInput.addEventListener('input', function () {
        if (typeTimer) clearTimeout(typeTimer);
        if (!domainLookupUrl(urlInput.value)) {
          // 输入中途还不是完整域名：不查询，允许改完后重新触发
          fillState.key = '';
          return;
        }
        typeTimer = setTimeout(function () {
          lookupSite(false);
        }, 900);
      });
      urlInput.addEventListener('paste', function () {
        if (typeTimer) clearTimeout(typeTimer);
        typeTimer = setTimeout(function () {
          normalizeInput();
          lookupSite(true);
        }, 60);
      });
      urlInput.addEventListener('blur', function () {
        if (typeTimer) clearTimeout(typeTimer);
        normalizeInput();
        lookupSite(false);
      });
      urlInput.addEventListener('keydown', function (event) {
        if (event.key !== 'Enter') return;
        // 网址栏回车只触发检索，不直接提交整张表单
        event.preventDefault();
        if (typeTimer) clearTimeout(typeTimer);
        normalizeInput();
        lookupSite(true);
      });
      if (fetchBtn) {
        fetchBtn.addEventListener('click', function () {
          if (typeTimer) clearTimeout(typeTimer);
          normalizeInput();
          lookupSite(true);
        });
      }
    }

    function fail(text) {
      msg.className = 'bma-msg is-error';
      msg.textContent = text;
    }

    function read() {
      var data = {};
      FIELDS.forEach(function (f) {
        var el = form.querySelector('[name="' + f.name + '"]');
        data[f.name] = el ? el.value.trim() : '';
      });
      return data;
    }

    function focusField(name) {
      var el = name && form.querySelector('[name="' + name + '"]');
      if (el && el.focus) el.focus();
    }

    /** 字段规则：网址、名称、头像必填；RSS / 简介 / 邮箱选填，留空忽略，填了才校验格式 */
    function validate(data) {
      if (!data.url) return { field: 'url', message: '请填写站点网址' };
      if (!/^https?:\/\/[^\s/]+\.[^\s/]+/.test(data.url)) {
        return { field: 'url', message: '站点地址要带 http:// 或 https:// 且是完整域名' };
      }
      if (!data.name) return { field: 'name', message: '请填写站点名称' };
      if (data.name.length < 2) return { field: 'name', message: '站点名称至少 2 个字' };
      if (!data.avatar) {
        return { field: 'avatar', message: '请填写头像地址（填域名点自动检索会自动带出）' };
      }
      if (!/^https?:\/\/\S+$/i.test(data.avatar)) {
        return { field: 'avatar', message: '头像地址需以 http:// 或 https:// 开头' };
      }
      if (data.rss && !/^https?:\/\/\S+$/i.test(data.rss)) {
        return { field: 'rss', message: 'RSS 地址需以 http:// 或 https:// 开头，留空则不填' };
      }
      if (root.hasAttribute('data-required-email') && !data.email) {
        return { field: 'email', message: '请填写邮箱' };
      }
      if (data.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
        return { field: 'email', message: '邮箱格式不正确' };
      }
      return null;
    }

    function serverError(body, fallback) {
      var err = new Error((body && body.error) || fallback);
      if (body && body.code) err.code = body.code;
      if (body && body.field) err.field = body.field;
      return err;
    }

    function done(message) {
      form.innerHTML =
        '<div class="bma-done"><strong>✓ 已提交</strong><span>' +
        esc(message || '站长审核通过后，你的站点就会出现在友链和朋友圈里') +
        '</span></div>';
    }

    var OPTIONAL_FIELDS = { rss: 1, desc: 1, email: 1 };

    function post(data, overwrite) {
      var payload = {};
      for (var k in data) {
        if (!Object.prototype.hasOwnProperty.call(data, k)) continue;
        // 选填字段留空直接忽略，不随请求提交
        if (OPTIONAL_FIELDS[k] && !data[k]) continue;
        payload[k] = data[k];
      }
      if (overwrite) payload.overwrite = true;
      return fetch(SERVER + '/api/e/friend-apply', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        mode: 'cors',
        credentials: 'omit',
      }).then(function (res) {
        return res
          .json()
          .catch(function () {
            return {};
          })
          .then(function (body) {
            return { status: res.status, ok: res.ok, body: body };
          });
      });
    }

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      if (button.disabled) return;

      var data = read();
      var normalized = normalizeUrlText(data.url);
      if (normalized && normalized !== data.url) {
        data.url = normalized;
        if (urlInput) urlInput.value = normalized;
      }
      var bad = validate(data);
      if (bad) {
        fail(bad.message);
        focusField(bad.field);
        return;
      }

      button.disabled = true;
      button.textContent = '提交中…';
      msg.className = 'bma-msg';
      msg.textContent = '';

      post(data, false)
        .then(function (r) {
          // URL 已存在：先问用户「是否申请更新资料」，确认后再带 overwrite 重提
          if (r.status === 409 && r.body && r.body.code === 'DUPLICATE') {
            var ex = r.body.existing || {};
            var tip =
              '这个站点已经在友链里了' +
              (ex.name ? '（' + ex.name + '）' : '') +
              '\n\n是否申请更新它的资料？站长确认后才会生效。';
            if (!window.confirm(tip)) {
              button.disabled = false;
              button.textContent = '✈ 提交申请';
              msg.className = 'bma-msg';
              msg.textContent = '已取消';
              return null;
            }
            button.textContent = '提交中…';
            return post(data, true).then(function (r2) {
              if (!r2.ok) throw serverError(r2.body, '提交失败');
              done(r2.body && r2.body.message);
            });
          }
          if (!r.ok) throw serverError(r.body, '提交失败');
          done(r.body && r.body.message);
        })
        .catch(function (err) {
          button.disabled = false;
          button.textContent = '✈ 提交申请';
          fail((err && err.message) || '网络不给力，稍后再试');
          if (err && err.field) focusField(err.field);
        });
    });
  }

  function boot() {
    var roots = document.querySelectorAll(TARGET);
    if (!roots.length) return;
    injectStyle();
    for (var i = 0; i < roots.length; i += 1) mount(roots[i]);
  }

  window.BeaconApply = {
    version: '0.7.0',
    server: SERVER,
    parsePaste: parsePaste,
    normalizeUrlText: normalizeUrlText,
    domainLookupUrl: domainLookupUrl,
    reload: boot,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
