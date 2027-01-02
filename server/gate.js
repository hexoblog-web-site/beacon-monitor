'use strict';

/**
 * 有界并发闸门：限制同一类任务的同时执行数、排队长度与排队等待时间。
 *
 * 用于所有由公开流量触发的对外请求（域名真实性校验、站点信息识别），
 * 防止大量并发把 Node 连接池 / 对方站点 / 本机资源打满：
 *   - 超过并发上限 → 排队，最多排 maxQueue 个
 *   - 队列也满 → 立即以 GATE_BUSY 拒绝
 *   - 排队超过 waitTimeoutMs → 以 GATE_TIMEOUT 拒绝并移出队列
 *   - 任务成功 / 失败都会释放槽位，不会因为异常漏释放
 */

function gateError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function createGate({ concurrency = 4, maxQueue = 32, waitTimeoutMs = 8000 } = {}) {
  const limit = Math.max(1, Math.floor(Number(concurrency) || 1));
  const queueLimit = Math.max(0, Math.floor(Number(maxQueue) || 0));
  const waitMs = Math.max(50, Math.floor(Number(waitTimeoutMs) || 8000));
  const queue = [];
  let running = 0;

  function start(item) {
    running += 1;
    Promise.resolve()
      .then(item.fn)
      .then(
        (value) => {
          // 先释放槽位再交付结果：调用方拿到结果时 snapshot 已是最新值
          running -= 1;
          pump();
          item.resolve(value);
        },
        (err) => {
          running -= 1;
          pump();
          item.reject(err);
        }
      );
  }

  function pump() {
    while (running < limit && queue.length) {
      const item = queue.shift();
      clearTimeout(item.timer);
      start(item);
    }
  }

  function run(fn) {
    if (typeof fn !== 'function') {
      return Promise.reject(new TypeError('gate.run 需要一个函数'));
    }
    return new Promise((resolve, reject) => {
      if (running < limit) {
        start({ fn, resolve, reject });
        return;
      }
      if (queue.length >= queueLimit) {
        reject(gateError('当前请求过多，请稍后再试', 'GATE_BUSY'));
        return;
      }
      const item = { fn, resolve, reject, timer: null };
      item.timer = setTimeout(() => {
        const index = queue.indexOf(item);
        if (index >= 0) queue.splice(index, 1);
        reject(gateError('当前请求较多，排队超时，请稍后再试', 'GATE_TIMEOUT'));
      }, waitMs);
      queue.push(item);
    });
  }

  function snapshot() {
    return { running, queued: queue.length, concurrency: limit, maxQueue: queueLimit };
  }

  return { run, snapshot };
}

module.exports = { createGate };
