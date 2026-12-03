(() => {
  'use strict';

  const DB_NAME = 'html-version-manager';
  const DB_VERSION = 1;

  let db = null;
  let records = [];
  let manualProjects = [];
  let dirHandle = null;
  let fallbackFiles = [];
  let scope = 'all';
  let selectedProject = '';
  let view = localStorage.getItem('hvm.view') || 'grid';
  let selected = new Set();
  let currentId = null;
  let renameTargetId = null;
  let archiveTargetIds = [];
  let deleteTargetIds = [];
  let services = [];
  let apiOnline = false;
  let envInfo = null;
  let svcEditorId = null;
  let svcLogId = null;
  let svcCandidates = [];
  let svcParentPath = '';
  let searchTimer = null;
  let toastTimer = null;

  const openTabs = new Map();
  const coverInFlight = new Set();
  const coverFailed = new Set();
  let coverQueue = [];
  let coverRunning = false;

  const $ = (id) => document.getElementById(id);
  const pad = (n) => String(n).padStart(2, '0');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (ts) => {
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '—';
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'r' + Date.now() + Math.random().toString(16).slice(2));
  const find = (id) => records.find((r) => r.id === id);
  const versionNum = (v) => {
    const m = String(v).match(/\d+(?:\.\d+)?/);
    return m ? parseFloat(m[0]) : 0;
  };
  const timeOf = (r) => {
    const t = Number(r && r.lastModified);
    return Number.isFinite(t) && t > 0 ? t : 0;
  };
  const hasCover = (r) => typeof r?.cover === 'string' && r.cover.length > 100 && r.cover.indexOf('data:image/') === 0;
  const isHtmlRecord = (r) => /\.html?$/i.test(String(r?.fileName || r?.path || ''));
  const coverKey = (r) => `${r.id}:${timeOf(r)}`;

  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
  }

  function idbRequest(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('versions')) d.createObjectStore('versions', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'key' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  const store = (name, mode = 'readonly') => db.transaction(name, mode).objectStore(name);
  const getAll = (name) => idbRequest(store(name).getAll());
  const getMeta = async (key) => {
    const row = await idbRequest(store('meta').get(key));
    return row ? row.value : null;
  };
  const setMeta = (key, value) => idbRequest(store('meta', 'readwrite').put({ key, value }));
  const putRecord = (rec) => idbRequest(store('versions', 'readwrite').put(rec));
  const delRecord = (id) => idbRequest(store('versions', 'readwrite').delete(id));

  function inferMeta(path, fileName, opts = {}) {
    const parts = path.split('/').filter(Boolean);
    const base = fileName.replace(/\.html?$/i, '');
    const vre = /(?:^|[\s_\-\u4e00-\u9fa5])v(\d+(?:\.\d+)?)(?=$|[\s_\-\u4e00-\u9fa5])/i;
    let version = '—';
    if (opts.version !== false) {
      const inName = base.match(vre);
      if (inName) {
        version = 'v' + inName[1];
      } else {
        for (let i = parts.length - 1; i >= 0; i--) {
          const m = parts[i].match(vre);
          if (m) { version = 'v' + m[1]; break; }
        }
      }
    }
    const project = opts.project === false ? '未分组' : (parts.length > 1 ? parts[0] : '未分组');
    const title = base.replace(vre, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim() || fileName;
    return { project, version, title };
  }

  async function readSource(rec) {
    if (rec.handle) return (await rec.handle.getFile()).text();
    if (rec.file) return rec.file.text();
    throw new Error('原文件不可用');
  }

  async function ensureDirPermission() {
    if (!dirHandle) return false;
    if (typeof dirHandle.queryPermission === 'function') {
      const current = await dirHandle.queryPermission({ mode: 'read' });
      if (current === 'granted') return true;
      if (current === 'prompt' && typeof dirHandle.requestPermission === 'function') {
        return (await dirHandle.requestPermission({ mode: 'read' })) === 'granted';
      }
      return false;
    }
    return true;
  }

  async function upsertItems(items, opts = {}) {
    const result = { added: 0, updated: 0, unchanged: 0, skipped: 0 };
    for (const item of items) {
      const existing = records.find((r) => r.path === item.path);
      if (opts.skipHidden && existing && existing.hidden) { result.skipped++; continue; }
      let file;
      try {
        file = item.file || await item.handle.getFile();
      } catch (e) {
        result.skipped++;
        continue;
      }
      const meta = inferMeta(item.path, item.name, opts);
      const rec = {
        id: existing ? existing.id : uid(),
        title: meta.title,
        project: meta.project,
        version: meta.version,
        path: item.path,
        fileName: item.name,
        lastModified: file.lastModified,
        size: file.size,
        hidden: existing ? existing.hidden : false,
        favorite: existing ? !!existing.favorite : false,
        cover: hasCover(existing) ? existing.cover : null,
        source: item.handle ? 'handle' : 'file'
      };
      try {
        if (item.handle) rec.handle = item.handle;
        else rec.file = file;
      } catch (e) {
        rec.source = 'file';
        rec.file = file;
        delete rec.handle;
      }
      if (existing && existing.lastModified === file.lastModified) {
        result.unchanged++;
      } else if (existing) {
        result.updated++;
        rec.cover = null;
      } else {
        result.added++;
      }
      try {
        await putRecord(rec);
      } catch (e) {
        result.skipped++;
        continue;
      }
      if (opts.cover !== false && !hasCover(rec)) enqueueCover(rec);
    }
    records = await getAll('versions');
    render();
    if (!coverRunning) void processCoverQueue();
    return result;
  }

  async function generateCover(rec, options = {}) {
    if (!rec) return false;
    if (coverInFlight.has(rec.id)) {
      if (!options.silent) toast('该版本的封面正在生成');
      return false;
    }
    const key = coverKey(rec);
    if (options.auto && coverFailed.has(key)) return false;
    if (typeof html2canvas !== 'function') {
      if (options.auto) coverFailed.add(key);
      if (!options.silent) toast('截图组件未加载');
      return false;
    }
    coverInFlight.add(rec.id);
    let frame = null;
    try {
      const html = await readSource(rec);
      frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
      frame.style.cssText = 'position:absolute;left:-10000px;top:0;width:1280px;height:720px;border:0;';
      document.body.appendChild(frame);
      frame.srcdoc = html;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('加载超时')), 6000);
        frame.onload = () => { clearTimeout(timer); resolve(); };
      });
      const doc = frame.contentDocument;
      if (!doc || !doc.body) throw new Error('无法读取页面内容');
      const canvas = await html2canvas(doc.body, {
        width: 1280, height: 720, windowWidth: 1280, windowHeight: 720,
        scale: 0.5, useCORS: true, backgroundColor: '#ffffff', logging: false
      });
      const out = document.createElement('canvas');
      out.width = 480;
      out.height = 270;
      out.getContext('2d').drawImage(canvas, 0, 0, 480, 270);
      const dataUrl = out.toDataURL('image/jpeg', 0.78);
      if (typeof dataUrl !== 'string' || dataUrl.length < 100) throw new Error('封面画面为空');
      rec.cover = dataUrl;
      coverFailed.delete(key);
      await putRecord(rec);
      if (options.refresh !== false) render();
      return true;
    } catch (e) {
      if (options.auto) coverFailed.add(key);
      if (!options.silent) toast('封面生成失败：' + e.message);
      return false;
    } finally {
      if (frame) frame.remove();
      coverInFlight.delete(rec.id);
    }
  }

  function enqueueCover(target) {
    const id = typeof target === 'string' ? target : target && target.id;
    const r = typeof target === 'string' ? find(id) : target;
    if (!id || !r || hasCover(r) || coverFailed.has(coverKey(r))) return;
    if (coverQueue.includes(id) || coverInFlight.has(id)) return;
    coverQueue.push(id);
  }

  function enqueueMissingCovers(list) {
    (list || records).forEach((r) => enqueueCover(r));
    if (!coverRunning) void processCoverQueue();
  }

  async function processCoverQueue() {
    if (coverRunning) return;
    coverRunning = true;
    try {
      while (coverQueue.length) {
        const id = coverQueue.shift();
        const r = find(id);
        if (!r || hasCover(r) || coverFailed.has(coverKey(r))) continue;
        await generateCover(r, { auto: true, silent: true });
        await new Promise((resolve) => setTimeout(resolve, 80));
      }
    } finally {
      coverRunning = false;
    }
  }


  async function collectFromDir() {
    const out = [];
    const deep = $('scanDepth').value === 'all';
    async function walk(handle, prefix) {
      for await (const [name, child] of handle.entries()) {
        const path = prefix ? prefix + '/' + name : name;
        if (child.kind === 'directory') {
          if (deep) await walk(child, path);
        } else if (/\.html?$/i.test(name)) {
          out.push({ name, handle: child, path });
        }
      }
    }
    await walk(dirHandle, '');
    return out;
  }

  function fallbackItems(fileList) {
    return Array.from(fileList)
      .filter((f) => /\.html?$/i.test(f.name))
      .map((f) => {
        const parts = (f.webkitRelativePath || f.name).split('/');
        return { name: f.name, file: f, path: parts.length > 1 ? parts.slice(1).join('/') : f.name };
      });
  }

  function visibleRecords() {
    let list = records.filter((r) => {
      if (scope === 'hidden') return !!r.hidden;
      if (scope === 'favorite') return !!r.favorite && !r.hidden;
      return !r.hidden;
    });
    if (scope === 'recent') list = list.slice().sort((a, b) => timeOf(b) - timeOf(a) || a.title.localeCompare(b.title, 'zh-CN'));
    if (selectedProject) list = list.filter((r) => r.project === selectedProject);
    const fp = $('filterProject').value;
    const fv = $('filterVersion').value;
    const fs = $('filterStatus').value;
    if (fp) list = list.filter((r) => r.project === fp);
    if (fv) list = list.filter((r) => r.version === fv);
    if (fs === 'hidden') list = list.filter((r) => r.hidden);
    if (fs === 'visible') list = list.filter((r) => !r.hidden);
    const q = $('search').value.trim().toLowerCase();
    if (q) list = list.filter((r) => [r.title, r.project, r.version, r.path].join(' ').toLowerCase().includes(q));
    const sort = $('sortBy').value;
    if (sort === 'newest') list.sort((a, b) => timeOf(b) - timeOf(a) || String(a.title || '').localeCompare(String(b.title || ''), 'zh-CN'));
    else if (sort === 'oldest') list.sort((a, b) => timeOf(a) - timeOf(b) || String(a.title || '').localeCompare(String(b.title || ''), 'zh-CN'));
    else if (sort === 'name') list.sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh-CN'));
    else if (sort === 'version') list.sort((a, b) => versionNum(b.version) - versionNum(a.version) || String(a.title || '').localeCompare(String(b.title || ''), 'zh-CN'));
    if (scope === 'recent') list = list.slice(0, 20);
    return list;
  }

  // 默认走同源相对路径（随任意端口）；只有同源不是本服务时才回退到 8778
  let API_BASE = '';
  async function detectApiBase() {
    try {
      const r = await fetch('/api/health', { cache: 'no-store' });
      if (r.ok) { const d = await r.json(); if (d && d.ok) { API_BASE = ''; return; } }
    } catch (_) { /* 非本服务托管 */ }
    API_BASE = 'http://127.0.0.1:8778';
  }

  async function api(path, options = {}) {
    let res;
    try {
      res = await fetch(API_BASE + path, {
        method: options.method || 'GET',
        headers: { 'Content-Type': 'application/json' },
        body: options.body ? JSON.stringify(options.body) : undefined
      });
    } catch (_) {
      throw new Error('无法连接本地服务，请先双击启动图标把它启动起来');
    }
    let data = {};
    try { data = await res.json(); } catch (_) { /* keep empty */ }
    if (!res.ok || data.error) throw new Error(data.error || ('HTTP ' + res.status));
    return data;
  }

  const FALLBACK_GUIDES = {
    macos: {
      label: 'macOS',
      installNode: [
        '启动本工具：双击「启动版本管家.app」，不需要终端',
        '若提示缺少 Node.js：用国内镜像 https://npmmirror.com/mirrors/node/latest/ 下载 macOS .pkg，双击安装',
        '装完验证：node -v && npm -v'
      ],
      installPython: [
        '执行：brew install python',
        '或打开 https://www.python.org/downloads/macos/ 下载安装包',
        '验证：python3 --version'
      ],
      startTool: '双击「启动版本管家.app」',
      notes: ['本工具自身无需 npm install', 'Node / Python 类项目按各自要求安装依赖']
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
      notes: ['若提示“无法识别 node”，关闭并重新打开 PowerShell', '本工具自身无需 npm install']
    },
    linux: {
      label: 'Linux',
      installNode: [
        'Debian / Ubuntu：sudo apt install nodejs npm',
        '或按 https://nodejs.org/ 的说明安装 LTS',
        '验证：node -v && npm -v'
      ],
      installPython: [
        'Debian / Ubuntu：sudo apt install python3',
        'CentOS / RHEL：sudo dnf install python3',
        '验证：python3 --version'
      ],
      startTool: '在项目目录执行：./start-linux.sh（或 node server.js）',
      notes: ['端口占用可用 HVM_PORT=8899 node server.js', '被管理项目按需安装自己的依赖']
    }
  };

  function browserPlatformId() {
    const raw = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
    if (/mac/i.test(raw)) return 'macos';
    if (/win/i.test(raw)) return 'windows';
    return 'linux';
  }

  function currentPlatformId() {
    return (envInfo && envInfo.os && envInfo.os.id) || browserPlatformId();
  }

  function currentGuide() {
    return (envInfo && envInfo.guide) || FALLBACK_GUIDES[currentPlatformId()];
  }

  function copyText(text) {
    const value = String(text || '');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(value).then(() => toast('已复制')).catch(() => fallbackCopy(value));
    } else fallbackCopy(value);
  }

  function fallbackCopy(value) {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); toast('已复制'); } catch (_) { toast('复制失败，请手动选择'); }
    ta.remove();
  }

  function envWarningsForBanner() {
    if (!envInfo) {
      return {
        missing: ['环境信息未获取（后端未启动或版本过旧）'],
        steps: [currentGuide().startTool, '启动后打开 http://127.0.0.1:8778/']
      };
    }
    const missing = (envInfo.requirements || []).filter((r) => !r.installed).map((r) => r.name);
    const steps = [];
    if (!envInfo.runtimes.node.installed) steps.push(...currentGuide().installNode);
    if (!envInfo.runtimes.python.installed) steps.push(...currentGuide().installPython);
    Object.values(envInfo.serviceChecks || {}).forEach((c) => {
      if (c.missing.length && c.steps.length) steps.push(...c.steps.slice(0, 2));
    });
    return { missing, steps: [...new Set(steps)] };
  }

  function renderEnvBanner() {
    const el = $('envBanner');
    if (!el) return;
    const w = envWarningsForBanner();
    if (!w.missing.length) {
      el.hidden = true;
      return;
    }
    const step = w.steps[0] || currentGuide().startTool;
    el.hidden = false;
    el.className = 'env-banner';
    el.innerHTML = `<span class="env-text"><b>环境提示（${esc(currentGuide().label)}）：</b>${esc(w.missing.join('、'))}未就绪。${esc(step)}</span>
      <button class="btn small" data-copy="${esc(step)}">复制命令</button>
      <button class="btn small primary" data-open-help>查看配置指引</button>`;
  }

  function serviceEnvHint(svc) {
    if (!envInfo) return '';
    const check = (envInfo.serviceChecks || {})[svc.id];
    const status = (svc.runtime && svc.runtime.status) || 'stopped';
    if (check && check.missing.length) {
      const names = check.missing.map((k) => ({ node: 'Node.js', npm: 'npm', python: 'Python' }[k] || k)).join('、');
      return `<div class="svc-warn">缺少 ${esc(names)}，启动会失败。${esc(check.steps[0] || '')} <button class="btn small" data-open-help>查看指引</button></div>`;
    }
    if (status === 'error') {
      return '<div class="svc-warn">启动失败，点「日志」查看原因；多为命令、依赖或端口问题。</div>';
    }
    if (check && check.steps.length) {
      return `<div class="svc-hint">首次运行请先配置：${esc(check.steps[0])}</div>`;
    }
    if (status === 'stopped') {
      return '<div class="svc-hint">当前未启动。点「启动」即可运行；端口占用会自动避让。</div>';
    }
    return '';
  }

  function helpHtml() {
    const guide = currentGuide();
    const platform = (envInfo && envInfo.os && envInfo.os.label) || guide.label;
    const reqs = (envInfo && envInfo.requirements) || [
      { name: 'Node.js', purpose: '运行本工具后端与 Node 类项目', installed: false, version: '' },
      { name: 'npm', purpose: '安装并运行 Node 类项目依赖', installed: false, version: '' },
      { name: 'Python', purpose: '静态站点与 Python 类项目的启动命令', installed: false, version: '' }
    ];
    const rows = reqs.map((r) => `<tr>
      <td>${esc(r.name)}</td>
      <td>${esc(r.purpose)}</td>
      <td class="${r.installed ? 'env-ok' : 'env-miss'}">${r.installed ? '已安装 ' + esc(r.version || '') : '未检测到'}</td>
    </tr>`).join('');
    const banner = envWarningsForBanner();
    const warnHtml = banner.missing.length
      ? `<h3>当前需要处理</h3><ul>${banner.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>`
      : '<h3>当前需要处理</h3><p>环境检查通过，无需额外安装。</p>';
    return `<h3>当前系统：${esc(platform)}</h3>
      <p>检测到系统后，本页只显示与该平台匹配的说明。所有服务状态与配置都在这里完成，不需要另外查找文档。</p>
      ${warnHtml}
      <h3>需要安装与配置的服务</h3>
      <table class="env-table"><thead><tr><th>组件</th><th>用途</th><th>状态</th></tr></thead><tbody>${rows}</tbody></table>
      <h3>启动本工具</h3>
      <div class="start-tip">
        <b>${esc(guide.startTool)}</b>
        <span>不用开终端、不用敲命令，浏览器会自动打开页面。</span>
      </div>
      <p class="muted">进阶用法（一般不需要）：在项目目录执行 <code>node server.js</code>；端口被占用时用 <code>HVM_PORT=8899 node server.js</code>（Windows PowerShell：<code>$env:HVM_PORT=8899; node server.js</code>）。后端只监听本机。</p>
      <h3>Node.js 安装 / 检查（macOS 与 Windows 不同）</h3>
      <ul>${guide.installNode.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>
      <h3>Python 安装 / 检查（macOS 与 Windows 不同）</h3>
      <ul>${guide.installPython.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>
      <h3>服务项目启动前检查</h3>
      <ul>${guide.notes.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>
      <p>「服务项目」里每个卡片会标出缺失运行时、未启动、启动失败；点卡片上的「查看指引」或本页「重新检测」即可刷新。</p>`;
  }

  function openHelp() {
    $('helpBody').innerHTML = helpHtml();
    $('helpOverlay').hidden = false;
  }

  async function loadEnvironment(quiet) {
    try {
      envInfo = await api('/api/environment');
    } catch (e) {
      envInfo = null;
      if (!quiet) toast('环境检测失败：' + e.message);
    }
    renderEnvBanner();
    const hint = $('serviceHint');
    if (hint) {
      const w = envWarningsForBanner();
      hint.textContent = w.missing.length
        ? `${currentGuide().label} · 待处理：${w.missing.join('、')}`
        : `${currentGuide().label} · 环境就绪`;
    }
    if (!$('helpOverlay').hidden) openHelp();
    if (scope === 'services') render();
  }

  async function loadServices(silent) {
    try {
      const data = await api('/api/services');
      services = data.services || [];
      apiOnline = true;
    } catch (e) {
      apiOnline = false;
      services = [];
      if (!silent) toast(e.message);
    }
    if (scope === 'services') render();
    else updateServiceState();
  }

  function updateServiceState() {
    const el = $('serviceState');
    if (!el) return;
    el.textContent = apiOnline
      ? `本地服务：已连接 · ${services.length} 个项目`
      : '本地服务：未启动（双击启动图标）';
    el.className = 'service-state ' + (apiOnline ? 'ok' : 'off');
  }

  function renderServices() {
    updateServiceState();
    $('resultCount').textContent = `${services.length} 个服务项目`;
    const box = $('content');
    if (!apiOnline) {
      const g = currentGuide();
      box.innerHTML = `<div class="empty"><b>本地服务未启动（${esc(g.label)}）</b><br>
        ${esc(g.startTool)}，浏览器会自动打开页面。<br>
        然后回到这里点「刷新状态」。<br>
        原 HTML 版本管理功能不受影响。
        <div style="margin-top:10px"><button class="btn small" data-open-help>查看平台配置指引</button></div></div>`;
      return;
    }
    if (!services.length) {
      box.innerHTML = '<div class="empty">还没有服务项目。点「添加服务」或「扫描目录」导入。</div>';
      return;
    }
    box.innerHTML = '<div class="svc-grid">' + services.map((s) => {
      const rt = s.runtime || {};
      const status = rt.status || 'stopped';
      const badge = status === 'running' ? '运行中' : status === 'error' ? '启动失败' : '已停止';
      const cls = status === 'running' ? 'on' : status === 'error' ? 'err' : '';
      const portText = status === 'running' ? (rt.port || s.port) : (s.port || rt.port || '—');
      return `<article class="svc-card ${status === 'running' ? 'running' : ''}" data-id="${esc(s.id)}">
        <div class="svc-head"><h3 title="${esc(s.path)}">${esc(s.name)}</h3><span class="svc-badge ${cls}">${badge}</span></div>
        <div class="svc-line">类型：${esc(s.kind)} · 端口：${portText}</div>
        <div class="svc-line" title="${esc(s.path)}">目录：${esc(s.path)}</div>
        <div class="svc-line">命令：<code>${esc(s.command)}</code></div>
        ${status === 'running' && rt.url ? `<div class="svc-line">地址：<a href="${esc(rt.url)}" target="_blank" rel="noopener">${esc(rt.url)}</a></div>` : ''}
        ${rt.error ? `<div class="svc-line">错误：${esc(rt.error)}</div>` : ''}
        ${serviceEnvHint(s)}
        <div class="svc-actions">
          ${status === 'running'
            ? '<button class="btn small" data-svc-action="open">打开</button><button class="btn small" data-svc-action="stop">停止</button>'
            : '<button class="btn small primary" data-svc-action="start">启动</button>'}
          <button class="btn small" data-svc-action="log">日志</button>
          <button class="btn small" data-svc-action="edit">配置</button>
          <button class="btn small danger" data-svc-action="delete">删除</button>
        </div>
      </article>`;
    }).join('') + '</div>';
  }

  function renderSidebar() {
    const visible = records.filter((r) => !r.hidden);
    $('countAll').textContent = visible.length;
    $('countHidden').textContent = records.length - visible.length;
    $('countFavorite').textContent = visible.filter((r) => !!r.favorite).length;
    $('countServices').textContent = services.length;
    const projects = new Map();
    visible.forEach((r) => {
      const name = String(r.project || '未分组');
      const old = projects.get(name) || { count: 0, latest: 0 };
      projects.set(name, { count: old.count + 1, latest: Math.max(old.latest, timeOf(r)) });
    });
    manualProjects.forEach((p) => { if (!projects.has(p)) projects.set(p, { count: 0, latest: 0 }); });
    let html = `<button class="project-item ${selectedProject ? '' : 'active'}" data-project="">全部项目 <span>${visible.length}</span></button>`;
    html += [...projects].sort((a, b) =>
      b[1].latest - a[1].latest || a[0].localeCompare(b[0], 'zh-CN')
    ).map(([p, info]) =>
      `<button class="project-item ${selectedProject === p ? 'active' : ''}" data-project="${esc(p)}">${esc(p)} <span>${info.count}</span></button>`
    ).join('');
    $('projectList').innerHTML = html;
    document.querySelectorAll('.scope').forEach((x) => x.classList.toggle('active', x.dataset.scope === scope));
  }

  function renderFilters() {
    const fp = $('filterProject');
    const fv = $('filterVersion');
    const oldProject = fp.value;
    const oldVersion = fv.value;
    const projectTimes = new Map();
    records.forEach((r) => {
      const p = String(r.project || '未分组');
      projectTimes.set(p, Math.max(projectTimes.get(p) || 0, timeOf(r)));
    });
    fp.innerHTML = '<option value="">项目：全部</option>' + [...projectTimes].sort((a, b) =>
      b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN')
    ).map(([p]) => `<option value="${esc(p)}">${esc(p)}</option>`).join('');
    fv.innerHTML = '<option value="">版本：全部</option>' + [...new Set(records.map((r) => r.version))].sort((a, b) => versionNum(b) - versionNum(a)).map((v) =>
      `<option value="${esc(v)}">${esc(v)}</option>`).join('');
    fp.value = [...fp.options].some((o) => o.value === oldProject) ? oldProject : '';
    fv.value = [...fv.options].some((o) => o.value === oldVersion) ? oldVersion : '';
  }

  function cardHtml(r) {
    const menu = [
      ['rename', '重命名'], ['group', '归档到…'], ['hide', r.hidden ? '显示' : '隐藏'],
      ['cover', '重新生成封面']
    ].map(([a, label]) => `<button data-action="${a}">${label}</button>`).join('') +
      '<button class="danger" data-action="delete">删除</button>';
    return `<article class="card ${r.hidden ? 'is-hidden' : ''}" data-id="${r.id}">
      <label class="card-check"><input type="checkbox" data-select="${r.id}" ${selected.has(r.id) ? 'checked' : ''}></label>
      <div class="cover">${hasCover(r)
        ? `<img src="${r.cover}" alt="封面">`
        : `<span>封面生成中<br><button class="regen" data-action="cover">重新生成</button></span>`}</div>
      <div class="card-body">
        <div class="card-title" title="${esc(r.title)}">${esc(r.title)}</div>
        <div class="card-sub">${esc(r.project)} · ${esc(r.version)}${r.hidden ? ' · 已隐藏' : ''}</div>
        <div class="card-path" title="${esc(r.path)}">${esc(r.path)}</div>
        <div class="card-time">${fmt(r.lastModified)}</div>
      </div>
      <div class="card-actions">
        <button class="btn" data-action="preview">预览</button>
        <button class="btn" data-action="open">打开</button>
        <button class="btn fav ${r.favorite ? 'on' : ''}" data-action="favorite">${r.favorite ? '已收藏' : '收藏'}</button>
        <button class="btn" data-action="menu">···</button>
      </div>
      <div class="card-menu">${menu}</div>
    </article>`;
  }

  function tableHtml(list) {
    const rows = list.map((r) => `<tr class="${r.hidden ? 'row-hidden' : ''}" data-id="${r.id}">
      <td><input type="checkbox" data-select="${r.id}" ${selected.has(r.id) ? 'checked' : ''}></td>
      <td>${hasCover(r) ? `<img class="thumb" src="${r.cover}" alt="封面">` : '<div class="thumb-empty">生成中</div>'}</td>
      <td class="name">${esc(r.title)}</td>
      <td>${esc(r.project)}</td>
      <td>${esc(r.version)}</td>
      <td class="path" title="${esc(r.path)}">${esc(r.path)}</td>
      <td class="time">${fmt(r.lastModified)}</td>
      <td>
        <button class="btn small" data-action="preview">预览</button>
        <button class="btn small" data-action="open">打开</button>
        <button class="btn small fav ${r.favorite ? 'on' : ''}" data-action="favorite">${r.favorite ? '已收藏' : '收藏'}</button>
        <button class="btn small" data-action="rename">改名</button>
        <button class="btn small" data-action="group">归档</button>
        <button class="btn small" data-action="hide">${r.hidden ? '显示' : '隐藏'}</button>
        <button class="btn small danger" data-action="delete">删除</button>
      </td>
    </tr>`).join('');
    return `<table><thead><tr>
      <th></th><th>封面</th><th>名称</th><th>项目</th><th>版本</th><th>路径</th><th>生成时间</th><th>操作</th>
    </tr></thead><tbody>${rows}</tbody></table>`;
  }

  function render() {
    renderSidebar();
    renderFilters();
    if (scope === 'services') {
      $('servicebar').hidden = false;
      $('batchbar').hidden = true;
      renderServices();
      return;
    }
    $('servicebar').hidden = true;
    const list = visibleRecords();
    $('resultCount').textContent = `显示 ${list.length} / ${records.length} 个版本`;
    $('batchbar').hidden = selected.size === 0;
    $('batchText').textContent = `已选 ${selected.size} 项`;
    const content = $('content');
    if (!list.length) {
      content.innerHTML = '<div class="empty">没有匹配的版本。扫描目录或导入 HTML 开始。</div>';
    } else if (view === 'grid') {
      content.innerHTML = `<div class="grid">${list.map(cardHtml).join('')}</div>`;
    } else {
      content.innerHTML = tableHtml(list);
    }
  }

  function setView(next) {
    view = next;
    localStorage.setItem('hvm.view', next);
    $('viewGrid').classList.toggle('active', next === 'grid');
    $('viewList').classList.toggle('active', next === 'list');
    render();
  }

  function openPreview(id) {
    const r = find(id);
    if (!r) return;
    currentId = id;
    $('pvTitle').textContent = r.title;
    $('pvMeta').innerHTML = `<span>路径：${esc(r.path)}</span><span>项目：${esc(r.project)} · 版本：${esc(r.version)}</span><span>生成：${fmt(r.lastModified)}</span>`;
    $('pvHide').textContent = r.hidden ? '显示' : '隐藏';
    $('pvFav').textContent = r.favorite ? '取消收藏' : '收藏';
    $('pvFav').classList.toggle('on', !!r.favorite);
    $('previewOverlay').hidden = false;
    $('pvFrame').srcdoc = '<p style="font:13px -apple-system,sans-serif;color:#8a8a8e;padding:14px">加载中…</p>';
    readSource(r).then((html) => { if (currentId === id) $('pvFrame').srcdoc = html; }).catch((e) => toast(e.message));
  }

  function openingLoaderHtml() {
    return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>正在打开…</title><style>' +
      ':root{color-scheme:light dark;--bg:#f2f2f7;--label:#000;--label2:rgba(60,60,67,.62);' +
      '--track:rgba(60,60,67,.18);--accent:#007aff}' +
      '@media (prefers-color-scheme:dark){:root{--bg:#000;--label:#fff;--label2:rgba(235,235,245,.6);' +
      '--track:rgba(84,84,88,.65);--accent:#0a84ff}}' +
      'html,body{margin:0;height:100%;display:grid;place-items:center;background:var(--bg);color:var(--label);' +
      'font:14px -apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Microsoft YaHei",sans-serif}' +
      '.box{text-align:center}' +
      '.spin{width:36px;height:36px;margin:0 auto 14px;border:3px solid var(--track);border-top-color:var(--accent);' +
      'border-radius:50%;animation:sp .75s linear infinite}' +
      '@keyframes sp{to{transform:rotate(360deg)}}' +
      'p{margin:0;color:var(--label2)}' +
      '@media (prefers-reduced-motion:reduce){.spin{animation-duration:2s}}' +
      '</style></head><body><div class="box"><div class="spin"></div><p>正在打开 HTML 版本…</p></div></body></html>';
  }

  async function openOriginal(rec) {
    if (!rec) return;
    if (!isHtmlRecord(rec)) { toast('仅 HTML 版本可在浏览器标签页直接打开'); return; }
    if (!rec.handle && !rec.file) { toast('原文件不可用'); return; }

    const existing = openTabs.get(rec.id);
    if (existing) {
      if (existing.win && !existing.win.closed) { existing.win.focus(); return; }
      if (existing.url) URL.revokeObjectURL(existing.url);
      openTabs.delete(rec.id);
    }

    // 同步开同名标签页：同名窗口天然复用，刷新后仍可去重
    const name = 'hvm-open-' + rec.id;
    let win = null;
    try {
      win = window.open('', name);
    } catch (_) { /* 弹窗被拦截，走 <a> 回退 */ }
    const startedAt = Date.now();
    if (win && !win.closed) {
      win.focus();
      try {
        win.document.open();
        win.document.write(openingLoaderHtml());
        win.document.close();
      } catch (_) { /* 跨域或受限时忽略 */ }
    }

    let url = null;
    try {
      // 重新构造 text/html Blob：部分 File 的 type 为空或非 text/html，
      // 直接 createObjectURL(blob) 会让浏览器把源码当纯文本显示
      const html = await readSource(rec);
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      url = URL.createObjectURL(blob);
      // 动画至少停留 600ms，避免读取太快导致标签页一闪而过
      const remain = 600 - (Date.now() - startedAt);
      if (win && !win.closed && remain > 0) await new Promise((r) => setTimeout(r, remain));
      if (win && !win.closed) {
        win.location.href = url;
      } else {
        const a = document.createElement('a');
        a.href = url;
        a.target = name;
        a.rel = 'noopener';
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
      openTabs.set(rec.id, { win, url });
    } catch (e) {
      if (win && !win.closed) win.close();
      if (url) URL.revokeObjectURL(url);
      toast(e.message);
    }
  }

  async function toggleFavorite(id, force) {
    const r = find(id);
    if (!r) return;
    const next = typeof force === 'boolean' ? force : !r.favorite;
    if (next === !!r.favorite) return;
    r.favorite = next;
    await putRecord(r);
    if (currentId === id) {
      $('pvFav').textContent = next ? '取消收藏' : '收藏';
      $('pvFav').classList.toggle('on', next);
    }
    render();
  }

  function openRename(id) {
    const r = find(id);
    if (!r) return;
    renameTargetId = id;
    $('renameInput').value = r.title;
    $('renameOverlay').hidden = false;
    $('renameInput').focus();
  }

  function projectFolderNames() {
    const map = new Map();
    records.forEach((r) => {
      const p = String(r.project || '未分组');
      map.set(p, Math.max(map.get(p) || 0, timeOf(r)));
    });
    manualProjects.forEach((p) => { if (!map.has(p)) map.set(p, 0); });
    return [...map].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN')).map(([p]) => p);
  }

  function openArchive(ids) {
    const targets = [...ids].filter((id) => !!find(id));
    if (!targets.length) return;
    archiveTargetIds = targets;
    const names = projectFolderNames();
    const first = find(targets[0]);
    const same = targets.every((id) => find(id).project === first.project);
    const sel = $('archiveSelect');
    sel.innerHTML = names.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join('') +
      '<option value="__new__">＋ 新建项目文件夹…</option>';
    if (same && names.includes(first.project)) sel.value = first.project;
    else sel.selectedIndex = 0;
    $('archiveNew').value = '';
    $('archiveNew').hidden = true;
    $('archiveHint').textContent = targets.length === 1
      ? `当前项目：${first.project}。选择目标文件夹，或新建。`
      : `已选 ${targets.length} 个版本。选择目标文件夹，或新建。`;
    $('archiveOverlay').hidden = false;
    sel.focus();
  }

  function openServiceEditor(id) {
    svcEditorId = id || null;
    const s = id ? services.find((x) => x.id === id) : null;
    $('serviceEditorTitle').textContent = s ? '配置服务项目' : '添加服务项目';
    $('svcName').value = s ? s.name : '';
    $('svcPath').value = s ? s.path : '';
    $('svcCwd').value = s ? (s.cwd || '') : '';
    $('svcCommand').value = s ? s.command : 'npm run dev -- --port $PORT';
    $('svcPort').value = s ? (s.port || 5173) : 5173;
    $('svcKind').value = s ? (s.kind || 'custom') : 'node';
    $('serviceEditorOverlay').hidden = false;
    $('svcName').focus();
  }

  async function refreshServiceLog() {
    if (!svcLogId) return;
    try {
      const d = await api('/api/services/' + encodeURIComponent(svcLogId) + '/log?tail=300');
      $('svcLogText').textContent = d.log || '（暂无日志）';
    } catch (e) {
      $('svcLogText').textContent = e.message;
    }
  }

  async function svcAction(id, action) {
    const s = services.find((x) => x.id === id);
    if (!s) return;
    if (action === 'edit') return openServiceEditor(id);
    if (action === 'delete') {
      if (!confirm(`删除服务项目「${s.name}」？仅移除管理器配置，不删除项目文件。`)) return;
      try {
        await api('/api/services/' + encodeURIComponent(id), { method: 'DELETE' });
        await loadServices(true);
        toast('已删除服务项目');
      } catch (e) { toast(e.message); }
      return;
    }
    if (action === 'open') {
      const url = s.runtime && s.runtime.url;
      if (url) window.open(url, '_blank', 'noopener');
      else toast('服务未运行');
      return;
    }
    if (action === 'log') {
      svcLogId = id;
      $('svcLogTitle').textContent = s.name + ' - 运行日志';
      $('svcLogText').textContent = '加载中…';
      $('serviceLogOverlay').hidden = false;
      await refreshServiceLog();
      return;
    }
    if (action === 'start' || action === 'stop') {
      if (action === 'start') {
        await loadEnvironment(true);
        const check = (envInfo && envInfo.serviceChecks && envInfo.serviceChecks[id]) || null;
        if (check && check.missing.length) {
          const names = check.missing.map((k) => ({ node: 'Node.js', npm: 'npm', python: 'Python' }[k] || k)).join('、');
          toast(`缺少 ${names}，已打开配置指引`);
          openHelp();
          return;
        }
      }
      try {
        await api('/api/services/' + encodeURIComponent(id) + '/' + action, { method: 'POST' });
        await loadServices(true);
        toast(action === 'start' ? '已启动：' + s.name : '已停止：' + s.name);
      } catch (e) { toast(e.message); }
    }
  }

  async function browseServices(dir) {
    try {
      const d = await api('/api/browse', { method: 'POST', body: { path: dir || '' } });
      $('svcBrowsePath').textContent = d.path;
      svcParentPath = d.parent || d.path;
      $('svcScanInput').value = d.path;
      $('svcDirList').innerHTML = d.dirs.length
        ? d.dirs.map((x) => `<button class="dir-item" data-dir="${esc(x.path)}">${esc(x.name)}</button>`).join('')
        : '<div class="dir-item">（无子目录）</div>';
    } catch (e) { toast(e.message); }
  }

  async function detectServices() {
    const root = $('svcScanInput').value.trim();
    if (!root) { toast('请输入目录'); return; }
    $('svcScanResult').textContent = '扫描中…';
    try {
      const d = await api('/api/detect', { method: 'POST', body: { path: root, depth: $('svcDeep').checked ? 2 : 0 } });
      svcCandidates = d.candidates || [];
      $('svcScanResult').innerHTML = svcCandidates.length
        ? svcCandidates.map((c, i) => `<label class="cand-row"><input type="checkbox" data-cand="${i}" checked><span class="cand-main"><b>${esc(c.name)}</b><span>${esc(c.kind)} · ${esc(c.command)}<br>${esc(c.path)}</span></span></label>`).join('')
        : '未发现可启动项目（查找 package.json / pyproject.toml / requirements.txt / index.html 等）。';
    } catch (e) {
      svcCandidates = [];
      $('svcScanResult').textContent = e.message;
    }
  }

  async function importServiceCandidates(list) {
    if (!list || !list.length) { toast('没有可导入的项目'); return 0; }
    let n = 0;
    for (const c of list) {
      if (!c || services.some((s) => s.path === c.path)) continue;
      try {
        await api('/api/services', {
          method: 'POST',
          body: { name: c.name, path: c.path, cwd: c.path, command: c.command, port: 5173 + n, kind: c.kind }
        });
        n++;
      } catch (e) { toast(e.message); }
    }
    await loadServices(true);
    return n;
  }

  function askDelete(ids) {
    deleteTargetIds = [...ids];
    const one = ids.length === 1;
    const name = one && find(ids[0]) ? find(ids[0]).title : '';
    $('confirmText').textContent = one
      ? `即将删除「${name}」。原文件默认保留；删除后不可撤销。`
      : `即将从清单移除 ${ids.length} 个版本。原文件默认保留；删除后不可撤销。`;
    $('confirmOverlay').hidden = false;
  }

  async function removeRecords(deleteFile) {
    let removedFiles = 0;
    for (const id of deleteTargetIds) {
      const r = find(id);
      if (!r) continue;
      if (deleteFile && r.handle && typeof r.handle.remove === 'function') {
        try {
          await r.handle.remove();
          removedFiles++;
        } catch (e) {
          console.error(e);
        }
      }
      await delRecord(id);
      const tab = openTabs.get(id);
      if (tab) {
        if (tab.win && !tab.win.closed) tab.win.close();
        if (tab.url) URL.revokeObjectURL(tab.url);
        openTabs.delete(id);
      }
      coverQueue = coverQueue.filter((queued) => queued !== id);
      [...coverFailed].forEach((key) => { if (key.startsWith(id + ':')) coverFailed.delete(key); });
    }
    records = records.filter((r) => !deleteTargetIds.includes(r.id));
    deleteTargetIds.forEach((id) => selected.delete(id));
    if (deleteTargetIds.includes(currentId)) currentId = null;
    $('confirmOverlay').hidden = true;
    $('previewOverlay').hidden = true;
    render();
    toast(deleteFile
      ? `已移除 ${deleteTargetIds.length} 条，删除本地文件 ${removedFiles} 个`
      : `已从清单移除 ${deleteTargetIds.length} 条，原文件保留`);
  }

  function switchTab(tab) {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tab));
    $('scanPane').hidden = tab !== 'scan';
    $('importPane').hidden = tab !== 'import';
  }

  async function runScan() {
    const opts = {
      project: $('optProject').checked,
      version: $('optVersion').checked,
      skipHidden: $('optSkipHidden').checked,
      cover: $('optCover').checked
    };
    let items = [];
    if (dirHandle) {
      if (!(await ensureDirPermission())) { toast('目录权限未授予'); return; }
      $('scanResult').textContent = '正在扫描…';
      try {
        items = await collectFromDir();
      } catch (e) {
        toast('扫描失败：' + e.message);
        return;
      }
    } else if (fallbackFiles.length) {
      items = fallbackFiles;
    } else {
      toast('请先选择目录');
      return;
    }
    const r = await upsertItems(items, opts);
    let line = `发现 ${items.length} 个 HTML · 新增 ${r.added} · 更新 ${r.updated} · 未变 ${r.unchanged} · 跳过 ${r.skipped}`;
    $('scanResult').textContent = line;
    if (opts.cover) {
      const queued = records.filter((x) => !hasCover(x) && items.some((i) => i.path === x.path)).length;
      if (queued) $('scanResult').textContent = line + `\n后台自动生成封面 ${queued} 张`;
    }
  }

  async function importViaHandles(handles) {
    const items = handles.map((h) => ({ name: h.name, handle: h, path: h.name }));
    const r = await upsertItems(items, {
      project: true, version: true, skipHidden: false, cover: $('optCover').checked
    });
    $('importResult').textContent = `导入 ${items.length} 个 · 新增 ${r.added} · 更新 ${r.updated}`;
  }

  function bindEvents() {
    $('scopes').addEventListener('click', (e) => {
      const b = e.target.closest('[data-scope]');
      if (!b) return;
      scope = b.dataset.scope;
      document.querySelectorAll('.scope').forEach((x) => x.classList.toggle('active', x === b));
      selected.clear();
      if (scope === 'services') void loadServices(true);
      render();
    });
    $('btnHelp').onclick = openHelp;
    var showcaseBtn = $('btnShowcase');
    if (showcaseBtn) showcaseBtn.onclick = function () { window.open('showcase.html', '_blank'); };

    // 深浅色切换：跟系统走，但手动选过就记住
    var themeBtn = $('btnTheme');
    var syncThemeIcon = function () {
      var dark = document.documentElement.getAttribute('data-theme') === 'dark';
      if (themeBtn) {
        themeBtn.textContent = dark ? '☾' : '☀';
        themeBtn.title = dark ? '当前深色，点击切到浅色' : '当前浅色，点击切到深色';
      }
    };
    syncThemeIcon();
    if (themeBtn) {
      themeBtn.onclick = function () {
        var next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
        document.documentElement.setAttribute('data-theme', next);
        try { localStorage.setItem('hvm-theme', next); } catch (e) { /* 无痕模式下忽略 */ }
        syncThemeIcon();
      };
    }
    $('projectList').addEventListener('click', (e) => {
      const b = e.target.closest('[data-project]');
      if (!b) return;
      selectedProject = b.dataset.project;
      render();
    });
    $('search').addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(render, 140);
    });
    ['filterProject', 'filterVersion', 'filterStatus', 'sortBy'].forEach((id) => $(id).addEventListener('change', render));
    $('btnReset').onclick = () => {
      $('search').value = '';
      selectedProject = '';
      ['filterProject', 'filterStatus', 'sortBy'].forEach((id) => { $(id).selectedIndex = 0; });
      $('filterVersion').selectedIndex = 0;
      selected.clear();
      render();
    };
    $('viewGrid').onclick = () => setView('grid');
    $('viewList').onclick = () => setView('list');

    $('btnImport').onclick = () => { switchTab('import'); $('scanOverlay').hidden = false; };
    $('btnScan').onclick = () => { switchTab('scan'); $('scanOverlay').hidden = false; };
    $('btnScanSide').onclick = () => { switchTab('scan'); $('scanOverlay').hidden = false; };
    document.querySelectorAll('[data-close]').forEach((b) => {
      b.onclick = () => { $(b.dataset.close).hidden = true; };
    });
    document.addEventListener('click', (e) => {
      const copy = e.target.closest('[data-copy]');
      if (copy) { copyText(copy.dataset.copy); return; }
      const help = e.target.closest('[data-open-help]');
      if (help) openHelp();
    });
    document.querySelectorAll('.overlay').forEach((o) => {
      o.addEventListener('click', (e) => { if (e.target === o) o.hidden = true; });
    });
    document.querySelectorAll('.tab').forEach((t) => { t.onclick = () => switchTab(t.dataset.tab); });

    $('btnServiceAdd').onclick = () => openServiceEditor(null);
    $('btnServiceRefresh').onclick = () => { void loadServices(false); void loadEnvironment(true); };
    $('btnEnvCheck').onclick = () => { void loadEnvironment(false); toast('环境已重新检测'); };
    $('btnEnvRefresh').onclick = () => { void loadEnvironment(false); };
    $('btnServiceScan').onclick = () => {
      $('serviceScanOverlay').hidden = false;
      $('svcScanResult').textContent = '扫描结果会显示在这里。';
      svcCandidates = [];
      void browseServices('');
    };
    $('btnSvcParent').onclick = () => { if (svcParentPath) void browseServices(svcParentPath); };
    $('btnSvcGo').onclick = () => void browseServices($('svcScanInput').value.trim());
    $('btnSvcDetect').onclick = () => void detectServices();
    $('svcDirList').addEventListener('click', (e) => {
      const b = e.target.closest('[data-dir]');
      if (b) void browseServices(b.dataset.dir);
    });
    $('btnSvcImport').onclick = async () => {
      const boxes = [...$('svcScanResult').querySelectorAll('[data-cand]')].filter((x) => x.checked);
      if (!boxes.length) { toast('未选择项目'); return; }
      const list = boxes.map((x) => svcCandidates[Number(x.dataset.cand)]);
      $('serviceScanOverlay').hidden = true;
      const n = await importServiceCandidates(list);
      toast(`已导入 ${n} 个服务项目`);
    };
    $('btnSvcImportAll').onclick = async () => {
      if (!svcCandidates.length) { toast('请先扫描目录'); return; }
      $('serviceScanOverlay').hidden = true;
      const n = await importServiceCandidates(svcCandidates);
      toast(`已导入 ${n} 个服务项目`);
    };
    $('btnSvcLogRefresh').onclick = () => void refreshServiceLog();
    $('btnServiceSave').onclick = async () => {
      const body = {
        name: $('svcName').value.trim(),
        path: $('svcPath').value.trim(),
        cwd: $('svcCwd').value.trim(),
        command: $('svcCommand').value.trim(),
        port: Number($('svcPort').value) || 5173,
        kind: $('svcKind').value
      };
      if (!body.name || !body.path || !body.command) { toast('名称、目录、命令不能为空'); return; }
      try {
        if (svcEditorId) await api('/api/services/' + encodeURIComponent(svcEditorId), { method: 'PUT', body });
        else await api('/api/services', { method: 'POST', body });
        $('serviceEditorOverlay').hidden = true;
        await loadServices(true);
        toast(svcEditorId ? '已保存配置' : '已添加服务项目');
      } catch (e) { toast(e.message); }
    };

    $('btnRefreshCovers').onclick = () => {
      const targets = visibleRecords().filter((r) => !hasCover(r));
      enqueueMissingCovers(targets);
      toast(targets.length ? `后台生成封面 ${targets.length} 张` : '没有缺封面的版本');
    };

    $('btnAddProject').onclick = async () => {
      const name = prompt('项目名称');
      if (!name || !name.trim()) return;
      const p = name.trim();
      if (!manualProjects.includes(p)) {
        manualProjects.push(p);
        await setMeta('manualProjects', manualProjects);
        render();
      }
    };

    $('content').addEventListener('click', async (e) => {
      const sel = e.target.closest('[data-select]');
      if (sel) {
        if (sel.checked) selected.add(sel.dataset.select);
        else selected.delete(sel.dataset.select);
        render();
        return;
      }
      const svcBtn = e.target.closest('[data-svc-action]');
      if (svcBtn) {
        const card = svcBtn.closest('[data-id]');
        if (card) void svcAction(card.dataset.id, svcBtn.dataset.svcAction);
        return;
      }
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const host = btn.closest('[data-id]');
      const id = host ? host.dataset.id : null;
      const action = btn.dataset.action;
      if (action === 'menu') {
        host.classList.toggle('menu-open');
        return;
      }
      if (!id) return;
      const r = find(id);
      if (!r) return;
      if (action === 'preview') openPreview(id);
      else if (action === 'open') openOriginal(r);
      else if (action === 'favorite') toggleFavorite(id);
      else if (action === 'rename') openRename(id);
      else if (action === 'cover') {
        if (await generateCover(r)) toast('封面已更新');
      } else if (action === 'hide') {
        r.hidden = !r.hidden;
        await putRecord(r);
        render();
      } else if (action === 'group') {
        openArchive([id]);
      } else if (action === 'delete') askDelete([id]);
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.card-menu') && !e.target.closest('[data-action="menu"]')) {
        document.querySelectorAll('.card.menu-open').forEach((c) => c.classList.remove('menu-open'));
      }
    });

    $('batchbar').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-batch]');
      if (!btn) return;
      const action = btn.dataset.batch;
      if (action === 'clear') { selected.clear(); render(); return; }
      const ids = [...selected];
      if (action === 'cover') {
        let done = 0;
        for (const id of ids) {
          const r = find(id);
          if (r && await generateCover(r, { silent: true })) done++;
        }
        selected.clear();
        render();
        toast(`已更新封面 ${done} 个`);
      } else if (action === 'favorite' || action === 'unfavorite') {
        const next = action === 'favorite';
        for (const id of ids) await toggleFavorite(id, next);
        selected.clear();
        render();
        toast(next ? `已收藏 ${ids.length} 个版本` : `已取消收藏 ${ids.length} 个版本`);
      } else if (action === 'hide') {
        for (const id of ids) {
          const r = find(id);
          if (r) { r.hidden = true; await putRecord(r); }
        }
        selected.clear();
        render();
        toast(`已隐藏 ${ids.length} 个版本`);
      } else if (action === 'archive') {
        selected.clear();
        render();
        openArchive(ids);
      } else if (action === 'delete') {
        askDelete(ids);
      }
    });

    $('pvOpen').onclick = () => { const r = find(currentId); if (r) openOriginal(r); };
    $('pvFav').onclick = () => { if (currentId) toggleFavorite(currentId); };
    $('pvCover').onclick = async () => {
      const r = find(currentId);
      if (r && await generateCover(r)) toast('封面已更新');
    };
    $('pvRename').onclick = () => openRename(currentId);
    $('pvArchive').onclick = () => { if (currentId) openArchive([currentId]); };
    $('pvHide').onclick = async () => {
      const r = find(currentId);
      if (!r) return;
      r.hidden = !r.hidden;
      await putRecord(r);
      $('pvHide').textContent = r.hidden ? '显示' : '隐藏';
      render();
    };
    $('pvDelete').onclick = () => { if (currentId) askDelete([currentId]); };

    $('btnRenameSave').onclick = async () => {
      const r = find(renameTargetId);
      const name = $('renameInput').value.trim();
      if (!r || !name) { toast('名称不能为空'); return; }
      r.title = name;
      await putRecord(r);
      $('renameOverlay').hidden = true;
      if (currentId === r.id) $('pvTitle').textContent = name;
      render();
      toast('已重命名');
    };
    $('renameInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') $('btnRenameSave').click();
    });

    $('archiveSelect').addEventListener('change', () => {
      const isNew = $('archiveSelect').value === '__new__';
      $('archiveNew').hidden = !isNew;
      if (isNew) $('archiveNew').focus();
    });
    $('archiveNew').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') $('btnArchiveSave').click();
    });
    $('btnArchiveSave').onclick = async () => {
      const choice = $('archiveSelect').value;
      const p = choice === '__new__' ? $('archiveNew').value.trim() : choice;
      if (!p) { toast('请选择或输入项目文件夹'); return; }
      if (!manualProjects.includes(p)) {
        manualProjects.push(p);
        await setMeta('manualProjects', manualProjects);
      }
      const targets = archiveTargetIds.slice();
      for (const id of targets) {
        const r = find(id);
        if (r) { r.project = p; await putRecord(r); }
      }
      archiveTargetIds = [];
      selected.clear();
      $('archiveOverlay').hidden = true;
      if (currentId && targets.includes(currentId) && !$('previewOverlay').hidden) {
        const r = find(currentId);
        if (r) $('pvMeta').innerHTML = `<span>路径：${esc(r.path)}</span><span>项目：${esc(r.project)} · 版本：${esc(r.version)}</span><span>生成：${fmt(r.lastModified)}</span>`;
      }
      render();
      toast(`已归档 ${targets.length} 个版本到「${p}」`);
    };

    $('confirmRemoveOnly').onclick = () => removeRecords(false);
    $('confirmDeleteFile').onclick = async () => {
      const canDelete = deleteTargetIds.every((id) => {
        const r = find(id);
        return r && r.handle && typeof r.handle.remove === 'function';
      });
      if (!canDelete) {
        toast('当前浏览器不支持直接删除本地文件，已改为仅从清单移除。');
        await removeRecords(false);
      } else {
        await removeRecords(true);
      }
    };

    $('btnPickDir').onclick = async () => {
      if (typeof window.showDirectoryPicker === 'function') {
        try {
          dirHandle = await window.showDirectoryPicker({ mode: 'read' });
          await setMeta('dirHandle', dirHandle);
          $('dirPath').textContent = dirHandle.name;
          toast('目录已选择');
        } catch (e) {
          if (e.name !== 'AbortError') toast(e.message);
        }
      } else {
        $('dirInput').click();
      }
    };
    $('dirInput').onchange = (e) => {
      fallbackFiles = fallbackItems(e.target.files);
      $('dirPath').textContent = `已选 ${fallbackFiles.length} 个文件（兼容模式）`;
      e.target.value = '';
    };
    $('btnRunScan').onclick = runScan;

    $('btnPickFiles').onclick = () => {
      if (typeof window.showOpenFilePicker === 'function') {
        window.showOpenFilePicker({
          multiple: true,
          types: [{ description: 'HTML 文件', accept: { 'text/html': ['.html', '.htm'] } }]
        }).then(importViaHandles).catch((e) => {
          if (e.name !== 'AbortError') toast(e.message);
        });
      } else {
        $('fileInput').click();
      }
    };
    $('fileInput').onchange = async (e) => {
      const items = fallbackItems(e.target.files);
      const r = await upsertItems(items, {
        project: true, version: true, skipHidden: false, cover: $('optCover').checked
      });
      $('importResult').textContent = `导入 ${items.length} 个 · 新增 ${r.added} · 更新 ${r.updated}`;
      e.target.value = '';
    };
  }

  async function init() {
    await detectApiBase();
    db = await openDB();
    records = await getAll('versions');
    manualProjects = (await getMeta('manualProjects')) || [];
    try {
      dirHandle = (await getMeta('dirHandle')) || null;
      if (dirHandle) $('dirPath').textContent = dirHandle.name;
    } catch (e) {
      dirHandle = null;
    }
    setView(view);
    bindEvents();
    await loadEnvironment(true);
    render();
    void loadServices(true);
    setInterval(() => {
      if (scope === 'services' && $('serviceLogOverlay').hidden && $('serviceEditorOverlay').hidden) void loadServices(true);
    }, 4000);
    enqueueMissingCovers(records);
    window.addEventListener('beforeunload', () => {
      openTabs.forEach((tab) => { if (tab.url) URL.revokeObjectURL(tab.url); });
      openTabs.clear();
    });
  }

  init().catch((e) => {
    console.error(e);
    toast('初始化失败：' + e.message);
  });
})();
