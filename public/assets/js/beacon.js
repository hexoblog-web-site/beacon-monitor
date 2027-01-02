/*!
 * Beacon — 博客统一接入脚本：调度各前端模块的协调者
 * 一行引入：<script src="https://你的状态页域名/beacon.js" defer></script>
 *
 * 一个出口装配全部前端能力，页面上有什么就加载什么：
 *   状态灯       默认开启（按需加载独立的 /status-widget.js 渲染：在脚本原位显示；
 *                页面有 [data-beacon-status] 挂载位则挂进去）                    data-no-status 关闭
 *   点赞 / 互动  默认开启（含文章浏览上报）                                             data-no-engage 关闭
 *   流量统计     默认开启（自动加载 /t.js）                                              data-no-traffic 关闭
 *   朋友圈       [data-moments] / [data-fcircle] / #fcircle / .fcircle 出现时按需加载
 *   友链墙       [data-friends] 出现时按需加载
 *   友链申请     [data-friend-apply] / [data-friendlink-apply] 出现时按需加载
 *
 * 旧入口（/status.js、/s.js、/api/status.js、/b.js、/api/beacon.js）仍指向本脚本；
 * 状态灯单独引入用 /status-widget.js；/e.js、/t.js、/e/*.js 仍可单独使用；重复引入不会重复初始化。
 */
(function () {
  'use strict';

  if (window.__beaconUnified) return;
  window.__beaconUnified = true;

  var script =
    document.currentScript ||
    (function () {
      var all = document.getElementsByTagName('script');
      // 本脚本的所有对外路径：/beacon.js、/status.js、/s.js、/api/status.js、/b.js、/api/beacon.js
      var re = /\/(?:api\/)?(?:status|s|beacon|b)\.js(\?|$)/;
      for (var i = all.length - 1; i >= 0; i -= 1) {
        if (re.test(all[i].src)) return all[i];
      }
      return null;
    })();

  function attr(name) {
    return script ? script.getAttribute(name) : null;
  }

  function hasAttr(name) {
    return Boolean(script && script.hasAttribute(name));
  }

  var SERVER = attr('data-server') || (script && script.src ? new URL(script.src).origin : '') || location.origin;
  SERVER = SERVER.replace(/\/+$/, '');

  // ---------- 按需模块加载 ----------

  var LOADED = {};

  function loadModule(key, file, attrs) {
    if (LOADED[key]) return;
    LOADED[key] = true;
    var tag = document.createElement('script');
    tag.src = SERVER + file;
    tag.async = true;
    tag.setAttribute('data-beacon-module', key);
    tag.setAttribute('data-server', SERVER);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (attrs[k] !== null && attrs[k] !== undefined && attrs[k] !== false) tag.setAttribute(k, attrs[k]);
      });
    }
    (document.head || document.documentElement).appendChild(tag);
  }

  function has(sel) {
    try {
      return Boolean(document.querySelector(sel));
    } catch (e) {
      return false;
    }
  }

  // ---------- 状态灯 ----------
  // 状态灯渲染交给独立的 /status-widget.js（默认按需加载，可单独引入），
  // 这里只负责把站长写在 beacon.js 上的 data-* 参数透传过去。

  var WIDGET_ATTRS = [
    'data-base',
    'data-monitor',
    'data-href',
    'data-target',
    'data-size',
    'data-text-pending',
    'data-text-unknown',
    'data-text-ok',
    'data-text-slow',
    'data-text-down',
    'data-text-maintenance',
  ];

  function loadStatusWidget() {
    var attrs = {};
    WIDGET_ATTRS.forEach(function (name) {
      attrs[name] = attr(name);
    });
    loadModule('status', '/status-widget.js', attrs);
  }


  // ---------- 装配 ----------

  function boot() {
    // ---- 1. 状态灯：默认开启，加载独立的 /status-widget.js 渲染 ----
    if (!hasAttr('data-no-status') && !window.StatusWidget) {
      loadStatusWidget();
    }

    // ---- 2. 点赞 / 互动（含站点浏览上报）；关掉的话由这里接管其余按需模块 ----
    var wantEngage = !hasAttr('data-no-engage');
    if (wantEngage && !window.BeaconEngage) {
      // 流量模块由统一入口负责，避免 engage 与入口各拉一次
      loadModule('engage', '/e.js', { 'data-no-traffic': '1' });
    } else if (!wantEngage) {
      if (has('[data-moments],[data-fcircle],#fcircle,.fcircle')) loadModule('moments', '/e/moments.js');
      if (has('[data-friends]')) loadModule('friends', '/e/friends.js');
      if (has('[data-friend-apply],[data-friendlink-apply]')) loadModule('apply', '/e/apply.js');
    }

    // ---- 3. 流量统计：默认开启 ----
    if (
      !hasAttr('data-no-traffic') &&
      !window.__bmTraffic &&
      !document.querySelector('script[src*="/t.js"], script[src*="/traffic.js"]')
    ) {
      loadModule('traffic', '/t.js', {
        'data-results-selector': attr('data-traffic-results') || attr('data-results-selector'),
        'data-search-params': attr('data-search-params'),
        'data-ignore': attr('data-ignore'),
        'data-debug': attr('data-debug') !== null ? '' : null,
      });
    }
  }

  window.Beacon = window.Status = {
    version: '1.1.0',
    server: SERVER,
    modules: LOADED,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
