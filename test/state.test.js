/* 状态核的单测。不依赖浏览器，直接 `node --test test/` 跑。 */

const test = require('node:test');
const assert = require('node:assert');
const { createStore, PHASE, COVER, BOOT, ENV } = require('../state.js');

test('模态：同一时刻只允许一个，打开新的会替换旧的', () => {
  const s = createStore();
  assert.equal(s.currentOverlay(), null);

  assert.equal(s.openOverlay('helpOverlay'), true);
  assert.equal(s.currentOverlay(), 'helpOverlay');

  // 再开一个，旧的自动让位，不会叠两层
  assert.equal(s.openOverlay('scanOverlay'), true);
  assert.equal(s.currentOverlay(), 'scanOverlay');

  // 重复打开同一个不算状态变化
  assert.equal(s.openOverlay('scanOverlay'), false);
});

test('模态：带 id 关闭只关自己，不带 id 关当前', () => {
  const s = createStore();
  s.openOverlay('archiveOverlay');

  assert.equal(s.closeOverlay('renameOverlay'), false);
  assert.equal(s.currentOverlay(), 'archiveOverlay');

  assert.equal(s.closeOverlay('archiveOverlay'), true);
  assert.equal(s.currentOverlay(), null);

  // 已经关了再关返回 false
  assert.equal(s.closeOverlay(), false);
});

test('模态：空 id 不允许打开', () => {
  const s = createStore();
  assert.equal(s.openOverlay(''), false);
  assert.equal(s.openOverlay(null), false);
  assert.equal(s.currentOverlay(), null);
});

test('服务：stopped → starting → running', () => {
  const s = createStore({ now: 1000 });
  assert.equal(s.servicePhase('a'), PHASE.STOPPED);

  const ticket = s.beginServiceAction('a', 'start', { now: 1000 });
  assert.ok(ticket);
  assert.equal(s.servicePhase('a'), PHASE.STARTING);

  assert.equal(s.settleServiceAction(ticket, { ok: true, port: 5173, url: 'http://127.0.0.1:5173', now: 2000 }), true);
  assert.equal(s.servicePhase('a'), PHASE.RUNNING);
});

test('服务：重复点启动被拒绝，不会发第二次请求', () => {
  const s = createStore();
  const first = s.beginServiceAction('a', 'start', { now: 1000 });
  assert.ok(first);
  assert.equal(s.beginServiceAction('a', 'start', { now: 1100 }), null);
});

test('服务：运行中不能再启动，但可以停止；已停止不能再停止', () => {
  const s = createStore();
  const t = s.beginServiceAction('a', 'start', { now: 1000 });
  s.settleServiceAction(t, { ok: true, now: 1100 });

  assert.equal(s.servicePhase('a'), PHASE.RUNNING);
  // 运行中重复启动没有意义
  assert.equal(s.beginServiceAction('a', 'start', { now: 1200 }), null);
  // 运行中停止是合法操作
  assert.ok(s.beginServiceAction('a', 'stop', { now: 1300 }));

  const t2 = s.beginServiceAction('b', 'start', { now: 1000 });
  s.settleServiceAction(t2, { ok: false, error: 'x', now: 1100 });
  s.beginServiceAction('b', 'stop', { now: 1200 });
  assert.equal(s.servicePhase('c'), PHASE.STOPPED);
  // 已停止再停止直接拒绝
  assert.equal(s.beginServiceAction('c', 'stop', { now: 1300 }), null);
});

test('服务：过期的响应被丢弃，不覆盖新动作', () => {
  const s = createStore();
  const oldTicket = s.beginServiceAction('a', 'start', { now: 1000 });
  // 用户等不及，先点了停止（合法：starting → stopping）
  const stopTicket = s.beginServiceAction('a', 'stop', { now: 1200 });
  assert.ok(stopTicket);

  // 启动请求这时候才回来，必须被忽略
  assert.equal(s.settleServiceAction(oldTicket, { ok: true, now: 1300 }), false);
  assert.equal(s.servicePhase('a'), PHASE.STOPPING);

  assert.equal(s.settleServiceAction(stopTicket, { ok: true, now: 1400 }), true);
  assert.equal(s.servicePhase('a'), PHASE.STOPPED);
});

test('服务：启动失败进入 error 并保留原因', () => {
  const s = createStore();
  const t = s.beginServiceAction('a', 'start', { now: 1000 });
  s.settleServiceAction(t, { ok: false, error: '端口未就绪', now: 9000 });

  assert.equal(s.servicePhase('a'), PHASE.ERROR);
  assert.equal(s.getState().services.a.error, '端口未就绪');
});

test('服务：轮询不会把「启动中」抹回「已停止」', () => {
  const s = createStore();
  s.beginServiceAction('a', 'start', { now: 1000 });

  // 服务端这时候的快照还是旧的 stopped
  s.applyServices([{ id: 'a', port: 5173, runtime: { status: 'stopped' } }], { now: 2000 });
  assert.equal(s.servicePhase('a'), PHASE.STARTING);
});

test('服务：超过保护窗口后以服务端为准', () => {
  const s = createStore();
  s.beginServiceAction('a', 'start', { now: 1000 });

  s.applyServices([{ id: 'a', runtime: { status: 'stopped' } }], { now: 1000 + 13000 });
  assert.equal(s.servicePhase('a'), PHASE.STOPPED);
});

test('服务：服务端报 running / error 时立刻采信', () => {
  const s = createStore();
  s.beginServiceAction('a', 'start', { now: 1000 });

  s.applyServices([{ id: 'a', runtime: { status: 'running', port: 5173 } }], { now: 2000 });
  assert.equal(s.servicePhase('a'), PHASE.RUNNING);

  s.applyServices([{ id: 'a', runtime: { status: 'error', error: '命令不存在' } }], { now: 2500 });
  assert.equal(s.servicePhase('a'), PHASE.ERROR);
  assert.equal(s.getState().services.a.error, '命令不存在');
});

test('服务：服务端已删除的项目会被清掉', () => {
  const s = createStore();
  s.applyServices([{ id: 'a', runtime: { status: 'running' } }], { now: 1000 });
  assert.ok(s.getState().services.a);

  s.applyServices([], { now: 2000 });
  assert.equal(s.getState().services.a, undefined);
});

test('封面：queued → rendering → done', () => {
  const s = createStore();
  assert.equal(s.enqueueCover('v1'), true);
  assert.equal(s.getState().covers.v1.phase, COVER.QUEUED);

  // 重复入队无意义
  assert.equal(s.enqueueCover('v1'), false);

  assert.equal(s.beginCover('v1'), true);
  assert.equal(s.getState().covers.v1.phase, COVER.RENDERING);

  assert.equal(s.settleCover('v1', true), true);
  assert.equal(s.getState().covers.v1.phase, COVER.DONE);
});

test('封面：失败可重试，重试后回到队列', () => {
  const s = createStore();
  s.enqueueCover('v1');
  s.beginCover('v1');
  s.settleCover('v1', false, '加载超时');

  assert.equal(s.getState().covers.v1.phase, COVER.FAILED);
  assert.equal(s.getState().covers.v1.error, '加载超时');

  assert.equal(s.retryFailedCovers(), 1);
  assert.equal(s.getState().covers.v1.phase, COVER.QUEUED);
});

test('封面：失败的项可以重新入队（不会因为已存在而被挡住）', () => {
  const s = createStore();
  s.enqueueCover('v1');
  s.beginCover('v1');
  s.settleCover('v1', false, 'x');
  assert.equal(s.enqueueCover('v1'), true);
  assert.equal(s.getState().covers.v1.phase, COVER.QUEUED);
});

test('封面：汇总与下一张', () => {
  const s = createStore();
  s.enqueueCover('a');
  s.enqueueCover('b');
  s.beginCover('a');
  s.settleCover('a', true);

  const sum = s.coverSummary();
  assert.deepEqual(sum, { total: 2, queued: 1, rendering: 0, done: 1, failed: 0 });
  assert.equal(s.nextQueuedCover(), 'b');

  s.beginCover('b');
  assert.equal(s.nextQueuedCover(), null);
});

test('busy：有进行中的动作时为真，结束后为假', () => {
  const s = createStore();
  assert.equal(s.getState().busy, false);

  const t = s.beginServiceAction('a', 'start', { now: 1000 });
  assert.equal(s.getState().busy, true);

  s.settleServiceAction(t, { ok: true, now: 2000 });
  assert.equal(s.getState().busy, false);
});

test('订阅：每次变更都通知，取消后不再通知', () => {
  const s = createStore();
  let n = 0;
  const off = s.subscribe(() => { n++; });

  s.openOverlay('helpOverlay');
  s.closeOverlay();
  assert.equal(n, 2);

  off();
  s.openOverlay('scanOverlay');
  assert.equal(n, 2);
});

test('订阅者抛错不影响其它订阅者', () => {
  const s = createStore();
  let reached = false;
  s.subscribe(() => { throw new Error('boom'); });
  s.subscribe(() => { reached = true; });

  s.openOverlay('helpOverlay');
  assert.equal(reached, true);
});

test('非法枚举值被拒绝', () => {
  const s = createStore();
  assert.equal(s.setBoot('running'), false);
  assert.equal(s.getState().boot, BOOT.BOOTING);
  assert.equal(s.setBoot(BOOT.READY), true);
  assert.equal(s.getState().boot, BOOT.READY);

  assert.equal(s.setEnv('bogus'), false);
  assert.equal(s.setEnv(ENV.READY), true);
});

test('explain 给出一句话摘要，供人和智能体读', () => {
  const s = createStore();
  s.setBoot(BOOT.READY);
  s.setEnv(ENV.READY);
  s.openOverlay('helpOverlay');
  s.beginServiceAction('a', 'start', { now: 1000 });
  s.enqueueCover('v1');

  const text = s.explain();
  assert.match(text, /启动：ready/);
  assert.match(text, /环境：ready/);
  assert.match(text, /弹窗「helpOverlay」打开中/);
  assert.match(text, /启动中/);
  assert.match(text, /1 排队/);
});

test('服务：服务端回 starting 时保持启动中，不误判为运行中', () => {
  const s = createStore();
  const t = s.beginServiceAction('a', 'start', { now: 1000 });
  s.settleServiceAction(t, { ok: true, phase: 'starting', port: 5173, now: 9000 });

  assert.equal(s.servicePhase('a'), PHASE.STARTING);
  assert.equal(s.getState().busy, true);
});

test('服务：拿到 starting 后，轮询报 running 才算真的起来', () => {
  const s = createStore();
  const t = s.beginServiceAction('a', 'start', { now: 1000 });
  s.settleServiceAction(t, { ok: true, phase: 'starting', now: 9000 });

  s.applyServices([{ id: 'a', runtime: { status: 'running', port: 5173, url: 'http://127.0.0.1:5173' } }], { now: 10000 });
  assert.equal(s.servicePhase('a'), PHASE.RUNNING);
  assert.equal(s.getState().services.a.url, 'http://127.0.0.1:5173');
});
