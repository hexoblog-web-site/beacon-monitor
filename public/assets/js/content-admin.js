'use strict';

/**
 * 内容运营两个独立面板（独立脚本）
 * 收录提交（indexpush）/ 运营周报（report）；友链巡检已并入「友情链接」面板（admin.js）
 * 入口：window.BmContentAdmin.show(panelKey)（admin.js 的 activatePanel 切到对应面板时调用）
 */
(() => {
  const { $, esc, fmtNum, toast, api } = window.BmAdminShared;
  if (!$('#panel-indexpush') || !$('#panel-report')) return;

  const state = { idx: null, rep: null, busy: false };

  const pad2 = (x) => String(x).padStart(2, '0');
  function fmtTimeMs(ms) {
    const n = Number(ms) || 0;
    if (!n) return '—';
    const d = new Date(n);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(
      d.getMinutes()
    )}`;
  }
  function fmtAgo(ms) {
    const n = Number(ms) || 0;
    if (!n) return '—';
    const diff = Date.now() - n;
    if (diff < 60000) return '刚刚';
    if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
    if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`;
    return fmtTimeMs(n);
  }
  const tag = (text, color, title) =>
    `<span class="sgt-tag"${title ? ` title="${esc(title)}"` : ''} style="background:${color}">${esc(text)}</span>`;
  const kpi = (name, val, sub, cls = '', small = false) =>
    `<div class="sgt-kpi"><div class="sgt-kpi-name">${esc(name)}</div><div class="sgt-kpi-val${
      small ? ' is-text' : ''
    }">${esc(val)}</div><div class="sgt-kpi-sub ${cls}">${esc(sub || '')}</div></div>`;

  function setSelect(sel, value, suffix = '小时') {
    if (!sel) return;
    const v = String(value);
    if (!Array.from(sel.options).some((o) => o.value === v)) {
      const opt = document.createElement('option');
      opt.value = v;
      opt.textContent = suffix ? `每 ${v} ${suffix}` : v;
      sel.appendChild(opt);
    }
    sel.value = v;
  }

  // ---------- 收录提交 ----------

  let idxSeq = 0;

  async function loadIndex() {
    const seq = ++idxSeq;
    try {
      const data = await api('/api/admin/index');
      if (seq !== idxSeq) return;
      state.idx = data;
      renderIndex();
    } catch (err) {
      if (seq === idxSeq) toast(err.message, true);
    }
  }

  function stateTag(state, err) {
    if (state === 'ok') return tag('已提交', '#16a34a', err || '');
    if (state === 'fail') return tag('失败', '#dc2626', err || '提交失败');
    return tag('未提交', '#94a3b8', err || '尚未提交');
  }

  function renderIndex() {
    const d = state.idx;
    if (!d) return;
    const c = d.counts || {};
    $('#idxKpis').innerHTML = [
      kpi('已发现 URL', fmtNum(c.total || 0), `基线 ${c.baseline || 0} · 新文章 ${fmtNum((c.total || 0) - (c.baseline || 0))}`),
      kpi('百度已提交', fmtNum(c.baidu_ok || 0), c.baidu_fail ? `失败 ${c.baidu_fail} 条` : '普通收录 API'),
      kpi('IndexNow 已提交', fmtNum(c.bing_ok || 0), c.bing_fail ? `失败 ${c.bing_fail} 条` : 'Bing / Yandex 等'),
      kpi('待提交', fmtNum(c.pending || 0), c.pending ? '等待推送的新 URL' : '没有积压'),
      kpi(
        '上次扫描',
        d.config.last_scan ? fmtAgo(d.config.last_scan) : '未扫描',
        d.last ? (d.last.ok ? `发现 ${d.last.found || 0} 条 · 新增 ${d.last.added || 0} 条` : '上次失败') : '开启后按间隔自动检查',
        '',
        true
      ),
    ].join('');

    $('#idxSitemap').value = d.config.sitemap || '';
    $('#idxBaidu').value = d.config.baidu_token || '';
    $('#idxBing').value = d.config.bing_key || '';
    $('#idxAuto').checked = d.config.auto !== false;
    setSelect($('#idxInterval'), d.config.interval_hours || 6);

    const parts = [];
    if (d.site) {
      parts.push(`当前站点：${d.site}（取自「友链设置 → 站点域名」）${d.sitemap ? ` · sitemap：${d.sitemap}` : ''}`);
    } else {
      parts.push('尚未确定站点地址：请到「友链设置」填写站点域名，或先添加一个 HTTPS 监控');
    }
    if (d.key_file) {
      parts.push(
        d.key_file.ok
          ? `IndexNow 校验文件已写入：${d.key_file.file}`
          : `IndexNow 校验文件未写入：${d.key_file.error || '未知原因'}`
      );
    }
    if (d.last) {
      if (d.last.ok) {
        parts.push(
          `上次扫描 ${fmtTimeMs(d.last.at)}：发现 ${d.last.found} 条，新增 ${d.last.added} 条` +
            (d.last.baseline_added ? `（基线 ${d.last.baseline_added} 条不提交）` : '')
        );
        if (d.last.submit_skipped) parts.push(d.last.submit_skipped);
        if (d.last.submitted) {
          const b = d.last.submitted.baidu;
          const g = d.last.submitted.bing;
          if (b) {
            parts.push(
              `百度 成功 ${b.submitted || 0} / 失败 ${b.failed || 0}` +
                (b.error ? `（${b.error}）` : '') +
                (b.note ? `（${b.note}）` : '')
            );
          }
          if (g) {
            parts.push(
              `IndexNow 成功 ${g.submitted || 0} / 失败 ${g.failed || 0}` +
                (g.error ? `（${g.error}）` : '') +
                (g.note ? `（${g.note}）` : '')
            );
          }
        }
        if (d.last.truncated) parts.push('sitemap 条数超过上限，已截断');
        if (d.last.errors && d.last.errors.length) parts.push(`部分 sitemap 读取失败：${d.last.errors[0].error}`);
      } else {
        parts.push(`上次扫描失败：${d.last.error || '未知错误'}`);
      }
    }
    $('#idxLastHint').textContent = parts.join(' · ');

    const rows = d.rows || [];
    const tbody = $('#idxRows');
    if (!rows.length) {
      tbody.innerHTML =
        '<tr><td colspan="5" class="table-empty">还没有记录，点右上角「立即扫描并提交」开始；第一次扫描只会记录存量文章，不会提交</td></tr>';
      return;
    }
    tbody.innerHTML = rows
      .map((r) => {
        const kind = r.baseline
          ? tag('基线', '#94a3b8', '首次扫描到的存量文章，不提交')
          : tag('新文章', '#2563eb');
        return `<tr>
          <td><a class="sgt-url" href="${esc(r.url)}" target="_blank" rel="noopener" title="${esc(r.url)}">${esc(
            r.url.replace(/^https?:\/\//i, '')
          )}</a></td>
          <td>${esc(fmtTimeMs(r.first_seen))}</td>
          <td>${kind}</td>
          <td>${stateTag(r.baidu_state, r.baidu_error)}</td>
          <td>${stateTag(r.bing_state, r.bing_error)}</td>
        </tr>`;
      })
      .join('');
  }

  function indexConfigBody() {
    return {
      sitemap: $('#idxSitemap').value.trim(),
      baidu_token: $('#idxBaidu').value.trim(),
      bing_key: $('#idxBing').value.trim(),
      auto: $('#idxAuto').checked,
      interval_hours: Number($('#idxInterval').value) || 6,
    };
  }

  async function saveIndexConfig(kind) {
    const data = await api('/api/admin/index/config', {
      method: 'PUT',
      body: indexConfigBody(),
    });
    idxSeq += 1; // 丢弃保存前发出的旧 loadIndex 响应，避免回填过期值
    state.idx = data;
    renderIndex();
    const kf = data.key_file || {};
    if (kind === 'generated') {
      if (kf.ok) toast(`已生成并保存 IndexNow Key，并自动写入站点根目录：${kf.file}`);
      else toast(`IndexNow Key 已保存，但校验文件未写入：${kf.error || '未知原因'}`, true);
    } else if (kind === 'saved') {
      if (data.config && data.config.bing_key && !kf.ok) {
        toast(`设置已保存，但 IndexNow 校验文件未写入：${kf.error || '未知原因'}`, true);
      } else toast('收录设置已保存');
    } else {
      toast('收录设置已保存');
    }
  }

  /** 生成 32 位小写十六进制 Key（符合 IndexNow 8-128 位字母数字要求） */
  function generateIndexNowKey() {
    const bytes = new Uint8Array(16);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  $('#idxSaveBtn').addEventListener('click', async () => {
    try {
      await saveIndexConfig('saved');
    } catch (err) {
      toast(err.message, true);
    }
  });

  $('#idxBingGenBtn').addEventListener('click', async () => {
    const key = generateIndexNowKey();
    $('#idxBing').value = key;
    try {
      await saveIndexConfig('generated');
    } catch (err) {
      toast(err.message, true);
    }
  });

  $('#idxScanBtn').addEventListener('click', async (e) => {
    if (state.busy) return;
    const btn = e.currentTarget;
    state.busy = true;
    btn.disabled = true;
    const old = btn.textContent;
    btn.textContent = '扫描中…';
    try {
      const res = await api('/api/admin/index/scan', { method: 'POST' });
      if (!res.ok) {
        toast(res.error || '扫描失败', true);
      } else {
        const bits = [`发现 ${res.found} 条，新增 ${res.added} 条`];
        if (res.baseline_added) bits.push(`基线 ${res.baseline_added} 条不提交`);
        if (res.submitted) {
          if (res.submitted.baidu) bits.push(`百度 ${res.submitted.baidu.submitted || 0} 成功`);
          if (res.submitted.bing) bits.push(`IndexNow ${res.submitted.bing.submitted || 0} 成功`);
        } else if (res.submit_skipped) {
          bits.push('未配置引擎，仅记录');
        }
        toast(bits.join('，'));
      }
      await loadIndex();
    } catch (err) {
      toast(err.message, true);
    } finally {
      state.busy = false;
      btn.disabled = false;
      btn.textContent = old;
    }
  });

  $('#idxRetryBtn').addEventListener('click', async (e) => {
    if (state.busy) return;
    const btn = e.currentTarget;
    state.busy = true;
    btn.disabled = true;
    try {
      const res = await api('/api/admin/index/submit', { method: 'POST' });
      if (res.skipped) {
        toast(res.reason || '未配置引擎', true);
      } else {
        const bits = [];
        if (res.baidu) bits.push(`百度 成功 ${res.baidu.submitted || 0} / 失败 ${res.baidu.failed || 0}`);
        if (res.bing) bits.push(`IndexNow 成功 ${res.bing.submitted || 0} / 失败 ${res.bing.failed || 0}`);
        const errors = [res.baidu && res.baidu.error, res.bing && res.bing.error].filter(Boolean);
        toast(bits.join('，') + (errors.length ? `（${errors[0]}）` : ''));
      }
      await loadIndex();
    } catch (err) {
      toast(err.message, true);
    } finally {
      state.busy = false;
      btn.disabled = false;
    }
  });

  // ---------- 运营周报 ----------

  let repSeq = 0;

  async function loadRep() {
    const seq = ++repSeq;
    try {
      const data = await api('/api/admin/report');
      if (seq !== repSeq) return;
      state.rep = data;
      renderRep();
    } catch (err) {
      if (seq === repSeq) toast(err.message, true);
    }
  }

  function deltaHtml(v) {
    const n = Number(v) || 0;
    const cls = n > 0 ? 'up' : n < 0 ? 'down' : '';
    const text = n > 0 ? `+${n}%` : n < 0 ? `${n}%` : '持平';
    return `<em class="content-delta ${cls}">${text}</em>`;
  }

  function fmtDwell(sec) {
    const total = Math.max(0, Math.floor(Number(sec) || 0));
    if (!total) return '0 秒';
    if (total < 60) return `${total} 秒`;
    const m = Math.floor(total / 60);
    const s = total % 60;
    if (m < 60) return s > 0 ? `${m} 分 ${s} 秒` : `${m} 分钟`;
    const h = Math.floor(m / 60);
    const mm = m % 60;
    return mm > 0 ? `${h} 小时 ${mm} 分` : `${h} 小时`;
  }

  const repCard = (title, note, body, wide = false) =>
    `<section class="rep-card${wide ? ' is-wide' : ''}">` +
    `<div class="rep-card-head"><h4>${esc(title)}</h4>${note ? `<span>${esc(note)}</span>` : ''}</div>` +
    `${body}</section>`;

  function renderRep() {
    const d = state.rep;
    if (!d) return;
    const cfg = d.config || {};
    const pv = d.preview || {};
    const data = pv.data || {};
    const t = data.traffic || {};
    const topPages = Array.isArray(data.topPages) ? data.topPages : [];
    const engage = data.engage || {};
    const lowVisit = data.lowVisit || {};
    const index = data.index || {};
    const friendStats = data.friends || {};
    const certs = data.certs || {};

    $('#repAuto').checked = cfg.auto !== false;
    $('#repWeekday').value = String(cfg.weekday || 1);
    $('#repHour').value = cfg.hour == null ? 9 : cfg.hour;
    $('#repRange').textContent = pv.range ? `${pv.range.start} ~ ${pv.range.end}` : '';

    const status = [];
    if (cfg.auto !== false) {
      const wd = ['', '一', '二', '三', '四', '五', '六', '日'][cfg.weekday || 1];
      status.push(`自动发送：每星期${wd} ${cfg.hour}:00 之后（${d.tz || 'Asia/Shanghai'} 时区）`);
    } else {
      status.push('自动发送：已关闭，仅手动发送');
    }
    if (cfg.last_sent) status.push(`最近发送周期 ${cfg.last_sent}`);
    if (cfg.last_result) {
      const lr = cfg.last_result;
      status.push(
        lr.ok
          ? `最近一次发送 ${fmtTimeMs(lr.at)}：成功 ${lr.sent} 个渠道（${lr.manual ? '手动' : '自动'}）`
          : `最近一次发送 ${fmtTimeMs(lr.at)} 失败：${lr.error || '未知错误'}`
      );
    }
    $('#repLastHint').textContent = status.join(' · ');

    // 流量概览
    const delta = t.delta || {};
    const trafficKpis = [
      ['PV', fmtNum(t.pv || 0), delta.pv],
      ['UV', fmtNum(t.uv || 0), delta.uv],
      ['真人浏览', fmtNum(t.human || 0), delta.human],
      ['平均停留', fmtDwell(t.avgDwell), null],
      ['跳出率', `${t.bounceRate != null ? t.bounceRate : 0}%`, null],
    ]
      .map(
        ([name, val, dlt]) =>
          `<div class="content-kpi"><span>${esc(name)}</span><b>${esc(val)}</b>${
            dlt == null ? '' : deltaHtml(dlt)
          }</div>`
      )
      .join('');
    const trafficBody =
      `<div class="rep-kpis">${trafficKpis}</div>` +
      `<p class="rep-meta">会话 ${fmtNum(t.sessions || 0)} · 爬虫：蜘蛛 ${fmtNum(t.spider || 0)} / AI ${fmtNum(
        t.ai || 0
      )} · 与再往前 7 天对比</p>`;

    // 热门文章 Top 5
    const topBody = topPages.length
      ? `<ol class="rep-rank">${topPages
          .map(
            (p, i) =>
              `<li><i>${i + 1}</i><span class="rep-rank-title" title="${esc(p.title || p.url || '')}">${esc(
                p.title || p.url || '（无标题）'
              )}</span><b>${fmtNum(p.pv || 0)} 次</b></li>`
          )
          .join('')}</ol>`
      : '<p class="rep-empty">本周没有真人浏览记录</p>';

    // 点赞互动
    const engageBody = `<div class="rep-stats">${[
      ['点赞', engage.like],
      ['收藏', engage.collect],
      ['有用', engage.useful],
      ['没用', engage.useless],
    ]
      .map(([label, val]) => `<div class="rep-stat"><span>${esc(label)}</span><b>${fmtNum(val || 0)}</b></div>`)
      .join('')}</div>`;

    // 零访问页面
    let lowBody;
    if (!lowVisit.available) {
      lowBody = '<p class="rep-empty">尚未扫描 sitemap（开启「收录提交」后会自动统计）</p>';
    } else if (!lowVisit.count) {
      lowBody = `<p class="rep-empty">sitemap 内 ${fmtNum(lowVisit.total || 0)} 个页面本周都有真人访问</p>`;
    } else {
      const samples = Array.isArray(lowVisit.sample) ? lowVisit.sample : [];
      lowBody =
        `<div class="rep-figure"><b>${fmtNum(lowVisit.count || 0)}</b><span>/ ${fmtNum(
          lowVisit.total || 0
        )} 个页面本周没有真人访问</span></div>` +
        `<div class="rep-chips">${samples
          .map((u) => `<code>${esc(String(u).replace(/^https?:\/\/[^/]+/i, '') || '/')}</code>`)
          .join('')}${
          (lowVisit.count || 0) > samples.length
            ? `<span class="rep-chips-more">等共 ${fmtNum(lowVisit.count)} 个</span>`
            : ''
        }</div>`;
    }

    // 收录提交
    let indexBody;
    if (!index.total) {
      indexBody = '<p class="rep-empty">尚未扫描 sitemap（开启「收录提交」后会自动统计）</p>';
    } else {
      indexBody =
        `<div class="rep-figure"><b>${fmtNum(index.new_urls || 0)}</b><span>个新 URL（本周发现）</span></div>` +
        `<div class="rep-stats">${[
          ['百度成功', index.baidu_ok, false],
          ['IndexNow 成功', index.bing_ok, false],
          ['待提交', index.pending, true],
          ['失败', index.failed, true],
        ]
          .map(
            ([label, val, bad]) =>
              `<div class="rep-stat"><span>${esc(label)}</span><b${
                bad && Number(val) > 0 ? ' class="is-bad"' : ''
              }>${fmtNum(val || 0)}</b></div>`
          )
          .join('')}</div>`;
    }

    // 友链与证书
    const certHosts = Array.isArray(certs.hosts) ? certs.hosts : [];
    const certBody = certHosts.length
      ? certHosts
          .map(
            (c) =>
              `<span class="rep-cert">${esc(c.host)} <b>${
                Number(c.days) <= 0 ? `已过期 ${Math.abs(Number(c.days))} 天` : `${Number(c.days)} 天后到期`
              }</b></span>`
          )
          .join('')
      : '<span class="content-ok-text">没有 14 天内到期的域名</span>';
    const friendBody =
      `<div class="rep-stats">${[
        ['已通过友链', friendStats.total, false],
        ['异常', friendStats.abnormal, true],
        ['无法访问', friendStats.down, true],
        ['未互链', friendStats.unlinked, true],
      ]
        .map(
          ([label, val, bad]) =>
            `<div class="rep-stat"><span>${esc(label)}</span><b${
              bad && Number(val) > 0 ? ' class="is-bad"' : ''
            }>${fmtNum(val || 0)}</b></div>`
        )
        .join('')}</div>` + `<div class="rep-sub"><span>证书临期</span>${certBody}</div>`;

    const rawCard =
      `<details class="rep-card is-wide rep-raw"><summary>实际发送的纯文本版本</summary>` +
      `<pre>${esc(pv.text || '')}</pre></details>`;

    $('#repPreview').innerHTML = [
      repCard('流量概览', '对比再往前 7 天', trafficBody, true),
      repCard('热门文章 Top 5', '按真人浏览', topBody),
      repCard('点赞互动', '本周新增', engageBody),
      repCard('零访问页面', lowVisit.available ? `sitemap 共 ${fmtNum(lowVisit.total || 0)} 个页面` : '', lowBody),
      repCard('收录提交', index.total ? '本周' : '', indexBody),
      repCard('友链与证书', '实时状态', friendBody, true),
      rawCard,
    ].join('');
  }

  $('#repSaveBtn').addEventListener('click', async () => {
    try {
      repSeq += 1;
      state.rep = await api('/api/admin/report/config', {
        method: 'PUT',
        body: {
          auto: $('#repAuto').checked,
          weekday: Number($('#repWeekday').value) || 1,
          hour: Math.min(23, Math.max(0, Number($('#repHour').value) || 0)),
        },
      });
      renderRep();
      toast('周报设置已保存');
    } catch (err) {
      toast(err.message, true);
    }
  });

  $('#repSendBtn').addEventListener('click', async (e) => {
    if (state.busy) return;
    const btn = e.currentTarget;
    state.busy = true;
    btn.disabled = true;
    const old = btn.textContent;
    btn.textContent = '发送中…';
    try {
      const res = await api('/api/admin/report/send', { method: 'POST' });
      const r = res.result || {};
      if (r.ok) toast(`周报已发送到 ${r.sent} 个通知渠道`);
      else toast(r.busy ? '正在发送中，请稍候' : r.error || '发送失败', true);
      if (res.overview) {
        repSeq += 1;
        state.rep = res.overview;
        renderRep();
      }
    } catch (err) {
      toast(err.message, true);
    } finally {
      state.busy = false;
      btn.disabled = false;
      btn.textContent = old;
    }
  });

  $('#repRefreshBtn').addEventListener('click', async () => {
    await loadRep();
    toast('周报数据已刷新');
  });

  // ---------- 入口 ----------

  function show(panelKey) {
    if (panelKey === 'indexpush') loadIndex();
    else if (panelKey === 'report') loadRep();
  }

  window.BmContentAdmin = { show };

  // 兜底：脚本加载时若收录提交/运营周报面板已经可见（已登录且 hash 指向该面板），自动加载
  // （刷新时 /api/admin/session 可能先于本脚本返回，admin.js 的 activatePanel 会错过 show()）
  const boot = () => {
    const av = $('#adminView');
    if (!av || av.hidden) return;
    if (!$('#panel-indexpush').hidden) show('indexpush');
    else if (!$('#panel-report').hidden) show('report');
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else setTimeout(boot, 0);
})();
