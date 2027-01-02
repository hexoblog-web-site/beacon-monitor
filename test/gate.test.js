'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGate } = require('../server/gate');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('gate: 并发不超过上限，任务失败也会释放槽位', async () => {
  const gate = createGate({ concurrency: 2, maxQueue: 4, waitTimeoutMs: 500 });
  let active = 0;
  let peak = 0;
  const job = (ms, fail) =>
    gate.run(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await sleep(ms);
      active -= 1;
      if (fail) throw new Error('boom');
      return ms;
    });
  const p1 = job(50);
  const p2 = job(50, true);
  const p3 = job(20);
  const results = await Promise.allSettled([p1, p2, p3]);
  assert.equal(peak, 2);
  assert.equal(results[0].status, 'fulfilled');
  assert.equal(results[1].status, 'rejected');
  assert.equal(results[2].status, 'fulfilled');
  assert.deepEqual(gate.snapshot(), { running: 0, queued: 0, concurrency: 2, maxQueue: 4 });
});

test('gate: 队列满时立即以 GATE_BUSY 拒绝，已排队任务不受影响', async () => {
  const gate = createGate({ concurrency: 1, maxQueue: 1, waitTimeoutMs: 1000 });
  const blocker = deferred();
  const p1 = gate.run(() => blocker.promise);
  const p2 = gate.run(() => 'queued');
  await assert.rejects(
    () => gate.run(() => 'third'),
    (err) => err.code === 'GATE_BUSY' && /当前请求过多/.test(err.message)
  );
  assert.equal(gate.snapshot().queued, 1);
  blocker.resolve('first');
  assert.equal(await p1, 'first');
  assert.equal(await p2, 'queued');
  assert.equal(gate.snapshot().running, 0);
});

test('gate: 排队超时以 GATE_TIMEOUT 拒绝并移出队列，不泄漏槽位', async () => {
  const gate = createGate({ concurrency: 1, maxQueue: 1, waitTimeoutMs: 60 });
  const blocker = deferred();
  const p1 = gate.run(() => blocker.promise);
  const started = Date.now();
  const p2 = gate.run(() => 'late');
  await assert.rejects(
    () => p2,
    (err) => err.code === 'GATE_TIMEOUT' && /排队超时/.test(err.message)
  );
  assert.ok(Date.now() - started >= 40, '应在等待窗口后才拒绝');
  assert.equal(gate.snapshot().queued, 0);
  blocker.resolve('ok');
  assert.equal(await p1, 'ok');
  assert.equal(await gate.run(() => 'after'), 'after');
  assert.deepEqual(
    { running: gate.snapshot().running, queued: gate.snapshot().queued },
    { running: 0, queued: 0 }
  );
});

test('gate: 同步抛错 / 非函数参数 / maxQueue=0 均正确拒绝且不卡死', async () => {
  const gate = createGate({ concurrency: 1, maxQueue: 0, waitTimeoutMs: 100 });
  await assert.rejects(
    () =>
      gate.run(() => {
        throw new Error('sync boom');
      }),
    /sync boom/
  );
  assert.equal(gate.snapshot().running, 0);
  assert.equal(await gate.run(() => 42), 42);
  await assert.rejects(() => gate.run('not fn'), TypeError);

  const blocker = deferred();
  const p = gate.run(() => blocker.promise);
  await assert.rejects(
    () => gate.run(() => 'nope'),
    (err) => err.code === 'GATE_BUSY'
  );
  blocker.resolve('done');
  assert.equal(await p, 'done');
  assert.equal(gate.snapshot().running, 0);
});
