'use strict';

/**
 * 内容运营三个独立面板（独立脚本）
 * 收录提交（indexpush）/ 友链巡检（friendinspect）/ 运营周报（report）
 * 入口：window.BmContentAdmin.show(panelKey)（admin.js 的 activatePanel 切到对应面板时调用）
 */
(() => {
  const { $, esc, fmtNum, toast, api } = window.BmAdminShared;
  if (!$('#panel-indexpush') || !$('#panel-friendinspect') || !$('#panel-report')) return;

  const state = { idx: null, ins: null, rep: null, busy: false };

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

  async function loadIndex() {
    try {
      state.idx = await api('/api/admin/index');
      renderIndex();
    } catch (err) {
      toast(err.message, true);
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

    $('#idxSite').value = d.config.site || '';
    $('#idxSite').placeholder = d.site ? `默认取自站点设置：${d.site}` : 'https://www.example.com';
    $('#idxSitemap').value = d.config.sitemap || '';
    $('#idxBaidu').value = d.config.baidu_token || '';
    $('#idxBing').value = d.config.bing_key || '';
    $('#idxAuto').checked = d.config.auto !== false;
    setSelect($('#idxInterval'), d.config.interval_hours || 6);

    const parts = [];
    if (d.site) {
      parts.push(
        `当前站点：${d.site}${d.config.site ? '' : '（取自站点设置）'}${d.sitemap ? ` · sitemap：${d.sitemap}` : ''}`
      );
    } else {
      parts.push('尚未确定站点地址：请填写上方「站点地址」，或到「站点设置」填写站点网址');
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

  $('#idxSaveBtn').addEventListener('click', async () => {
    try {
      state.idx = await api('/api/admin/index/config', {
        method: 'PUT',
        body: {
          site: $('#idxSite').value.trim(),
          sitemap: $('#idxSitemap').value.trim(),
          baidu_token: $('#idxBaidu').value.trim(),
          bing_key: $('#idxBing').value.trim(),
          auto: $('#idxAuto').checked,
          interval_hours: Number($('#idxInterval').value) || 6,
        },
      });
      renderIndex();
      toast('收录设置已保存');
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

  // ---------- 友链巡检 ----------

  async function loadIns() {
    try {
      state.ins = await api('/api/admin/friend-inspect');
      renderIns();
    } catch (err) {
      toast(err.message, true);
    }
  }

  function certCell(l, threshold) {
    if (l.cert_days == null) return tag('—', '#94a3b8', '非 HTTPS 或未读到证书');
    const days = Number(l.cert_days);
    const color = days <= 0 ? '#dc2626' : days <= threshold ? '#d97706' : '#16a34a';
    return tag(days <= 0 ? `已过期 ${Math.abs(days)} 天` : `剩余 ${days} 天`, color, l.cert_expires_at ? `到期：${fmtTimeMs(l.cert_expires_at)}` : '');
  }

  function renderIns() {
    const d = state.ins;
    if (!d) return;
    const s = d.stats || {};
    const cfg = d.config || {};
    $('#insKpis').innerHTML = [
      kpi('已通过友链', fmtNum(s.total || 0), `正常 ${fmtNum(s.alive || 0)} 个`),
      kpi('无法访问', fmtNum(s.down || 0), s.down ? '对方站点打不开' : '都能访问', s.down ? 'down' : ''),
      kpi('未互链', fmtNum(s.unlinked || 0), s.unlinked ? '对方首页找不到本站' : '互链正常', s.unlinked ? 'down' : ''),
      kpi('证书临期', fmtNum(s.cert_expiring || 0), `${cfg.cert_alert_days || 14} 天内到期`),
      kpi(
        '上次巡检',
        cfg.last ? fmtAgo(cfg.last) : '未巡检',
        d.last && d.last.ok ? `检查 ${d.last.checked || 0} 个 · 新异常 ${d.last.new_issues || 0} 个` : '开启后自动巡检',
        '',
        true
      ),
    ].join('');

    $('#insEnabled').checked = cfg.enabled !== false;
    setSelect($('#insHours'), cfg.hours || 24);
    $('#insCertDays').value = cfg.cert_alert_days || 14;

    const parts = [];
    if (d.last) {
      if (d.last.ok) {
        parts.push(
          `${fmtTimeMs(d.last.at)} 巡检 ${d.last.checked} 个：无法访问 ${d.last.down} 个，新异常 ${d.last.new_issues} 个` +
            (d.last.recovered ? `，恢复 ${d.last.recovered} 项` : '')
        );
        if (d.last.new_issues) {
          parts.push(d.last.notify_error ? `通知失败：${d.last.notify_error}` : `已通知 ${d.last.notified} 个渠道`);
        }
      } else {
        parts.push(`上次巡检失败：${d.last.error || '未知错误'}`);
      }
    } else {
      parts.push(cfg.enabled !== false ? `开启后每 ${cfg.hours || 24} 小时自动巡检一次` : '自动巡检已关闭，可手动点「立即巡检」');
    }
    if (!s.total) parts.push('还没有已通过的友链');
    $('#insLastHint').textContent = parts.join(' · ');

    const links = (d.links || []).slice().sort((a, b) => {
      const ai = (a.issues && a.issues.length ? 0 : 1) - (b.issues && b.issues.length ? 0 : 1);
      if (ai) return ai;
      if (a.site_state === 'down' && b.site_state !== 'down') return -1;
      if (b.site_state === 'down' && a.site_state !== 'down') return 1;
      return (a.checked_at || 0) - (b.checked_at || 0);
    });
    const tbody = $('#insRows');
    if (!links.length) {
      tbody.innerHTML =
        '<tr><td colspan="6" class="table-empty">还没有已通过的友链；到「友情链接」通过审核后这里会自动纳入巡检</td></tr>';
      return;
    }
    tbody.innerHTML = links
      .map((l) => {
        const site =
          l.site_state === 'ok'
            ? tag('可访问', '#16a34a')
            : l.site_state === 'down'
              ? tag('无法访问', '#dc2626', l.site_error || '')
              : tag('未检测', '#94a3b8');
        const mutual =
          l.mutual === 1
            ? tag('已互链', '#16a34a')
            : l.mutual === 0
              ? tag('未互链', '#dc2626')
              : tag('未检测', '#94a3b8');
        const issues = (l.issues || []).map((i) => i.text).join('；');
        return `<tr>
          <td>
            <div class="sgt-kwcell"><b>${esc(l.name)}</b></div>
            <a class="sgt-url" href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.url)}</a>
          </td>
          <td>${site}</td>
          <td>${mutual}</td>
          <td>${certCell(l, Number(cfg.cert_alert_days) || 14)}</td>
          <td>${issues ? `<span class="content-issue">${esc(issues)}</span>` : '<span class="content-ok-text">正常</span>'}</td>
          <td style="text-align:right"><button class="sgt-mini-btn" type="button" data-ins-check="${l.id}">重新检测</button></td>
        </tr>`;
      })
      .join('');
  }

  $('#insRows').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-ins-check]');
    if (!btn || btn.disabled) return;
    const id = btn.dataset.insCheck;
    btn.disabled = true;
    btn.textContent = '检测中…';
    try {
      const res = await api(`/api/admin/friends/${id}/check`, { method: 'POST' });
      toast(res.site === 'ok' ? (res.mutual === 0 ? '可访问，但未找到本站链接' : '检测完成') : `无法访问：${res.siteError || '请稍后重试'}`, res.site !== 'ok');
      await loadIns();
    } catch (err) {
      toast(err.message, true);
      btn.disabled = false;
      btn.textContent = '重新检测';
    }
  });

  $('#insSaveBtn').addEventListener('click', async () => {
    try {
      state.ins = await api('/api/admin/friend-inspect/config', {
        method: 'PUT',
        body: {
          enabled: $('#insEnabled').checked,
          hours: Number($('#insHours').value) || 24,
          cert_alert_days: Number($('#insCertDays').value) || 14,
        },
      });
      renderIns();
      toast('巡检设置已保存');
    } catch (err) {
      toast(err.message, true);
    }
  });

  $('#insRunBtn').addEventListener('click', async (e) => {
    if (state.busy) return;
    const btn = e.currentTarget;
    state.busy = true;
    btn.disabled = true;
    const old = btn.textContent;
    btn.textContent = '巡检中…';
    try {
      const res = await api('/api/admin/friend-inspect/run', { method: 'POST' });
      const r = res.result || {};
      if (r.busy) {
        toast('已有巡检正在进行，请稍候', true);
      } else if (!r.ok) {
        toast(r.error || '巡检失败', true);
      } else {
        const bits = [`检查 ${r.checked} 个友链`];
        if (r.new_issues) {
          bits.push(`发现 ${r.new_issues} 个新异常`);
          bits.push(r.notify_error ? `通知失败：${r.notify_error}` : r.notified ? `已通知 ${r.notified} 个渠道` : '未配置通知渠道');
        } else {
          bits.push('没有新异常');
        }
        if (r.recovered) bits.push(`恢复 ${r.recovered} 项`);
        toast(bits.join('，'));
      }
      if (res.overview) {
        state.ins = res.overview;
        renderIns();
      } else {
        await loadIns();
      }
    } catch (err) {
      toast(err.message, true);
    } finally {
      state.busy = false;
      btn.disabled = false;
      btn.textContent = old;
    }
  });

  // ---------- 运营周报 ----------

  async function loadRep() {
    try {
      state.rep = await api('/api/admin/report');
      renderRep();
    } catch (err) {
      toast(err.message, true);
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
    else if (panelKey === 'friendinspect') loadIns();
    else if (panelKey === 'report') loadRep();
  }

  window.BmContentAdmin = { show };
})();
