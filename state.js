/* ==========================================================================
   state.js · 应用的显式状态核

   背景：这个应用原先用散落的布尔位表示状态——9 个 overlay 各自的 hidden、
   apiOnline 一个 bool、封面队列用 4 个变量（队列数组 + running 标志 +
   inFlight 集合 + failed 集合）。合法组合远少于代码允许的组合，于是出现
   两层弹窗叠着、点了启动没反应、轮询把「启动中」抹回「已停止」这类问题。

   这里把三处真正有状态转换语义的东西收进来，各自定义清楚：

     模态     closed → open(id) → closed
     服务     stopped → starting → running → stopping → stopped
                        └────────→ error ────────┘
     封面     queued → rendering → done / failed

   原则：
   1. 纯逻辑，不碰 DOM。可以在 node 里直接跑，不用浏览器。
   2. 非法转移显式拒绝并返回 false，调用方能据此判断。
   3. 每次变更都通知订阅者，UI 只做「从状态派生」，不自己记布尔位。
   4. 时间可注入，方便测试超时与竞态窗口。
   ========================================================================== */

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HVMState = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ---------- 状态枚举 ---------- */

  const BOOT = {
    BOOTING: 'booting',   // 正在读 IndexedDB / 探测后端
    READY: 'ready',
    FAILED: 'failed'
  };

  const ENV = {
    UNKNOWN: 'unknown',   // 还没查过
    CHECKING: 'checking',
    READY: 'ready',       // 需要的东西都在
    MISSING: 'missing',   // 缺运行时
    OFFLINE: 'offline'    // 后端没起来
  };

  const PHASE = {
    STOPPED: 'stopped',
    STARTING: 'starting',
    RUNNING: 'running',
    STOPPING: 'stopping',
    ERROR: 'error'
  };

  const COVER = {
    QUEUED: 'queued',
    RENDERING: 'rendering',
    DONE: 'done',
    FAILED: 'failed'
  };

  // 给人看的说法。状态值是机器读的，这里只用于 explain()
  const PHASE_LABEL = {
    stopped: '已停止',
    starting: '启动中',
    running: '运行中',
    stopping: '停止中',
    error: '异常'
  };

  /* 一次 start/stop 请求最多等这么久；超过后即使轮询还报旧值，也以服务端为准 */
  const ACTION_GRACE_MS = 12000;

  /* ---------- 工具 ---------- */

  const nowOf = (opt) => (opt && typeof opt.now === 'number' ? opt.now : Date.now());
  const isBusyPhase = (p) => p === PHASE.STARTING || p === PHASE.STOPPING;

  /* ---------- Store ---------- */

  function createStore(initial) {
    const seed = initial || {};
    let state = {
      boot: seed.boot || BOOT.BOOTING,
      env: seed.env || ENV.UNKNOWN,
      overlay: null,
      services: {},   // id -> { phase, seq, since, error, port, url }
      covers: {}      // id -> { phase, error }
    };
    let seqCounter = 0;
    const listeners = new Set();

    function snapshot() {
      const services = {};
      Object.keys(state.services).forEach((id) => {
        const s = state.services[id];
        services[id] = {
          phase: s.phase,
          error: s.error || null,
          port: s.port == null ? null : s.port,
          url: s.url || null,
          since: s.since || 0
        };
      });
      const covers = {};
      Object.keys(state.covers).forEach((id) => {
        covers[id] = { phase: state.covers[id].phase, error: state.covers[id].error || null };
      });
      return {
        boot: state.boot,
        env: state.env,
        overlay: state.overlay,
        services,
        covers,
        busy: isBusy()
      };
    }

    function isBusy() {
      if (state.env === ENV.CHECKING) return true;
      return Object.keys(state.services).some((id) => isBusyPhase(state.services[id].phase)) ||
        Object.keys(state.covers).some((id) => state.covers[id].phase === COVER.RENDERING);
    }

    function emit(reason) {
      const snap = snapshot();
      listeners.forEach((fn) => {
        try { fn(snap, reason); } catch (e) { /* 订阅者出错不影响其它人 */ }
      });
    }

    function subscribe(fn) {
      if (typeof fn !== 'function') return () => {};
      listeners.add(fn);
      return () => listeners.delete(fn);
    }

    /* ---------- 启动与后端 ---------- */

    function setBoot(next) {
      if (!Object.values(BOOT).includes(next) || state.boot === next) return false;
      state.boot = next;
      emit('boot');
      return true;
    }

    function setEnv(next) {
      if (!Object.values(ENV).includes(next) || state.env === next) return false;
      state.env = next;
      emit('env');
      return true;
    }

    /* ---------- 模态：同一时刻只允许一个 ---------- */

    function openOverlay(id) {
      if (!id || typeof id !== 'string') return false;
      if (state.overlay === id) return false;
      state.overlay = id;
      emit('overlay');
      return true;
    }

    // 不传 id 表示「关掉当前这个」；传了就只在匹配时关闭，避免误关别人
    function closeOverlay(id) {
      if (!state.overlay) return false;
      if (id && state.overlay !== id) return false;
      state.overlay = null;
      emit('overlay');
      return true;
    }

    const currentOverlay = () => state.overlay;

    /* ---------- 服务生命周期 ---------- */

    function ensureService(id) {
      if (!state.services[id]) {
        state.services[id] = { phase: PHASE.STOPPED, seq: 0, since: 0, error: null, port: null, url: null };
      }
      return state.services[id];
    }

    const servicePhase = (id) => (state.services[id] ? state.services[id].phase : PHASE.STOPPED);

    /**
     * 发起启动/停止。返回 token，响应回来时要带回来，过期的响应会被丢弃。
     * 从 running 再 start、从 stopped 再 stop 都直接拒绝，防止重复点击。
     */
    function beginServiceAction(id, action, opt) {
      const rec = ensureService(id);
      if (action === 'start') {
        if (rec.phase === PHASE.STARTING || rec.phase === PHASE.RUNNING) return null;
      } else if (action === 'stop') {
        if (rec.phase === PHASE.STOPPING || rec.phase === PHASE.STOPPED) return null;
      } else {
        return null;
      }
      rec.phase = action === 'start' ? PHASE.STARTING : PHASE.STOPPING;
      rec.seq = ++seqCounter;
      rec.since = nowOf(opt);
      rec.error = null;
      emit('service');
      return { id, action, token: rec.seq };
    }

    /**
     * 收尾一次动作。token 与当前 seq 不一致说明期间又发起了新动作或轮询已推进，
     * 这个结果已经过期，直接丢弃。
     */
    function settleServiceAction(ticket, result) {
      if (!ticket || !state.services[ticket.id]) return false;
      const rec = state.services[ticket.id];
      if (ticket.token !== rec.seq) return false;
      const r = result || {};

      // 服务端可能回 starting（启动慢、还没就绪），这时别急着标成运行中
      if (r.phase && Object.values(PHASE).includes(r.phase)) {
        rec.phase = r.phase;
        rec.error = r.error || null;
      } else if (r.ok) {
        rec.phase = ticket.action === 'start' ? PHASE.RUNNING : PHASE.STOPPED;
        rec.error = null;
      } else {
        rec.phase = PHASE.ERROR;
        rec.error = r.error || '操作失败';
      }
      if (r.port != null) rec.port = r.port;
      if (r.url) rec.url = r.url;
      rec.since = nowOf(r);
      emit('service');
      return true;
    }

    /**
     * 用服务端快照刷新。服务端是事实来源，但不能让一次早发的轮询响应
     * 把用户刚点出来的「启动中」抹回「已停止」，所以进行中的状态有保护窗口。
     */
    function applyServices(list, opt) {
      const at = nowOf(opt);
      const seen = new Set();
      (list || []).forEach((item) => {
        if (!item || !item.id) return;
        seen.add(item.id);
        const rec = ensureService(item.id);
        const serverPhase = (item.runtime && item.runtime.status) || PHASE.STOPPED;
        const localPhase = rec.phase;
        const withinGrace = rec.since && at - rec.since < ACTION_GRACE_MS;

        let next = serverPhase;
        // 本地在启动中，服务端还没跟上：保持启动中
        if (localPhase === PHASE.STARTING && withinGrace &&
            serverPhase !== PHASE.RUNNING && serverPhase !== PHASE.ERROR) {
          next = PHASE.STARTING;
        }
        // 本地在停止中，服务端还报运行：保持停止中
        if (localPhase === PHASE.STOPPING && withinGrace && serverPhase === PHASE.RUNNING) {
          next = PHASE.STOPPING;
        }
        // 服务端也在启动中，用它
        if (serverPhase === PHASE.STARTING) next = PHASE.STARTING;

        rec.phase = next;
        rec.port = (item.runtime && item.runtime.port) != null ? item.runtime.port : item.port;
        rec.url = (item.runtime && item.runtime.url) || null;
        rec.error = (item.runtime && item.runtime.error) || (next === PHASE.ERROR ? rec.error : null);
        if (next !== localPhase) rec.since = at;
      });
      // 服务端已经不存在的项目，清掉本地残留
      Object.keys(state.services).forEach((id) => {
        if (!seen.has(id)) delete state.services[id];
      });
      emit('service');
      return snapshot();
    }

    /* ---------- 封面队列 ---------- */

    /**
     * 入队。force 用于「用户主动重新生成」——已完成或失败的可以再来一次，
     * 但正在排队或正在渲染的绝不重复入队。
     */
    function enqueueCover(id, force) {
      if (!id) return false;
      const cur = state.covers[id];
      if (cur) {
        if (cur.phase === COVER.QUEUED || cur.phase === COVER.RENDERING) return false;
        if (cur.phase === COVER.DONE && !force) return false;
      }
      state.covers[id] = { phase: COVER.QUEUED, error: null };
      emit('cover');
      return true;
    }

    function beginCover(id) {
      const rec = state.covers[id];
      if (!rec || rec.phase !== COVER.QUEUED) return false;
      rec.phase = COVER.RENDERING;
      emit('cover');
      return true;
    }

    function settleCover(id, ok, error) {
      const rec = state.covers[id];
      if (!rec) return false;
      rec.phase = ok ? COVER.DONE : COVER.FAILED;
      rec.error = ok ? null : (error || '生成失败');
      emit('cover');
      return true;
    }

    // 把所有失败的重新排一遍（用户点「重试」时用）
    function retryFailedCovers() {
      let n = 0;
      Object.keys(state.covers).forEach((id) => {
        if (state.covers[id].phase === COVER.FAILED) {
          state.covers[id] = { phase: COVER.QUEUED, error: null };
          n++;
        }
      });
      if (n) emit('cover');
      return n;
    }

    // 记录被删掉时，别把它留在封面状态里
    function forgetCover(id) {
      if (!id || !state.covers[id]) return false;
      delete state.covers[id];
      emit('cover');
      return true;
    }

    function coverSummary() {
      const out = { total: 0, queued: 0, rendering: 0, done: 0, failed: 0 };
      Object.keys(state.covers).forEach((id) => {
        const p = state.covers[id].phase;
        out.total++;
        if (p === COVER.QUEUED) out.queued++;
        else if (p === COVER.RENDERING) out.rendering++;
        else if (p === COVER.DONE) out.done++;
        else if (p === COVER.FAILED) out.failed++;
      });
      return out;
    }

    // 下一张该渲染的封面
    function nextQueuedCover() {
      const ids = Object.keys(state.covers);
      for (let i = 0; i < ids.length; i++) {
        if (state.covers[ids[i]].phase === COVER.QUEUED) return ids[i];
      }
      return null;
    }

    /* ---------- 给人和智能体看的一句话 ---------- */

    function explain() {
      const s = snapshot();
      const overlay = s.overlay ? `弹窗「${s.overlay}」打开中` : '无弹窗';
      const svc = Object.keys(s.services);
      let svcText = '无服务项目';
      if (svc.length) {
        const counts = {};
        svc.forEach((id) => { counts[s.services[id].phase] = (counts[s.services[id].phase] || 0) + 1; });
        svcText = Object.keys(counts).map((k) => `${counts[k]} 个${PHASE_LABEL[k] || k}`).join('，');
      }
      const c = coverSummary();
      const coverText = c.total ? `封面 ${c.queued} 排队 / ${c.rendering} 生成中 / ${c.failed} 失败` : '无封面任务';
      return `启动：${s.boot}，环境：${s.env}，${overlay}，服务：${svcText}，${coverText}`;
    }

    return {
      // 枚举
      BOOT, ENV, PHASE, COVER, ACTION_GRACE_MS,
      // 读取
      getState: snapshot,
      subscribe,
      explain,
      // 启动
      setBoot, setEnv,
      // 模态
      openOverlay, closeOverlay, currentOverlay,
      // 服务
      servicePhase,
      beginServiceAction, settleServiceAction, applyServices,
      // 封面
      enqueueCover, beginCover, settleCover, retryFailedCovers, coverSummary, nextQueuedCover, forgetCover
    };
  }

  return { createStore, BOOT, ENV, PHASE, COVER, ACTION_GRACE_MS };
});
