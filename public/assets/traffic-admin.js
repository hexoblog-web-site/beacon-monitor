'use strict';

/**
 * 流量统计后台面板（独立脚本）
 * 只负责 #panel-traffic 的渲染与交互，不改动 admin.js 里其它面板的逻辑。
 * 入口：window.BmTrafficAdmin.show()（由 admin.js 的 activatePanel 在切到 traffic 时调用）
 */
(() => {
  const { $, esc, pad2, num: n, fmtNum: fmt, fmtTime, fmtDur, toast, api, uiConfirm, uiPrompt } = window.BmAdminShared;
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const panel = $('#panel-traffic');
  if (!panel) return;

  const TABS = ['overview', 'search', 'kwlib', 'sessions', 'detail', 'bots', 'peers', 'settings'];
  const RANGE_TABS = { overview: 1, search: 1, sessions: 1, detail: 1, bots: 1, peers: 1 };
  const TYPE_TEXT = { human: '真人', spider: '蜘蛛', ai: 'AI 爬虫', scanner: '扫描器' };
  const EVENT_TEXT = { out: '外链点击', dl: '文件下载' };
  const STATUS_TEXT = { 0: '待写', 1: '已写', 2: '已忽略' };
  const SOURCE_TEXT = {
    direct: '直接访问', search: '搜索引擎', ai_search: 'AI 搜索',
    social: '社交平台', external: '外部链接', internal: '站内跳转',
  };

  const state = {
    tab: 'overview',
    range: 'today',
    start: '',
    end: '',
    detailPage: 1,
    detailPages: 1,
    searchFilter: 'all',
    kwKs: 'all',
    kwKc: '',
    settings: null,
    shown: false,
    // 站点浏览与访客（原互动统计里的流量部分，已并入流量概览）
    engageRange: '30d',
    engageSort: 'pv',
    engagePage: 1,
    engagePages: 1,
  };
  const ENGAGE_PAGE_SIZE = 10;

  // ---------- 基础工具 ----------

  async function post(url, body) {
    const out = await api(url, { method: 'POST', body: body || {} });
    if (out && out.message) toast(out.message, out.ok === false);
    return out;
  }

  async function copyText(text, okMsg) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      toast(okMsg || '已复制到剪贴板');
    } catch (err) {
      toast('复制失败，请手动选中复制', true);
    }
  }

  function rangeParams(extra) {
    const p = new URLSearchParams();
    p.set('range', state.range);
    if (state.range === 'custom') {
      p.set('start', state.start);
      p.set('end', state.end);
    }
    if (extra) {
      for (const [k, v] of Object.entries(extra)) {
        if (v !== undefined && v !== null && v !== '') p.set(k, v);
      }
    }
    return p.toString();
  }

  const ICO = {
    pv: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17l6-6 4 4 8-8"/><path d="M14 7h7v7"/></svg>',
    uv: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
    ip: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>',
    human: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><polyline points="17 11 19 13 23 9"/></svg>',
    ses: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
    bounce: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14l-5 5"/><path d="M4 9v10h10"/><path d="M20 4l-9 9"/></svg>',
    dwell: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
    pages: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>',
  };

  function kpiCard(name, val, sub, opts) {
    const o = opts || {};
    const icon = o.icon ? `<span class="sgt-kpi-ico" style="color:${o.color};background:${o.bg}">${o.icon}</span>` : '';
    const cls = o.subCls ? ` ${o.subCls}` : '';
    return `<div class="sgt-kpi">${icon}<div class="sgt-kpi-name">${esc(name)}</div><div class="sgt-kpi-val">${val == null ? '—' : esc(String(val))}</div><div class="sgt-kpi-sub${cls}">${sub || ''}</div></div>`;
  }

  function deltaText(cur, prev) {
    const c = n(cur);
    const p = n(prev);
    if (!p) return { text: '暂无上期数据', cls: '' };
    const diff = ((c - p) / p) * 100;
    if (!isFinite(diff)) return { text: '', cls: '' };
    return { text: `${diff >= 0 ? '+' : ''}${diff.toFixed(1)}% 较上期`, cls: diff > 0 ? 'up' : diff < 0 ? 'down' : '' };
  }

  const SOURCE_COLORS = ['#2563eb', '#16a34a', '#f59e0b', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c'];
  const TYPE_COLORS = { human: '#16a34a', spider: '#f59e0b', ai: '#2563eb', scanner: '#dc2626' };

  // ---------- 渲染：数据概览 ----------

  function renderOverview(d) {
    const k = d.kpi || {};
    const prev = d.prev || {};
    const dp = deltaText(k.pv, prev.pv);
    const du = deltaText(k.uv, prev.uv);
    $('#tfKpi').innerHTML = [
      kpiCard('浏览量 PV', fmt(k.pv), dp.text, { icon: ICO.pv, color: '#2563eb', bg: '#eff6ff', subCls: dp.cls }),
      kpiCard('独立访客 UV', fmt(k.uv), du.text, { icon: ICO.uv, color: '#059669', bg: '#ecfdf5', subCls: du.cls }),
      kpiCard('独立 IP', fmt(k.ip), '按入库 IP 去重', { icon: ICO.ip, color: '#d97706', bg: '#fffbeb' }),
      kpiCard('真人访问', fmt(k.human), '已排除爬虫', { icon: ICO.human, color: '#7c3aed', bg: '#f5f3ff' }),
      kpiCard('会话数', fmt(k.sessions), '真人 30 分钟无操作算新会话', { icon: ICO.ses, color: '#0891b2', bg: '#ecfeff' }),
      kpiCard('跳出率', k.bounceRate == null ? '—' : `${k.bounceRate}%`, '只看 1 页就离开的会话占比', { icon: ICO.bounce, color: '#db2777', bg: '#fdf2f8' }),
      kpiCard('平均停留', k.avgDwellText || '—', '会话时长合计 / 会话数', { icon: ICO.dwell, color: '#65a30d', bg: '#f7fee7' }),
      kpiCard('人均页数', k.avgPages == null ? '—' : k.avgPages, '真人浏览 / 会话', { icon: ICO.pages, color: '#ea580c', bg: '#fff7ed' }),
    ].join('');

    // 访问趋势（SVG 折线面积图，照 sgtraffic 的数据概览）
    const trend = Array.isArray(d.trend) ? d.trend : [];
    const trendEl = $('#tfTrend');
    const peakEl = $('#tfTrendPeak');
    if (!trend.length) {
      trendEl.innerHTML = '<div class="sgt-empty">该时间段暂无数据</div>';
      if (peakEl) peakEl.textContent = '';
    } else {
      const W = 1000;
      const H = 260;
      const pad = 40;
      const nn = trend.length;
      const max = Math.max(1, ...trend.map((x) => n(x.pv)), ...trend.map((x) => n(x.uv)), ...trend.map((x) => n(x.ip)));
      const step = nn > 1 ? (W - pad * 2) / (nn - 1) : 0;
      const px = (i) => (nn > 1 ? pad + i * step : W / 2);
      const yy = (v) => H - pad - (n(v) / max) * (H - pad * 2);
      const y0 = yy(0);
      let grid = '';
      for (let g = 0; g <= 4; g += 1) {
        const gy = pad + ((H - pad * 2) * g) / 4;
        grid += `<line x1="${pad}" y1="${gy.toFixed(1)}" x2="${W - pad}" y2="${gy.toFixed(1)}" stroke="#eef2f8" stroke-width="1"/><text x="6" y="${(gy + 4).toFixed(1)}" font-size="11" fill="#9aa8bb">${Math.round((max * (4 - g)) / 4)}</text>`;
      }
      let area = '';
      if (nn > 1) {
        const pts = [`${px(0).toFixed(1)},${y0.toFixed(1)}`];
        trend.forEach((x, i) => pts.push(`${px(i).toFixed(1)},${yy(x.pv).toFixed(1)}`));
        pts.push(`${px(nn - 1).toFixed(1)},${y0.toFixed(1)}`);
        area = `<polygon points="${pts.join(' ')}" fill="#2563eb" fill-opacity="0.07" stroke="none"/>`;
      }
      const line = (key, color) => `<polyline fill="none" stroke="${color}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" points="${trend.map((x, i) => `${px(i).toFixed(1)},${yy(x[key]).toFixed(1)}`).join(' ')}"/>`;
      let dots = '';
      if (nn <= 60) {
        [
          ['pv', '#2563eb'],
          ['uv', '#16a34a'],
          ['ip', '#f59e0b'],
        ].forEach(([key, color]) => {
          trend.forEach((x, i) => {
            dots += `<circle cx="${px(i).toFixed(1)}" cy="${yy(x[key]).toFixed(1)}" r="${nn === 1 ? 5 : 3.2}" fill="${color}" stroke="#fff" stroke-width="1.4"/>`;
          });
        });
      }
      let labels = '';
      const lstep = Math.max(1, Math.ceil(nn / 8));
      trend.forEach((x, i) => {
        if (nn > 12 && i % lstep !== 0 && i !== nn - 1) return;
        labels += `<text x="${px(i).toFixed(1)}" y="${H - 10}" font-size="10" fill="#94a3b8" text-anchor="middle">${esc(String(x.label || '').slice(0, 6))}</text>`;
      });
      trendEl.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${grid}${area}${line('pv', '#2563eb')}${line('uv', '#16a34a')}${line('ip', '#f59e0b')}${dots}${labels}</svg>`;
      const peak = trend.reduce((a, b) => (n(b.pv) > n(a.pv) ? b : a), trend[0]);
      if (peakEl) peakEl.textContent = `峰值 ${peak.label} · ${fmt(peak.pv)} PV`;
    }

    // 24 小时分布
    const hours = Array.isArray(d.hours) ? d.hours : [];
    const hMax = Math.max(1, ...hours.map(n));
    $('#tfHours').innerHTML = hours
      .map((v, h) => {
        const val = n(v);
        const hp = val > 0 ? Math.max(2, Math.round((val / hMax) * 100)) : 2;
        return `<div class="sgt-bar-col" title="${h}时：${fmt(val)} 次"><div class="sgt-bar" style="height:${hp}%${val > 0 ? '' : ';opacity:.25'}"></div><span>${h}</span></div>`;
      })
      .join('');

    // 流量来源
    const srcs = d.sources || [];
    const srcTotal = srcs.reduce((s, x) => s + n(x.c), 0);
    $('#tfSourceTotal').textContent = srcTotal ? `共 ${fmt(srcTotal)} 次访问` : '';
    $('#tfSources').innerHTML = srcs.length
      ? srcs
          .slice(0, 12)
          .map((x, i) => {
            const c = n(x.c);
            const pct = srcTotal ? Math.round((c / srcTotal) * 100) : 0;
            const name = x.n || SOURCE_TEXT[x.t] || x.t || '其他';
            const color = SOURCE_COLORS[i % SOURCE_COLORS.length];
            return `<div class="sgt-src-row" title="${esc(SOURCE_TEXT[x.t] || x.t || '')} · ${esc(name)} · ${fmt(c)} 次">
              <div class="sgt-src-info"><span><i style="background:${color}"></i>${esc(name)}</span><b>${pct}%</b></div>
              <div class="sgt-src-track"><div class="sgt-src-fill" style="width:${pct}%;background:${color}"></div></div>
            </div>`;
          })
          .join('')
      : '<div class="sgt-empty">暂无数据</div>';

    // 热门页面
    const tops = d.tops || [];
    $('#tfTops').innerHTML = tops.length
      ? tops
          .map((x, i) => `<tr><td class="sgt-rank">${i + 1}</td><td class="sgt-ellipsis" title="${esc(x.t || x.u || '')}">${esc(x.t || x.u || '(未知页面)')}</td><td style="text-align:right"><b>${fmt(x.c)}</b></td></tr>`)
          .join('')
      : '<tr><td colspan="3" class="table-empty">暂无真人访问</td></tr>';

    // 爬虫速览：3 个分类计数徽标 + 前 5 行
    const bots = d.bots || [];
    const botBadge = (label, bg, color, val) => `<div><span style="background:${bg};color:${color}">${label}</span><b>${fmt(val)}</b></div>`;
    const badges = `<div class="sgt-botbadges">
      ${botBadge('搜索引擎蜘蛛', '#dcfce7', '#15803d', k.spider)}
      ${botBadge('AI 爬虫', '#dbeafe', '#1d4ed8', k.ai)}
      ${botBadge('脚本 / 扫描', '#fee2e2', '#b91c1c', k.scanner)}
    </div>`;
    const botRows = bots.length
      ? `<table class="sgt-table sgt-mini"><tbody>${bots
          .slice(0, 5)
          .map((x) => `<tr><td class="sgt-ellipsis" title="${esc(x.n || '')}">${esc(x.n || '未知爬虫')} <span class="sgt-muted">${esc(TYPE_TEXT[x.t] || x.t || '')}</span></td><td style="text-align:right"><b>${fmt(x.c)}</b></td></tr>`)
          .join('')}</tbody></table>`
      : '<div class="sgt-empty">该时段没有蜘蛛 / AI 爬虫 / 扫描器记录</div>';
    $('#tfBots').innerHTML = badges + botRows;
  }

  // ---------- 渲染：站点浏览与访客（来自全站脚本的 page_view / page_visitor，只读） ----------

  function renderEngageOverview(d) {
    const today = d.today || {};
    const total = d.total || {};
    const set = (id, v) => {
      const el = $('#' + id);
      if (el) el.textContent = fmt(v);
    };
    set('tfETodayPv', today.pv);
    set('tfETodayUv', today.uv);
    set('tfETotalPv', total.pv);
    set('tfETotalUv', total.uv);

    const trend = Array.isArray(d.trend) ? d.trend : [];
    const box = $('#tfETrend');
    const peakEl = $('#tfETrendPeak');
    if (!box) return;
    if (!trend.length) {
      box.innerHTML = '<div class="sgt-empty">该时间段暂无浏览数据</div>';
      if (peakEl) peakEl.textContent = '';
      return;
    }
    const peak = Math.max(1, ...trend.map((x) => n(x.pv)));
    if (peakEl) peakEl.textContent = peak > 1 ? `峰值 ${fmt(peak)} 次` : '';
    box.innerHTML = trend
      .map((x, i) => {
        const isToday = i === trend.length - 1;
        const pv = n(x.pv);
        const ratio = pv ? Math.max(2, Math.round((pv / peak) * 100)) : 2;
        const label = isToday ? '今天' : String(x.day || '').slice(5);
        const tip = `${x.day} · ${pv} 次浏览 / ${n(x.uv)} 位访客`;
        return `<div class="sgt-bar-col" title="${esc(tip)}"><div class="sgt-bar" style="height:${ratio}%${pv ? '' : ';opacity:.25'}"></div><span>${esc(label)}</span></div>`;
      })
      .join('');
  }

  function renderEngagePager(data) {
    const pager = $('#tfEPager');
    const total = Number(data.total) || 0;
    state.engagePages = Math.max(1, Number(data.totalPages) || 1);
    state.engagePage = Math.max(1, Number(data.page) || 1);
    if (!pager) return;
    if (!total) {
      pager.hidden = true;
      return;
    }
    const info = $('#tfEPagerInfo');
    const num = $('#tfEPageNum');
    const prev = $('#tfEPrev');
    const next = $('#tfENext');
    if (info) info.textContent = `共 ${fmt(total)} 篇 · 每页 ${ENGAGE_PAGE_SIZE} 条`;
    if (num) num.textContent = `第 ${state.engagePage} / ${state.engagePages} 页`;
    if (prev) prev.disabled = state.engagePage <= 1;
    if (next) next.disabled = state.engagePage >= state.engagePages;
    pager.hidden = false;
  }

  let engagePageSeq = 0;

  async function loadEngagePages(page = state.engagePage) {
    const tbody = $('#tfERows');
    if (!tbody) return;
    const seq = ++engagePageSeq;
    const target = Math.max(1, Number(page) || 1);
    tbody.innerHTML = '<tr><td colspan="4" class="table-empty">加载中…</td></tr>';
    const data = await api(
      `/api/admin/engage/pages?range=${encodeURIComponent(state.engageRange)}&sort=${encodeURIComponent(state.engageSort)}&page=${target}&pageSize=${ENGAGE_PAGE_SIZE}`
    );
    if (seq !== engagePageSeq) return;
    renderEngagePager(data);
    const pages = data.pages || [];
    if (!pages.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="table-empty">还没有数据，接入脚本后自动开始统计</td></tr>';
      return;
    }
    const offset = (state.engagePage - 1) * ENGAGE_PAGE_SIZE;
    tbody.innerHTML = pages
      .map(
        (p, i) => `<tr>
          <td class="sgt-rank">${offset + i + 1}</td>
          <td><div class="sgt-page-title"><b title="${esc(p.title)}">${esc(p.title)}</b><code title="${esc(p.path)}">${esc(p.path)}</code></div></td>
          <td style="text-align:right"><b>${fmt(p.pv)}</b></td>
          <td style="text-align:right">${fmt(p.uv)}</td>
        </tr>`
      )
      .join('');
  }

  async function loadEngage() {
    try {
      const d = await api('/api/admin/engage/overview?days=14');
      renderEngageOverview(d);
      await loadEngagePages(state.engagePage);
    } catch (err) {
      toast((err && err.message) || '站点浏览数据加载失败', true);
    }
  }

  function jumpEngagePage(page) {
    const target = Number(page) || 0;
    if (target < 1 || target > state.engagePages || target === state.engagePage) return;
    loadEngagePages(target)
      .then(() => {
        const rows = $('#tfERows');
        const block = rows && rows.closest('.sgt-card');
        if (block) block.scrollIntoView({ behavior: 'smooth', block: 'start' });
      })
      .catch((err) => toast(err.message || '加载失败', true));
  }

  // ---------- 渲染：搜索词 ----------

  function renderSearch(d) {
    const k = d.kpi || {};
    $('#tfSearchKpi').innerHTML = [
      kpiCard('搜索次数', fmt(k.total), '区间内真人提交的搜索'),
      kpiCard('不同关键词', fmt(k.kw), '按小写归并去重'),
      kpiCard('无结果搜索', fmt(k.zero), '搜不到内容 = 写文章的缺口'),
      kpiCard('有价值关键词', fmt(k.star), '已标记的选题池'),
    ].join('');

    state.searchFilter = d.filter || 'all';
    const sf = $('#tfSearchFilter');
    if (sf) sf.value = state.searchFilter;

    const rows = d.rows || [];
    $('#tfSearchRows').innerHTML = rows.length
      ? rows
          .map((r) => {
            const starBtn = r.star
              ? `<button class="sgt-mini-btn sgt-mini-on" type="button" data-tf-act="search-flag" data-kw="${esc(r.kw)}" data-flag="unstar">取消有价值</button>`
              : `<button class="sgt-mini-btn" type="button" data-tf-act="search-flag" data-kw="${esc(r.kw)}" data-flag="star">有价值</button>`;
            return `<tr>
              <td class="sgt-kwcell"><b>${esc(r.kw)}</b>${r.star ? ' <span class="sgt-badge sgt-badge-star">有价值</span>' : ''}</td>
              <td style="text-align:right"><b>${fmt(r.c)}</b></td>
              <td style="text-align:right">${n(r.zero) > 0 ? `<span class="sgt-badge sgt-badge-zero">${fmt(r.zero)} 次</span>` : '<span class="sgt-muted">0</span>'}</td>
              <td class="sgt-nowrap">${fmtTime(r.last)}</td>
              <td class="sgt-nowrap sgt-kw-actions">${starBtn}<button class="sgt-mini-btn sgt-mini-danger" type="button" data-tf-act="search-flag" data-kw="${esc(r.kw)}" data-flag="block">屏蔽</button></td>
            </tr>`;
          })
          .join('')
      : `<tr><td colspan="5" class="table-empty">${k.total ? '没有符合筛选条件的搜索词' : '还没有站内搜索记录，访客使用主题搜索后会自动出现'}</td></tr>`;

    const bd = d.blockDetail || {};
    const manual = Array.isArray(bd.manual) ? bd.manual : [];
    const auto = bd.auto && typeof bd.auto === 'object' ? bd.auto : {};
    const autoKeys = Object.keys(auto);
    $('#tfBlockCount').textContent = `自动识别 ${autoKeys.length} 个 · 兜底 ${manual.length} 个`;
    const autoOn = $('#tfAutoOn');
    if (autoOn) {
      autoOn.textContent = d.autoBlockOn ? '已开启' : '已关闭';
      autoOn.className = 'sgt-badge ' + (d.autoBlockOn ? 'sgt-badge-star' : 'sgt-badge-zero');
    }
    $('#tfAutoBlocks').innerHTML = autoKeys.length
      ? autoKeys
          .map(
            (w) =>
              `<span class="sgt-chip sgt-chip-auto"><span>${esc(w)}</span><em class="sgt-chip-cat">${esc(auto[w])}</em></span>`
          )
          .join('')
      : '<span class="sgt-muted">暂未识别到屏蔽词</span>';

    const manualBox = $('#tfManualBlocks');
    if (manualBox) {
      manualBox.innerHTML = manual.length
        ? manual
            .map(
              (w) =>
                `<span class="sgt-chip"><span>${esc(w)}</span><button type="button" title="移除该兜底屏蔽词并恢复相关记录" data-tf-act="search-flag" data-kw="${esc(w)}" data-flag="unblock">×</button></span>`
            )
            .join('')
        : '<span class="sgt-muted">暂无兜底屏蔽词</span>';
    }

    const ref = d.refKw || [];
    $('#tfRefKw').innerHTML = ref.length
      ? ref.map((x) => `<span class="sgt-chip sgt-chip-auto"><span>${esc(x.kw)}</span><em class="sgt-chip-cat">${fmt(x.c)} 次</em></span>`).join('')
      : '<span class="sgt-muted">暂无外站搜索词</span>';
  }

  // ---------- 渲染：关键词词库 ----------

  function renderKwlib(d) {
    const k = d.kpi || {};
    $('#tfKwKpi').innerHTML = [
      kpiCard('词库总词数', fmt(k.total), n(d.blocked) > 0 ? `已隐藏 ${fmt(d.blocked)} 个屏蔽词` : '正常搜索词自动入库'),
      kpiCard('待写选题', fmt(k.todo), `其中无结果缺口 ${fmt(k.zero)} 个`),
      kpiCard('重点选题', fmt(k.star), '已标记优先创作'),
      kpiCard('已写收录', fmt(k.done), '已产出文章的选题'),
    ].join('');

    state.kwKs = (d.filter && d.filter.ks) || 'all';
    state.kwKc = (d.filter && d.filter.kc) || '';
    const ks = $('#tfKwKs');
    if (ks) ks.value = state.kwKs;

    const cats = d.categories || [];
    const catCounts = d.catCounts || {};
    const kc = $('#tfKwKc');
    if (kc) {
      kc.innerHTML =
        '<option value="">全部分类</option>' +
        cats.map((c) => `<option value="${esc(c)}">${esc(c)}（${n(catCounts[c])}）</option>`).join('');
      kc.value = state.kwKc;
    }
    const nc = $('#tfKwNewCat');
    if (nc) {
      nc.innerHTML = '<option value="">自动分类</option>' + cats.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    }

    const top = d.top || [];
    $('#tfKwIdeas').innerHTML = top.length
      ? top
          .map((r, i) => {
            const ideas = (r.ideas || []).map((t) => `<span>${esc(t)}</span>`).join('');
            return `<div class="sgt-idea-row">
              <div class="sgt-rank${i < 3 ? ' sgt-rank-top' : ''}">${i + 1}</div>
              <div class="sgt-idea-main">
                <div class="sgt-idea-kw"><b>${esc(r.keyword)}</b><span class="sgt-cat-tag">${esc(r.category || '未分类')}</span>${n(r.zero) > 0 ? `<span class="sgt-badge sgt-badge-zero">无结果 ${fmt(r.zero)} 次</span>` : ''}<span class="sgt-muted">搜索 ${fmt(r.hits)} 次</span></div>
                <div class="sgt-idea-titles">建议标题：${ideas || '<span>暂无建议标题</span>'}</div>
              </div>
            </div>`;
          })
          .join('')
      : '<div class="sgt-empty">还没有待写选题：访客在站内搜索后，关键词会进入词库并给出创作方向</div>';

    const rows = d.rows || [];
    $('#tfKwRows').innerHTML = rows.length
      ? rows
          .map((r) => {
            const status = n(r.status);
            const catOpts = cats
              .map((c) => `<option value="${esc(c)}"${c === r.category ? ' selected' : ''}>${esc(c)}</option>`)
              .join('');
            const stCls = status === 1 ? 'sgt-st-done' : status === 2 ? 'sgt-st-ignore' : r.star ? 'sgt-st-star' : '';
            const stText = status === 1 ? '已写' : status === 2 ? '已忽略' : r.star ? '重点选题' : '待写';
            return `<tr>
              <td class="sgt-kwcell"><b>${esc(r.keyword)}</b>${r.source === 'manual' ? ' <span class="sgt-cat-tag sgt-cat-manual">手动</span>' : ''}${r.star ? ' <span class="sgt-badge sgt-badge-star">重点</span>' : ''}</td>
              <td><select class="sgt-mini-select" data-tf-cat="${esc(r.norm)}" aria-label="修改分类">${catOpts}</select></td>
              <td style="text-align:right"><b>${fmt(r.hits)}</b></td>
              <td style="text-align:right">${n(r.zero) > 0 ? `<span class="sgt-badge sgt-badge-zero">${fmt(r.zero)} 次</span>` : '<span class="sgt-muted">0</span>'}</td>
              <td class="sgt-nowrap"><span class="sgt-st-tag${stCls ? ' ' + stCls : ''}">${stText}</span></td>
              <td class="sgt-nowrap">${fmtTime(r.last_time)}</td>
              <td class="sgt-nowrap sgt-kw-actions">
                <button class="sgt-mini-btn${r.star ? ' sgt-mini-on' : ''}" type="button" data-tf-act="kw-flag" data-kw="${esc(r.keyword)}" data-flag="${r.star ? 'unstar' : 'star'}">${r.star ? '取消重点' : '重点选题'}</button>
                <button class="sgt-mini-btn" type="button" data-tf-act="kw-flag" data-kw="${esc(r.keyword)}" data-flag="${status === 1 ? 'unwrite' : 'write'}">${status === 1 ? '恢复待写' : '已写'}</button>
                <button class="sgt-mini-btn${status === 2 ? ' sgt-mini-on' : ''}" type="button" data-tf-act="kw-flag" data-kw="${esc(r.keyword)}" data-flag="${status === 2 ? 'unignore' : 'ignore'}">${status === 2 ? '恢复' : '忽略'}</button>
                <button class="sgt-mini-btn sgt-mini-danger" type="button" data-tf-act="kw-del" data-kw="${esc(r.keyword)}">删除</button>
              </td>
            </tr>`;
          })
          .join('')
      : '<tr><td colspan="7" class="table-empty">没有符合条件的关键词</td></tr>';
  }

  // ---------- 渲染：会话分析 ----------

  function sessionPageRows(list) {
    const rows = list || [];
    if (!rows.length) return '<tr><td colspan="3" class="table-empty">暂无数据</td></tr>';
    return rows
      .map((x, i) => `<tr><td class="sgt-rank">${i + 1}</td><td class="sgt-ellipsis" title="${esc(x.t || x.u || '')}">${esc(x.t || x.u || '(未知页面)')}</td><td style="text-align:right"><b>${fmt(x.c)}</b></td></tr>`)
      .join('');
  }

  function renderSessions(d) {
    const k = d.kpi || {};
    $('#tfSessionKpi').innerHTML = [
      kpiCard('会话数', fmt(k.sessions), '30 分钟无操作算新会话'),
      kpiCard('跳出率', k.bounceRate == null ? '—' : `${k.bounceRate}%`, '只看 1 页就离开的会话占比'),
      kpiCard('平均停留', k.avgDwellText || '—', '会话时长合计 / 会话数'),
      kpiCard('人均页数', k.avgPages == null ? '—' : k.avgPages, '真人浏览 / 会话'),
    ].join('');

    $('#tfEntryPages').innerHTML = sessionPageRows(d.entryPages);
    $('#tfExitPages').innerHTML = sessionPageRows(d.exitPages);

    const dw = d.dwellPages || [];
    $('#tfDwellPages').innerHTML = dw.length
      ? dw
          .map(
            (x, i) => `<tr><td class="sgt-rank">${i + 1}</td><td class="sgt-ellipsis" title="${esc(x.t || x.u || '')}">${esc(x.t || x.u || '(未知页面)')}</td><td style="text-align:right" class="sgt-muted">${fmt(x.pv)}</td><td style="text-align:right"><b>${fmtDur(x.avg_d)}</b></td><td style="text-align:right" class="sgt-muted">${fmtDur(x.max_d)}</td></tr>`
          )
          .join('')
      : '<tr><td colspan="5" class="table-empty">暂无停留数据（访客停留满 1 秒并离开 / 切页后才会记录）</td></tr>';

    const reg = d.regions || [];
    $('#tfRegions').innerHTML = reg.length
      ? reg.map((x, i) => `<tr><td class="sgt-rank">${i + 1}</td><td>${esc(x.r)}</td><td style="text-align:right"><b>${fmt(x.pv)}</b></td><td style="text-align:right" class="sgt-muted">${fmt(x.uv)}</td></tr>`).join('')
      : '<tr><td colspan="4" class="table-empty">暂无地域数据（可在设置中开启离线地域解析）</td></tr>';

    const ev = d.events || [];
    $('#tfEvents').innerHTML = ev.length
      ? ev
          .map((x) => {
            const isDl = x.ty === 'dl';
            return `<tr><td class="sgt-nowrap"><span class="sgt-tag" style="background:${isDl ? '#7c3aed' : '#0891b2'}">${esc(isDl ? '下载' : '外链')}</span></td><td class="sgt-ellipsis" title="${esc(x.target)}">${esc(x.target)}</td><td style="text-align:right"><b>${fmt(x.c)}</b></td><td style="text-align:right" class="sgt-muted">${fmt(x.uv)}</td></tr>`;
          })
          .join('')
      : '<tr><td colspan="4" class="table-empty">暂无外链点击或下载事件</td></tr>';
  }

  // ---------- 渲染：访问明细 ----------

  function renderDetail(d) {
    state.detailPage = n(d.page) || 1;
    state.detailPages = Math.max(1, n(d.totalPages) || 1);
    const info = $('#tfDetailInfo');
    if (info) info.textContent = `共 ${fmt(d.total)} 条记录`;

    const rows = d.rows || [];
    $('#tfDetailRows').innerHTML = rows.length
      ? rows
          .map((r) => {
            const type = r.ua_type || 'human';
            const srcName = r.source_name || SOURCE_TEXT[r.source_type] || r.source_type || '直接访问';
            const dev = [r.browser, r.os, r.device].filter((x) => x && x !== '-').join(' / ') || '—';
            const refExtra = r.ref_kw ? `<span class="sgt-sub-cell">外站搜索词：${esc(r.ref_kw)}</span>` : '';
            const pageName = r.title || r.url || '(未知页面)';
            return `<tr>
              <td class="sgt-nowrap">${fmtTime(r.ts)}</td>
              <td class="sgt-nowrap"><span class="sgt-tag" style="background:${TYPE_COLORS[type] || '#64748b'}">${esc(TYPE_TEXT[type] || type)}</span>${r.bot_name ? `<span class="sgt-sub-cell">${esc(r.bot_name)}</span>` : ''}${r.js ? '' : '<span class="sgt-sub-cell">无 JS</span>'}</td>
              <td><code>${esc(String(r.uvid || '').slice(0, 12))}</code><span class="sgt-sub-cell">${esc(r.ip || '—')}</span></td>
              <td>${esc(srcName)}<span class="sgt-sub-cell">${esc(SOURCE_TEXT[r.source_type] || r.source_type || '')}</span></td>
              <td class="sgt-nowrap">${esc(r.region || '—')}</td>
              <td class="sgt-nowrap">${esc(dev)}</td>
              <td><div class="sgt-page-title"><b title="${esc(pageName)}">${esc(pageName)}</b><code title="${esc(r.url || '')}">${esc(r.url || '')}</code></div>${refExtra}</td>
              <td class="sgt-nowrap" style="text-align:right">${n(r.dwell) > 0 ? `${fmt(r.dwell)} 秒` : '—'}${n(r.scroll) > 0 ? `<span class="sgt-sub-cell">滚动 ${n(r.scroll)}%</span>` : ''}</td>
            </tr>`;
          })
          .join('')
      : '<tr><td colspan="8" class="table-empty">该时段暂无访问明细</td></tr>';

    const pager = $('#tfDetailPager');
    if (pager) pager.hidden = state.detailPages <= 1;
    const pinfo = $('#tfDetailPagerInfo');
    if (pinfo) pinfo.textContent = `共 ${fmt(d.total)} 条记录`;
    const pnum = $('#tfDetailPageNum');
    if (pnum) pnum.textContent = `第 ${state.detailPage} / ${state.detailPages} 页`;
    const prev = $('#tfDetailPrev');
    const next = $('#tfDetailNext');
    if (prev) prev.disabled = state.detailPage <= 1;
    if (next) next.disabled = state.detailPage >= state.detailPages;
  }

  // ---------- 渲染：蜘蛛爬虫 / 多站汇总 ----------

  function renderBots(d) {
    const t = d.totals || {};
    $('#tfBotKpi').innerHTML = [
      kpiCard('蜘蛛', fmt(t.spider), '搜索引擎蜘蛛'),
      kpiCard('AI 爬虫', fmt(t.ai), 'GPT / Claude 等 AI 抓取'),
      kpiCard('扫描器', fmt(t.scanner), '脚本 / 扫描'),
      kpiCard('总请求', fmt(t.pv), `真人浏览 ${fmt(t.human)}`),
    ].join('');

    const rows = d.rows || [];
    $('#tfBotRows').innerHTML = rows.length
      ? rows
          .map((x, i) => {
            const ty = x.t || 'spider';
            return `<tr><td class="sgt-rank">${i + 1}</td><td><b>${esc(x.n || '未知爬虫')}</b></td><td><span class="sgt-tag" style="background:${TYPE_COLORS[ty] || '#f59e0b'}">${esc(TYPE_TEXT[ty] || ty)}</span></td><td style="text-align:right"><b>${fmt(x.c)}</b></td></tr>`;
          })
          .join('')
      : '<tr><td colspan="4" class="table-empty">该时段没有爬虫记录</td></tr>';
  }

  function renderPeers(d) {
    const rows = d.rows || [];
    const info = $('#tfPeersInfo');
    if (info) {
      info.textContent = rows.length
        ? `${d.label || ''} · ${rows.length} 个站点${d.updatedAt ? ` · 最近上报 ${fmtTime(d.updatedAt)}` : ''}`
        : d.label || '';
    }
    $('#tfPeerRows').innerHTML = rows.length
      ? rows
          .map((x) => {
            const ses = n(x.sessions);
            const br = ses > 0 ? `${Math.round((n(x.bounces) / ses) * 1000) / 10}%` : '—';
            const avg = ses > 0 ? fmtDur(Math.round(n(x.dwell) / ses)) : '—';
            return `<tr>
              <td><b>${esc(x.label || x.site)}</b><br><span class="sgt-muted">${esc(x.site)}</span></td>
              <td class="sgt-nowrap">${x.last_date ? esc(x.last_date) : '—'}</td>
              <td style="text-align:right">${fmt(x.days)}</td>
              <td style="text-align:right"><b>${fmt(x.pv)}</b></td>
              <td style="text-align:right">${fmt(x.uv)}</td>
              <td style="text-align:right">${fmt(x.humans)}</td>
              <td style="text-align:right">${fmt(x.sessions)}</td>
              <td style="text-align:right">${br}</td>
              <td style="text-align:right">${avg}</td>
              <td style="text-align:right" class="sgt-muted">${fmt(x.spider)} / ${fmt(x.ai)} / ${fmt(x.scanner)}</td>
            </tr>`;
          })
          .join('')
      : '<tr><td colspan="10" class="table-empty">还没有分站上报数据</td></tr>';
  }

  // ---------- 渲染：设置 ----------

  function renderSettings(s) {
    state.settings = s || {};
    const set = (sel, val) => {
      const el = $(sel);
      if (el) el.value = val == null ? '' : val;
    };
    const chk = (sel, val) => {
      const el = $(sel);
      if (el) el.checked = !!val;
    };
    chk('#tfSetEnabled', s.enabled);
    chk('#tfSetTrackBot', s.track_bot);
    chk('#tfSetDedupe', s.dedupe);
    chk('#tfSetGeo', s.geo_enabled);
    chk('#tfSetAutoBlock', s.auto_block);
    chk('#tfSetWebhookEnabled', s.webhook_enabled);
    set('#tfSetDedupeSecs', s.dedupe_secs);
    set('#tfSetRetain', s.retain_days);
    set('#tfSetIpMode', s.ip_mode);
    set('#tfSetSiteLabel', s.site_label);
    set('#tfSetSearchUrl', s.search_url);
    set('#tfSetWebhookType', s.webhook_type);
    set('#tfSetWebhookUrl', s.webhook_url);
    syncWebhookTypeUi();
    set('#tfSetHubUrl', s.hub_url);
    set('#tfSetHubToken', s.hub_token);

    const token = $('#tfTokenText');
    if (token) {
      if (token.tagName === 'INPUT' || token.tagName === 'TEXTAREA') token.value = s.api_token || '';
      else token.textContent = s.api_token || '';
    }
    const base = location.origin;
    const example = $('#tfApiExample');
    if (example) {
      example.textContent = `curl -H "X-Traffic-Token: ${s.api_token || ''}" "${base}/api/t/api?action=overview&range=7d"`;
    }

    const geo = s.geo || {};
    const gs = $('#tfGeoStatus');
    if (gs) {
      gs.textContent = geo.available
        ? `离线地域库已就绪（${(n(geo.size) / 1048576).toFixed(1)} MB）`
        : '离线地域库不可用，地域统计将为空';
    }

  }

  function syncWebhookTypeUi() {
    const typeEl = $('#tfSetWebhookType');
    const field = $('#tfSetWebhookUrlField');
    if (!typeEl || !field) return;
    field.hidden = typeEl.value === 'email';
  }

  async function saveSettings(e) {
    if (e) e.preventDefault();
    const btn = $('#tfSaveBtn');
    if (btn) btn.disabled = true;
    try {
      const body = {
        enabled: $('#tfSetEnabled').checked,
        track_bot: $('#tfSetTrackBot').checked,
        dedupe: $('#tfSetDedupe').checked,
        geo_enabled: $('#tfSetGeo').checked,
        auto_block: $('#tfSetAutoBlock').checked,
        webhook_enabled: $('#tfSetWebhookEnabled').checked,
        dedupe_secs: Number($('#tfSetDedupeSecs').value) || 60,
        retain_days: Number($('#tfSetRetain').value) || 0,
        ip_mode: $('#tfSetIpMode').value,
        site_label: $('#tfSetSiteLabel').value,
        search_url: $('#tfSetSearchUrl').value,
        webhook_type: $('#tfSetWebhookType').value,
        webhook_url: $('#tfSetWebhookUrl').value,
        hub_url: $('#tfSetHubUrl').value,
        hub_token: $('#tfSetHubToken').value,
      };
      const out = await api('/api/admin/traffic/settings', { method: 'PUT', body });
      renderSettings(out);
      toast('设置已保存');
      loadTab(state.tab, false);
    } catch (err) {
      toast(err.message || '保存失败', true);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // ---------- 数据加载 ----------

  let loadSeq = 0;

  const RANGE_TEXT = { today: '今天', yesterday: '昨天', '7d': '近 7 天', '30d': '近 30 天', all: '全部', custom: '自定义' };

  function syncRangeUi() {
    $$('#tfRangeSeg [data-tf-range]', panel).forEach((b) => {
      b.classList.toggle('on', b.dataset.tfRange === state.range);
    });
    const label = $('#tfRangeLabel');
    if (label) {
      label.textContent =
        state.range === 'custom'
          ? `${state.start || ''} 至 ${state.end || ''} · 自定义`
          : `${RANGE_TEXT[state.range] || ''} · 实时统计`;
    }
  }

  function setRange(range) {
    if (!['today', 'yesterday', '7d', '30d', 'all'].includes(range)) return;
    state.range = range;
    state.detailPage = 1;
    syncRangeUi();
    loadTab(state.tab, true);
  }

  async function loadTab(tab, force) {
    const t = TABS.includes(tab) ? tab : 'overview';
    state.tab = t;
    $$('.tf-tab', panel).forEach((b) => {
      const active = b.dataset.tfTab === t;
      b.classList.toggle('is-active', active);
      b.classList.toggle('on', active);
    });
    $$('.tf-pane', panel).forEach((p) => {
      p.hidden = p.dataset.tfPane !== t;
    });

    const rangeBar = $('#tfRangeBar');
    const showRange = !!RANGE_TABS[t];
    if (rangeBar) rangeBar.hidden = !showRange;
    syncRangeUi();

    const seq = ++loadSeq;
    try {
      if (t === 'overview') {
        const [d] = await Promise.all([
          api('/api/admin/traffic/overview?' + rangeParams()),
          loadEngage(),
        ]);
        if (seq === loadSeq) renderOverview(d);
      } else if (t === 'search') {
        const d = await api('/api/admin/traffic/search?' + rangeParams({ sf: state.searchFilter }));
        if (seq === loadSeq) renderSearch(d);
      } else if (t === 'kwlib') {
        const q = new URLSearchParams();
        q.set('ks', state.kwKs);
        if (state.kwKc) q.set('kc', state.kwKc);
        const d = await api('/api/admin/traffic/kwlib?' + q.toString());
        if (seq === loadSeq) renderKwlib(d);
      } else if (t === 'sessions') {
        const d = await api('/api/admin/traffic/sessions?' + rangeParams());
        if (seq === loadSeq) renderSessions(d);
      } else if (t === 'detail') {
        if (force) state.detailPage = 1;
        const d = await api('/api/admin/traffic/detail?' + rangeParams({ page: state.detailPage }));
        if (seq === loadSeq) renderDetail(d);
      } else if (t === 'bots') {
        const d = await api('/api/admin/traffic/bots?' + rangeParams());
        if (seq === loadSeq) renderBots(d);
      } else if (t === 'peers') {
        const d = await api('/api/admin/traffic/peers?' + rangeParams());
        if (seq === loadSeq) renderPeers(d);
      } else if (t === 'settings') {
        const d = await api('/api/admin/traffic/settings');
        if (seq === loadSeq) renderSettings(d);
      }
    } catch (err) {
      if (seq === loadSeq) toast(err.message || '加载失败', true);
    }
  }

  // ---------- 操作 ----------

  async function handleAction(btn) {
    const act = btn.dataset.tfAct;
    const kw = btn.dataset.kw || '';
    const flag = btn.dataset.flag || '';
    try {
      if (act === 'search-flag') {
        if (
          flag === 'block' &&
          !await uiConfirm(`手动屏蔽「${kw}」？自动识别已覆盖常见敏感 / 广告 / 垃圾词，这里仅作个别兜底：屏蔽后不再记录该词，搜索也会被拦截。`)
        ) {
          return;
        }
        await post('/api/admin/traffic/search/flag', { kw, flag });
        loadTab('search', true);
      } else if (act === 'auto-sweep') {
        await post('/api/admin/traffic/auto-sweep', {});
        loadTab('search', true);
      } else if (act === 'auto-clear') {
        if (!await uiConfirm('清空自动识别记录并恢复被隐藏的历史搜索记录？自动识别规则仍然生效，新搜索会继续自动拦截。')) return;
        await post('/api/admin/traffic/search/clear-auto', {});
        loadTab('search', true);
      } else if (act === 'kw-flag') {
        if (flag === 'ignore' && !await uiConfirm(`忽略「${kw}」？之后不再出现在发文方向。`)) return;
        await post('/api/admin/traffic/kwlib/flag', { kw, flag });
        loadTab('kwlib', true);
      } else if (act === 'kw-del') {
        if (!await uiConfirm(`从词库删除「${kw}」？之后若再被搜索会重新入库。`)) return;
        await post('/api/admin/traffic/kwlib/del', { kw });
        loadTab('kwlib', true);
      } else if (act === 'kw-add') {
        const input = $('#tfKwNew');
        const catSel = $('#tfKwNewCat');
        const word = input ? input.value.trim() : '';
        if (!word) {
          toast('请输入要加入词库的关键词', true);
          return;
        }
        await post('/api/admin/traffic/kwlib/add', { kw: word, cat: catSel ? catSel.value : '' });
        if (input) input.value = '';
        loadTab('kwlib', true);
      } else if (act === 'detail-export') {
        window.location.href = '/api/admin/traffic/detail.csv?' + rangeParams();
      } else if (act === 'detail-prev') {
        if (state.detailPage <= 1) return;
        state.detailPage -= 1;
        loadTab('detail', false);
      } else if (act === 'detail-next') {
        if (state.detailPage >= state.detailPages) return;
        state.detailPage += 1;
        loadTab('detail', false);
      } else if (act === 'token-copy') {
        const tokEl = $('#tfTokenText');
        copyText((tokEl && (tokEl.value || tokEl.textContent)) || '', '已复制 API 令牌');
      } else if (act === 'token-regen') {
        if (!await uiConfirm('重置后旧令牌立即失效，已用旧令牌的接口调用和多站上报都需要更新。继续？')) return;
        const out = await api('/api/admin/traffic/token/regen', { method: 'POST', body: {} });
        renderSettings(out.settings || out);
        toast('令牌已重置');
      } else if (act === 'webhook-test') {
        btn.disabled = true;
        try {
          await post('/api/admin/traffic/webhook-test', {});
        } finally {
          btn.disabled = false;
        }
      } else if (act === 'hub-test') {
        btn.disabled = true;
        try {
          await post('/api/admin/traffic/hub-test', {});
        } finally {
          btn.disabled = false;
        }
      } else if (act === 'clear-bot') {
        if (!await uiConfirm('清空全部蜘蛛 / AI 爬虫 / 扫描器记录？该操作不可恢复。')) return;
        await post('/api/admin/traffic/clear', { scope: 'bot' });
      } else if (act === 'clear-old') {
        if (!await uiConfirm('按保留天数清理超期的原始明细？日汇总趋势与历史 KPI 会保留。')) return;
        await post('/api/admin/traffic/clear', { scope: 'old' });
      } else if (act === 'clear-all') {
        if (!await uiConfirm('清空全部访问明细、日汇总与互动事件？搜索词与关键词词库不受影响，且不可恢复。')) return;
        await post('/api/admin/traffic/clear', { scope: 'all' });
      } else if (act === 'reset-all') {
        const typed = await uiPrompt('将清空全部流量数据（访问明细、日汇总、搜索词、关键词词库、多站数据），且不可恢复。', {
          title: '重置全部流量数据',
          okText: '确认重置',
          placeholder: 'RESET',
          expect: 'RESET',
        });
        if (typed === null) return;
        if (typed.trim() !== 'RESET') {
          toast('输入不匹配，已取消', true);
          return;
        }
        await post('/api/admin/traffic/reset', { confirm: 'RESET' });
        loadTab('overview', true);
      }
    } catch (err) {
      toast(err.message || '操作失败', true);
    }
  }

  // ---------- 事件绑定（面板内统一委托） ----------

  panel.addEventListener('click', (e) => {
    const rangeBtn = e.target.closest('[data-tf-range]');
    if (rangeBtn) {
      setRange(rangeBtn.dataset.tfRange);
      return;
    }
    const tabBtn = e.target.closest('.tf-tab');
    if (tabBtn) {
      loadTab(tabBtn.dataset.tfTab, false);
      return;
    }
    const actBtn = e.target.closest('[data-tf-act]');
    if (actBtn) {
      handleAction(actBtn);
      return;
    }
    if (e.target.closest('#tfEPrev')) {
      jumpEngagePage(state.engagePage - 1);
      return;
    }
    if (e.target.closest('#tfENext')) {
      jumpEngagePage(state.engagePage + 1);
    }
  });

  panel.addEventListener('change', async (e) => {
    const t = e.target;
    if (!t) return;
    if (t.id === 'tfSearchFilter') {
      state.searchFilter = t.value || 'all';
      loadTab('search', true);
    } else if (t.id === 'tfKwKs') {
      state.kwKs = t.value || 'all';
      loadTab('kwlib', true);
    } else if (t.id === 'tfKwKc') {
      state.kwKc = t.value || '';
      loadTab('kwlib', true);
    } else if (t.id === 'tfSetWebhookType') {
      syncWebhookTypeUi();
    } else if (t.id === 'tfERange') {
      state.engageRange = t.value || '30d';
      state.engagePage = 1;
      loadEngagePages(1).catch((err) => toast((err && err.message) || '加载失败', true));
    } else if (t.id === 'tfESort') {
      state.engageSort = t.value || 'pv';
      state.engagePage = 1;
      loadEngagePages(1).catch((err) => toast((err && err.message) || '加载失败', true));
    } else if (t.dataset && t.dataset.tfCat) {
      try {
        await post('/api/admin/traffic/kwlib/cat', { kw: t.dataset.tfCat, cat: t.value });
        loadTab('kwlib', true);
      } catch (err) {
        toast(err.message || '修改分类失败', true);
        loadTab('kwlib', true);
      }
    }
  });

  const form = $('#tfSettingsForm');
  if (form) form.addEventListener('submit', saveSettings);

  const kwNew = $('#tfKwNew');
  if (kwNew) {
    kwNew.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const addBtn = panel.querySelector('[data-tf-act="kw-add"]');
      if (addBtn) handleAction(addBtn);
    });
  }

  const refreshBtn = $('#tfRefresh');
  if (refreshBtn) refreshBtn.addEventListener('click', () => loadTab(state.tab, false));

  const applyCustom = $('#tfApplyCustom');
  if (applyCustom) {
    applyCustom.addEventListener('click', () => {
      const s = ($('#tfStart') || {}).value || '';
      const e = ($('#tfEnd') || {}).value || '';
      if (!s || !e) {
        toast('请选择开始和结束日期', true);
        return;
      }
      if (s > e) {
        toast('开始日期不能晚于结束日期', true);
        return;
      }
      state.range = 'custom';
      state.start = s;
      state.end = e;
      state.detailPage = 1;
      syncRangeUi();
      loadTab(state.tab, true);
    });
  }

  // ---------- 对外入口 ----------

  function defaultCustomDates() {
    const now = new Date();
    const iso = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
    const s = $('#tfStart');
    const e = $('#tfEnd');
    if (s && !s.value) s.value = iso;
    if (e && !e.value) e.value = iso;
  }

  function show() {
    if (!state.shown) {
      state.shown = true;
      defaultCustomDates();
    }
    if (panel.hidden) return;
    loadTab(state.tab, false);
  }

  window.BmTrafficAdmin = {
    show,
    refresh: () => loadTab(state.tab, true),
  };

  // 兜底：脚本加载时若面板已经可见（已登录且 hash 为 #traffic），自动加载
  const boot = () => {
    const av = $('#adminView');
    if (panel && !panel.hidden && av && !av.hidden) show();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else setTimeout(boot, 0);
})();
