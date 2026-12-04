'use strict';
// HTML 版本管理器 - 本地服务后端
// 仅监听 127.0.0.1，使用 Node 内置模块，无第三方依赖。

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const { spawn, spawnSync } = require('child_process');

const PORT = Number(process.env.HVM_PORT || 8778);
const HOST = '127.0.0.1';
const BASE = __dirname;
const DATA_DIR = path.join(BASE, 'data');
const DATA_FILE = path.join(DATA_DIR, 'services.json');
const IGNORE_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.venv', 'venv', '__pycache__', '.next', '.nuxt']);
const PY = process.platform === 'win32' ? 'python' : 'python3';

// 双击 .app / .bat 启动时，继承的 PATH 往往只有 /usr/bin:/bin，导致明明装了 node 却报“未检测到”。
// 这里把 node 自身所在目录和常见安装位置补进 PATH，环境检测和服务启动都受益。
(function healPath() {
  const extra = new Set();
  try { extra.add(path.dirname(process.execPath)); } catch (_) { /* noop */ }
  if (process.platform === 'win32') {
    if (process.env.ProgramFiles) extra.add(path.join(process.env.ProgramFiles, 'nodejs'));
    if (process.env['ProgramFiles(x86)']) extra.add(path.join(process.env['ProgramFiles(x86)'], 'nodejs'));
    if (process.env.LOCALAPPDATA) extra.add(path.join(process.env.LOCALAPPDATA, 'Programs', 'nodejs'));
  } else {
    ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].forEach((p) => extra.add(p));
    const nvm = process.env.HOME ? path.join(process.env.HOME, '.nvm', 'versions', 'node') : '';
    if (nvm && fs.existsSync(nvm)) {
      try { fs.readdirSync(nvm).forEach((v) => extra.add(path.join(nvm, v, 'bin'))); } catch (_) { /* noop */ }
    }
  }
  const cur = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const merged = [];
  [...extra, ...cur].forEach((p) => { if (p && merged.indexOf(p) === -1) merged.push(p); });
  process.env.PATH = merged.join(path.delimiter);
})();

// 目录存相对路径（相对本工具目录），让整个文件夹拷到别的电脑后仍可用
function fromStored(list) {
  return list.map((s) => {
    const copy = { ...s };
    ['path', 'cwd'].forEach((k) => {
      if (copy[k] && !path.isAbsolute(copy[k])) copy[k] = path.resolve(BASE, copy[k]);
    });
    return copy;
  });
}

function toStored(list) {
  return list.map((s) => {
    const copy = { ...s };
    ['path', 'cwd'].forEach((k) => {
      if (copy[k] && path.isAbsolute(copy[k])) {
        const rel = path.relative(BASE, copy[k]);
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) copy[k] = rel;
      }
    });
    return copy;
  });
}

function loadServices() {
  try {
    const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    if (!Array.isArray(data)) return [];
    // 升级旧配置：把工具目录内的绝对路径改写为相对路径，便于整目录迁移
    const stored = toStored(data);
    if (JSON.stringify(stored) !== JSON.stringify(data)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(DATA_FILE, JSON.stringify(stored, null, 2));
    }
    return fromStored(stored);
  } catch (_) { return []; }
}

let services = loadServices();
const runtime = new Map();

function saveServices() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(toStored(services), null, 2));
}

function send(res, code, obj) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS'
  });
  res.end(JSON.stringify(obj));
}

const PLATFORM_GUIDES = {
  macos: {
    label: 'macOS',
    installNode: [
      '启动本工具：双击「启动版本管家.app」，不需要终端',
      '若提示缺少 Node.js：用国内镜像 https://npmmirror.com/mirrors/node/latest/ 下载 macOS .pkg，双击安装',
      '装完验证：node -v && npm -v'
    ],
    installPython: [
      'macOS 通常自带 python3，先在终端执行 python3 --version 确认',
      '若确实没有：打开 https://www.python.org/downloads/macos/ 下载安装包',
      '验证：python3 --version'
    ],
    startTool: '双击「启动版本管家.app」',
    notes: [
      '本工具只需 Node.js，不需要 npm install 安装自身依赖',
      'Node / Python 类项目按各项目要求安装依赖：Node 用 npm install，Python 用 pip install -r requirements.txt'
    ]
  },
  windows: {
    label: 'Windows',
    installNode: [
      '启动本工具：双击 start-windows.bat，不需要终端',
      '若提示缺少 Node.js：用国内镜像 https://npmmirror.com/mirrors/node/latest/ 下载 .msi，安装时保持默认选项',
      '装完重新双击启动文件，验证：node -v && npm -v'
    ],
    installPython: [
      '打开 https://www.python.org/downloads/windows/ 下载安装包',
      '安装时必须勾选 Add Python to PATH',
      '重新打开 PowerShell，验证：python --version'
    ],
    startTool: '双击 start-windows.bat',
    notes: [
      '若提示“无法识别 node”，关闭并重新打开 PowerShell，或检查 PATH',
      '本工具自身无需 npm install；被管理项目按需安装依赖'
    ]
  },
  linux: {
    label: 'Linux',
    installNode: [
      '用系统包管理器安装，例如 Ubuntu：sudo apt install nodejs npm',
      '或按 https://nodejs.org/ 的版本管理器说明安装 LTS',
      '验证：node -v && npm -v'
    ],
    installPython: [
      'Debian / Ubuntu：sudo apt install python3',
      'CentOS / RHEL：sudo dnf install python3',
      '验证：python3 --version'
    ],
    startTool: '在项目目录执行：./start-linux.sh（或 node server.js）',
    notes: [
      '端口被占用可用 HVM_PORT=8899 node server.js',
      '被管理项目按需安装自己的依赖'
    ]
  }
};

function platformId() {
  if (process.platform === 'darwin') return 'macos';
  if (process.platform === 'win32') return 'windows';
  return 'linux';
}

function probeCommand(command, args) {
  try {
    const r = spawnSync(command, args, {
      encoding: 'utf8',
      timeout: 5000,
      shell: process.platform === 'win32',
      windowsHide: true
    });
    const text = ((r.stdout || '') + (r.stderr || '')).trim();
    const installed = !r.error && r.status === 0;
    return {
      command,
      installed,
      version: installed ? (text.split('\n')[0] || '').trim() : '',
      error: r.error ? r.error.message : ''
    };
  } catch (e) {
    return { command, installed: false, version: '', error: e.message };
  }
}

function probePython() {
  const candidates = process.platform === 'win32'
    ? [{ command: 'py', args: ['-3', '--version'] }, { command: 'python', args: ['--version'] }]
    : [{ command: 'python3', args: ['--version'] }, { command: 'python', args: ['--version'] }];
  for (const c of candidates) {
    const r = probeCommand(c.command, c.args);
    if (r.installed) return { ...r, args: c.args };
  }
  return { command: PY, args: ['--version'], installed: false, version: '', error: '未找到 Python' };
}

function requiredRuntimes(svc) {
  const text = String(svc.command || '').toLowerCase();
  const kind = String(svc.kind || '');
  const out = new Set();
  if (kind === 'node' || /\b(node|npm|npx|pnpm|yarn)\b/.test(text)) out.add('node');
  if (/\b(npm|npx|pnpm|yarn)\b/.test(text)) out.add('npm');
  if (kind === 'python' || kind === 'static' || /\b(python|pip|gunicorn|uvicorn|manage\.py)\b/.test(text)) out.add('python');
  return [...out];
}

function environmentInfo() {
  const id = platformId();
  const guide = PLATFORM_GUIDES[id];
  const node = probeCommand('node', ['--version']);
  // 兜底：服务本身就是 node 在跑，这就是 node 存在的最硬证据
  if (!node.installed) {
    node.installed = true;
    node.command = process.execPath;
    node.version = process.version;
    node.error = '';
  }
  const npm = probeCommand('npm', ['--version']);
  const python = probePython();
  const runtimes = { node, npm, python };
  const requirements = [
    { id: 'node', name: 'Node.js', purpose: '运行本工具后端，以及 Node 类项目', installed: node.installed, version: node.version },
    { id: 'npm', name: 'npm', purpose: '安装并运行 Node 类项目依赖', installed: npm.installed, version: npm.version },
    { id: 'python', name: 'Python', purpose: '静态站点与 Python 类项目的启动命令', installed: python.installed, version: python.version }
  ];
  const serviceChecks = {};
  services.forEach((svc) => {
    const needed = requiredRuntimes(svc);
    const missing = needed.filter((k) => !runtimes[k].installed);
    const steps = [];
    missing.forEach((k) => {
      if (k === 'node') steps.push(...guide.installNode);
      else if (k === 'npm') steps.push(...guide.installNode);
      else if (k === 'python') steps.push(...guide.installPython);
    });
    const target = path.resolve(svc.path || svc.cwd || BASE);
    if (needed.includes('node') && fs.existsSync(path.join(target, 'package.json')) &&
        !fs.existsSync(path.join(target, 'node_modules')) && !steps.length) {
      steps.push('首次运行该项目：cd 到项目目录后执行 npm install');
    }
    if (needed.includes('python') && fs.existsSync(path.join(target, 'requirements.txt')) && !steps.length) {
      steps.push('首次运行该项目：cd 到项目目录后执行 ' + python.command + ' -m pip install -r requirements.txt');
    }
    serviceChecks[svc.id] = { needed, missing, steps: [...new Set(steps)] };
  });
  return {
    os: { platform: process.platform, id, label: guide.label, arch: process.arch, release: os.release() },
    runtimes,
    requirements,
    serviceChecks,
    guide
  };
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      try { resolve(JSON.parse(raw || '{}')); } catch (_) { resolve({}); }
    });
  });
}

/* 端口探测要同时看 IPv4 与 IPv6。
   macOS 上 Vite / Node 的 localhost 常解析到 ::1，只测 127.0.0.1 会得出「没人监听」的错结论，
   于是服务明明起来了，界面却一直停在「启动中」。
   EADDRNOTAVAIL / EAFNOSUPPORT 表示这个地址族根本不可用，等同于「没人占用」。 */
const PROBE_HOSTS = ['127.0.0.1', '::1'];

function isFreeOn(host, port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', (e) => resolve(e.code === 'EADDRNOTAVAIL' || e.code === 'EAFNOSUPPORT'));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(port, host);
  });
}

async function isFree(port) {
  const results = await Promise.all(PROBE_HOSTS.map((h) => isFreeOn(h, port)));
  // 两个栈都空才算空：只占了一个栈的话，启动方大概率会撞端口
  return results.every(Boolean);
}

async function findFreePort(start) {
  const base = Number(start) || 5173;
  for (let i = 0; i < 30; i++) {
    const p = base + i;
    if (await isFree(p)) return p;
  }
  return base;
}

/* 探一下端口有没有人接。启动完成与否以此为准，而不是「进程建出来了」。
   IPv4 / IPv6 并行探，任一栈接通就算就绪（Vite 默认只监听 ::1）。 */
function probePortOn(host, port, timeout = 400) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeout);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
  });
}

async function probePort(port, timeout = 400) {
  const results = await Promise.all(PROBE_HOSTS.map((h) => probePortOn(h, port, timeout)));
  return results.some(Boolean);
}

/* 服务对外地址统一用 localhost：
   只绑定 ::1 的服务用 127.0.0.1 打不开，只绑定 127.0.0.1 的服务浏览器会自己回退。 */
function serviceUrl(port) {
  return 'http://localhost:' + port;
}

async function waitPortReady(port, timeoutMs, isDead) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await probePort(port)) return true;
    // 进程已经没了就别再等了，没必要等满超时
    if (typeof isDead === 'function' && isDead()) return false;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

function adviceFor(dir) {
  const pkgPath = path.join(dir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const scripts = pkg.scripts || {};
      const script = ['dev', 'start', 'serve'].find((k) => scripts[k]);
      if (script) return { kind: 'node', command: 'npm run ' + script, hint: scripts[script] };
    } catch (_) { /* ignore bad package.json */ }
    return { kind: 'node', command: 'npm start', hint: '' };
  }
  if (fs.existsSync(path.join(dir, 'manage.py'))) {
    return { kind: 'python', command: PY + ' manage.py runserver $PORT', hint: 'Django' };
  }
  if (fs.existsSync(path.join(dir, 'pyproject.toml')) || fs.existsSync(path.join(dir, 'requirements.txt'))) {
    return { kind: 'python', command: PY + ' -m http.server $PORT', hint: 'Python 项目，命令可改' };
  }
  if (fs.existsSync(path.join(dir, 'index.html')) || fs.existsSync(path.join(dir, 'index.htm'))) {
    return { kind: 'static', command: PY + ' -m http.server $PORT', hint: '静态站点' };
  }
  return null;
}

function scanDir(root, maxDepth) {
  const out = [];
  const limit = Math.min(Math.max(Number(maxDepth) || 2, 0), 5);
  function walk(dir, depth) {
    if (depth > limit) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    const advice = adviceFor(dir);
    if (advice) out.push({ path: dir, name: path.basename(dir) || dir, ...advice });
    for (const e of entries) {
      if (e.isDirectory() && !IGNORE_DIRS.has(e.name) && !e.name.startsWith('.')) {
        walk(path.join(dir, e.name), depth + 1);
      }
    }
  }
  walk(path.resolve(root), 0);
  return out;
}

function publicService(svc) {
  const rt = runtime.get(svc.id);
  return {
    ...svc,
    // phase 与 runtime.status 同值，单独给一份是因为前端与外部工具都按 phase 读，
    // 不必知道字段藏在 runtime 里
    phase: rt ? rt.status : 'stopped',
    runtime: rt ? {
      status: rt.status,
      port: rt.port,
      url: rt.url,
      startedAt: rt.startedAt,
      exitCode: rt.exitCode,
      error: rt.error || null
    } : { status: 'stopped', port: null, url: null, startedAt: null, exitCode: null, error: null }
  };
}

/* 启动最多等这么久。超过还说没就绪，就保持 starting，让前端继续轮询，
   而不是误判成失败——有些项目第一次跑要编译。 */
const START_READY_TIMEOUT = 8000;
const STOP_TIMEOUT = 3000;
/* 但「启动中」不能是永久态：进程活着、端口始终不响，说明它在别的端口上，
   或者被别的东西挡着。到这个上限就判失败并给出可能原因，让用户有得改。 */
const START_HARD_TIMEOUT = 60000;

/* 还在 starting 时后台盯着端口，一旦接通就升级为 running。
   没有这一步，启动超过 8 秒的项目会一直卡在「启动中」，虽然它其实已经好了。 */
function watchStartup(rec, port) {
  clearStartupWatch(rec);
  const tick = setInterval(async () => {
    if (rec.status !== 'starting') return;
    if (await probePort(port, 300)) {
      rec.status = 'running';
      rec.url = serviceUrl(port);
      clearStartupWatch(rec);
    }
  }, 1000);
  const deadline = setTimeout(() => {
    if (rec.status !== 'starting') return;
    rec.status = 'error';
    rec.error = `端口 ${port} 在 ${Math.round(START_HARD_TIMEOUT / 1000)} 秒内没有响应，进程仍在运行。` +
      '常见原因：服务实际监听在别的端口、只对某个主机名开放，或端口被其他程序占着。';
    rec.logs.push('\n[启动超时] ' + rec.error + '\n');
    clearStartupWatch(rec);
    // 认不出的进程留着自己跑只会占端口，收掉；用户改完配置再启动即可
    stopServiceById(rec);
  }, Math.max(1000, START_HARD_TIMEOUT - (Date.now() - (rec.startedAt || Date.now()))));
  if (tick.unref) tick.unref();
  if (deadline.unref) deadline.unref();
  rec.startupWatch = { tick, deadline };
}

function clearStartupWatch(rec) {
  if (!rec || !rec.startupWatch) return;
  clearInterval(rec.startupWatch.tick);
  clearTimeout(rec.startupWatch.deadline);
  rec.startupWatch = null;
}

async function startService(id) {
  const svc = services.find((s) => s.id === id);
  if (!svc) throw new Error('服务项目不存在');
  const running = runtime.get(id);
  // 已经在起、或者已经起来，都直接返回，避免重复 spawn 抢同一个端口
  if (running && (running.status === 'starting' || running.status === 'running') &&
      running.child && !running.child.killed) {
    return publicService(svc);
  }
  const port = await findFreePort(svc.port);
  const command = String(svc.command || '').replace(/\$PORT/g, String(port)).replace(/%PORT%/g, String(port));
  if (!command.trim()) throw new Error('未配置启动命令');
  const cwd = path.resolve(svc.cwd || svc.path || BASE);
  if (!fs.existsSync(cwd)) throw new Error('工作目录不存在：' + cwd);

  const child = spawn(command, {
    cwd,
    shell: true,
    detached: process.platform !== 'win32',
    env: { ...process.env, PORT: String(port) }
  });
  const rec = {
    child,
    port,
    startedAt: Date.now(),
    logs: [],
    // 先记 starting，端口真的能连上才算 running
    status: 'starting',
    url: null,
    error: null,
    exitCode: null
  };
  runtime.set(id, rec);
  const push = (chunk) => {
    rec.logs.push(String(chunk));
    if (rec.logs.length > 300) rec.logs.shift();
  };
  child.stdout.on('data', push);
  child.stderr.on('data', push);
  child.on('error', (e) => {
    rec.status = 'error';
    rec.error = e.message;
    clearStartupWatch(rec);
    push('\n[启动失败] ' + e.message + '\n');
  });
  child.on('exit', (code, signal) => {
    const wasStarting = rec.status === 'starting';
    rec.exitCode = code;
    clearStartupWatch(rec);
    if (wasStarting) {
      // 启动阶段就退出，说明是启动失败，而不是「用户点了停止」
      rec.status = 'error';
      rec.error = rec.error || `进程启动后立即退出（code=${code}${signal ? ' signal=' + signal : ''}）`;
    } else if (rec.status !== 'stopping' && rec.status !== 'error') {
      // error 是已经判定的结论，别被进程退出改写成「已停止」，否则用户看不到原因
      rec.status = 'stopped';
    }
    push('\n[进程退出] code=' + code + (signal ? ' signal=' + signal : '') + '\n');
  });

  const ready = await waitPortReady(port, START_READY_TIMEOUT, () => rec.exitCode !== null || child.killed);
  if (rec.status === 'starting') {
    if (ready) {
      rec.status = 'running';
      rec.url = serviceUrl(port);
    } else if (rec.exitCode !== null || child.killed) {
      rec.status = 'error';
      rec.error = rec.error || '进程在端口就绪前退出';
    } else {
      // 还活着，只是慢：保持 starting 让前端继续轮询，同时后台接着盯端口
      rec.error = null;
      watchStartup(rec, port);
    }
  }
  return publicService(svc);
}

async function stopService(id) {
  const rec = runtime.get(id);
  if (!rec || !rec.child) return;
  if (rec.status === 'stopping' || rec.status === 'stopped') return;

  rec.status = 'stopping';
  clearStartupWatch(rec);
  const child = rec.child;
  const exited = new Promise((resolve) => {
    if (child.exitCode !== null || child.killed) return resolve();
    child.once('exit', () => resolve());
    setTimeout(resolve, STOP_TIMEOUT);
  });

  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F']);
    } else {
      process.kill(-child.pid, 'SIGTERM');
    }
  } catch (_) {
    try { child.kill('SIGTERM'); } catch (_) { /* already gone */ }
  }

  await exited;
  rec.status = 'stopped';
  rec.url = null;
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  const u = new URL(req.url, 'http://' + HOST);
  const p = u.pathname;
  try {
    if (p === '/api/health' && req.method === 'GET') {
      return send(res, 200, { ok: true, version: 1, count: services.length });
    }

    if (p === '/api/environment' && req.method === 'GET') {
      return send(res, 200, environmentInfo());
    }

    if (p === '/api/browse' && req.method === 'POST') {
      const b = await readBody(req);
      const target = path.resolve(b.path || os.homedir());
      if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) throw new Error('目录不存在');
      const entries = fs.readdirSync(target, { withFileTypes: true });
      const dirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.'))
        .map((e) => ({ name: e.name, path: path.join(target, e.name) }))
        .sort((a, b2) => a.name.localeCompare(b2.name, 'zh-CN'));
      return send(res, 200, { path: target, parent: path.dirname(target), dirs });
    }

    if (p === '/api/detect' && req.method === 'POST') {
      const b = await readBody(req);
      const root = path.resolve(b.path || '');
      if (!root || !fs.existsSync(root)) throw new Error('目录不存在');
      return send(res, 200, { candidates: scanDir(root, b.depth) });
    }

    if (p === '/api/services' && req.method === 'GET') {
      return send(res, 200, { services: services.map(publicService) });
    }

    /* 给外部工具/智能体一眼看全的服务状态。
       与 /api/services 的区别：这里带汇总、带 schema 版本，字段更扁平。 */
    if (p === '/api/state' && req.method === 'GET') {
      const list = services.map((s) => {
        const pub = publicService(s);
        return {
          id: pub.id,
          name: pub.name,
          kind: pub.kind,
          command: pub.command,
          path: pub.path,
          phase: pub.phase,
          port: pub.runtime.port,
          url: pub.runtime.url,
          error: pub.runtime.error,
          exitCode: pub.runtime.exitCode,
          startedAt: pub.runtime.startedAt
        };
      });
      const counts = { stopped: 0, starting: 0, running: 0, stopping: 0, error: 0 };
      list.forEach((s) => { counts[s.phase] = (counts[s.phase] || 0) + 1; });
      return send(res, 200, {
        ok: true,
        schema: 1,
        app: {
          name: 'html-version-manager',
          port: PORT,
          host: HOST,
          platform: process.platform,
          node: process.version,
          uptimeSec: Math.round(process.uptime())
        },
        summary: { total: list.length, ...counts },
        services: list
      });
    }

    if (p === '/api/services' && req.method === 'POST') {
      const b = await readBody(req);
      const name = String(b.name || '').trim();
      const target = path.resolve(String(b.path || '').trim());
      if (!name || !target) throw new Error('名称与目录不能为空');
      if (!fs.existsSync(target)) throw new Error('目录不存在：' + target);
      const svc = {
        id: 'svc-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
        name,
        path: target,
        cwd: String(b.cwd || target),
        command: String(b.command || PY + ' -m http.server $PORT'),
        port: Number(b.port) || 5173,
        kind: String(b.kind || 'custom')
      };
      services.push(svc);
      saveServices();
      return send(res, 200, { service: publicService(svc) });
    }

    const parts = p.split('/').filter(Boolean);
    if (parts[0] === 'api' && parts[1] === 'services' && parts[2]) {
      const id = decodeURIComponent(parts[2]);
      const action = parts[3];
      const idx = services.findIndex((s) => s.id === id);
      if (idx < 0) return send(res, 404, { error: '服务项目不存在' });

      if (!action && req.method === 'PUT') {
        const b = await readBody(req);
        const svc = services[idx];
        const before = JSON.stringify(svc);
        ['name', 'path', 'cwd', 'command', 'kind'].forEach((k) => {
          if (b[k] !== undefined) svc[k] = String(b[k]);
        });
        if (b.port !== undefined) svc.port = Number(b.port) || 5173;
        if (JSON.stringify(svc) !== before) {
          // 配置变动后旧进程不再代表新配置，停止并清除运行态
          await stopService(id);
          runtime.delete(id);
        }
        saveServices();
        return send(res, 200, { service: publicService(svc) });
      }

      if (!action && req.method === 'DELETE') {
        await stopService(id);
        runtime.delete(id);
        services.splice(idx, 1);
        saveServices();
        return send(res, 200, { ok: true });
      }

      if (action === 'start' && req.method === 'POST') {
        return send(res, 200, { service: await startService(id) });
      }
      if (action === 'stop' && req.method === 'POST') {
        await stopService(id);
        return send(res, 200, { service: publicService(services[idx]) });
      }
      if (action === 'log' && req.method === 'GET') {
        const rec = runtime.get(id);
        const tail = Math.min(Number(u.searchParams.get('tail')) || 200, 400);
        return send(res, 200, { log: rec ? rec.logs.slice(-tail).join('') : '' });
      }
    }

    // 非 API 路径：托管前端静态文件，单进程即可使用
    if (!p.startsWith('/api/')) {
      let rel = decodeURIComponent(u.pathname);
      if (rel === '/' || rel === '') rel = '/index.html';
      const file = path.resolve(BASE, '.' + rel);
      if (!file.startsWith(BASE)) return send(res, 403, { error: 'Forbidden' });
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { error: 'Not found' });
      const mime = {
        '.html': 'text/html; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.js': 'application/javascript; charset=utf-8',
        '.json': 'application/json; charset=utf-8',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.svg': 'image/svg+xml'
      };
      res.writeHead(200, {
        'Content-Type': mime[path.extname(file)] || 'application/octet-stream',
        // 本地工具，避免改了前端却读到浏览器缓存
        'Cache-Control': 'no-cache, must-revalidate'
      });
      return fs.createReadStream(file).pipe(res);
    }

    return send(res, 404, { error: 'Not found' });
  } catch (e) {
    return send(res, 400, { error: e.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log('HTML 版本管理器 - 本地服务已启动');
  console.log('API: http://' + HOST + ':' + PORT);
  console.log('配置: ' + DATA_FILE);
});

function shutdown() {
  runtime.forEach((rec) => { if (rec.child) stopServiceById(rec); });
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
function stopServiceById(rec) {
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(rec.child.pid), '/T', '/F']);
    else process.kill(-rec.child.pid, 'SIGTERM');
  } catch (_) { try { rec.child.kill(); } catch (_) { /* noop */ } }
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
