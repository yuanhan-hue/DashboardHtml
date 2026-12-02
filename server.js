'use strict';
// HTML 版本管理器 - 本地服务后端
// 仅监听 127.0.0.1，使用 Node 内置模块，无第三方依赖。

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const { spawn } = require('child_process');

const PORT = Number(process.env.HVM_PORT || 8778);
const HOST = '127.0.0.1';
const BASE = __dirname;
const DATA_DIR = path.join(BASE, 'data');
const DATA_FILE = path.join(DATA_DIR, 'services.json');
const IGNORE_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.venv', 'venv', '__pycache__', '.next', '.nuxt']);
const PY = process.platform === 'win32' ? 'python' : 'python3';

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

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      try { resolve(JSON.parse(raw || '{}')); } catch (_) { resolve({}); }
    });
  });
}

function isFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(port, HOST);
  });
}

async function findFreePort(start) {
  const base = Number(start) || 5173;
  for (let i = 0; i < 30; i++) {
    const p = base + i;
    if (await isFree(p)) return p;
  }
  return base;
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

async function startService(id) {
  const svc = services.find((s) => s.id === id);
  if (!svc) throw new Error('服务项目不存在');
  const running = runtime.get(id);
  if (running && running.status === 'running' && running.child && !running.child.killed) {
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
    status: 'running',
    url: 'http://' + HOST + ':' + port,
    error: null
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
    push('\n[启动失败] ' + e.message + '\n');
  });
  child.on('exit', (code, signal) => {
    rec.status = 'stopped';
    rec.exitCode = code;
    push('\n[进程退出] code=' + code + (signal ? ' signal=' + signal : '') + '\n');
  });
  return publicService(svc);
}

function stopService(id) {
  const rec = runtime.get(id);
  if (!rec || !rec.child) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(rec.child.pid), '/T', '/F']);
    } else {
      process.kill(-rec.child.pid, 'SIGTERM');
    }
  } catch (_) {
    try { rec.child.kill('SIGTERM'); } catch (_) { /* already gone */ }
  }
  rec.status = 'stopped';
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  const u = new URL(req.url, 'http://' + HOST);
  const p = u.pathname;
  try {
    if (p === '/api/health' && req.method === 'GET') {
      return send(res, 200, { ok: true, version: 1, count: services.length });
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
          stopService(id);
          runtime.delete(id);
        }
        saveServices();
        return send(res, 200, { service: publicService(svc) });
      }

      if (!action && req.method === 'DELETE') {
        stopService(id);
        runtime.delete(id);
        services.splice(idx, 1);
        saveServices();
        return send(res, 200, { ok: true });
      }

      if (action === 'start' && req.method === 'POST') {
        return send(res, 200, { service: await startService(id) });
      }
      if (action === 'stop' && req.method === 'POST') {
        stopService(id);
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
      res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' });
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
