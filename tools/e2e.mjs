// 真实浏览器端到端测试：Node 零依赖启动本机 Edge/Chrome（headless + CDP），
// 通过本地 HTTP 服务加载扩展页面（注入 chrome.bookmarks / storage / runtime 桩），验证真实渲染与交互。
// 用法：node tools/e2e.mjs   （可用环境变量 BROWSER_PATH 指定浏览器可执行文件）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- 1. 临时目录：复制运行时文件 + 写桩脚本 ---------- */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'omo-e2e-'));
for (const f of ['newtab.html', 'newtab.js', 'style.css', 'options.html', 'options.css', 'options.js', 'manifest.json']) {
  fs.copyFileSync(path.join(ROOT, f), path.join(tmp, f));
}
for (const d of ['src', 'fonts', 'icons']) {
  fs.cpSync(path.join(ROOT, d), path.join(tmp, d), { recursive: true });
}

const STUB = `
(function () {
  // 书签树夹具：0=根，1=书签栏，2=其他书签，3=移动设备书签（应被排除）
  const tree = { id: '0', title: '', children: [
    { id: '1', title: '书签栏', parentId: '0', children: [
      { id: 'b1', title: 'React 官方文档', url: 'https://react.dev/', parentId: '1', index: 0 },
      { id: 'f1', title: '资料夹', parentId: '1', index: 1, children: [
        { id: 'b2', title: 'Inner', url: 'https://inner.example/', parentId: 'f1', index: 0 }
      ] },
      { id: 'b3', title: 'Third', url: 'https://three.example/', parentId: '1', index: 2 }
    ] },
    { id: '2', title: '其他书签', parentId: '0', children: [
      { id: 'b4', title: 'Fourth', url: 'https://four.example/', parentId: '2', index: 0 }
    ] },
    { id: '3', title: '移动设备书签', parentId: '0', children: [] }
  ] };
  const L = { created: [], removed: [], changed: [], moved: [], storage: [] };
  const fire = (list, args) => list.forEach(fn => { try { fn.apply(null, args); } catch (e) { /* 测试桩忽略 */ } });
  window.__opened = [];
  window.__optionsOpened = 0;
  window.__treeCalls = 0;
  window.__storageSets = 0;
  window.__localSets = 0;
  window.__localGetError = false;
  window.__localSetError = false;
  window.__fire = (type, ...args) => fire(L[type] || [], args);
  window.open = function (u, target, features) { window.__opened.push([u, target, features]); return null; };

  function find(id, node) {
    node = node || tree;
    if (node.id === id) return node;
    for (const c of (node.children || [])) { const r = find(id, c); if (r) return r; }
    return null;
  }
  function remove(node, id) {
    const i = (node.children || []).findIndex(c => c.id === id);
    if (i >= 0) return node.children.splice(i, 1)[0];
    for (const c of (node.children || [])) { const r = remove(c, id); if (r) return r; }
    return null;
  }
  const clone = o => JSON.parse(JSON.stringify(o));
  const SYNC_KEY = 'omo_stub_sync';

  const chromeStub = {
    runtime: {
      getURL(p) {
        const clean = String(p).replace(/^\\/+/, '');
        return location.origin + '/' + (clean === 'newtab.html' ? 'harness.html' : clean);
      },
      openOptionsPage() { window.__optionsOpened++; return Promise.resolve(); }
    },
    storage: {
      sync: {
        get(defaults) {
          let saved = {};
          try { saved = JSON.parse(localStorage.getItem(SYNC_KEY) || '{}'); } catch (e) {}
          const result = Object.assign({}, defaults, saved);
          const delay = Number(localStorage.getItem('omo_stub_sync_delay') || 0);
          return new Promise(resolve => setTimeout(() => resolve(result), delay > 0 ? delay : 0));
        },
        set(obj) {
          window.__storageSets++;
          let saved = {};
          try { saved = JSON.parse(localStorage.getItem(SYNC_KEY) || '{}'); } catch (e) {}
          const merged = Object.assign(saved, obj);
          localStorage.setItem(SYNC_KEY, JSON.stringify(merged));
          setTimeout(() => fire(L.storage, [{}, 'sync']), 0);   // chrome.storage.onChanged(changes, areaName)
          return Promise.resolve();
        }
      },
      local: {
        get(keys) {
          if (window.__localGetError) return Promise.reject(new Error('local get failed'));
          let saved = {};
          try { saved = JSON.parse(localStorage.getItem('omo_stub_local') || '{}'); } catch (e) {}
          if (typeof keys === 'string') return Promise.resolve(saved[keys] === undefined ? {} : { [keys]: saved[keys] });
          if (Array.isArray(keys)) {
            const out = {};
            keys.forEach(k => { if (saved[k] !== undefined) out[k] = saved[k]; });
            return Promise.resolve(out);
          }
          return Promise.resolve(Object.assign({}, saved));
        },
        set(obj) {
          window.__localSets++;
          if (window.__localSetError) return Promise.reject(new Error('local set failed'));
          let saved = {};
          try { saved = JSON.parse(localStorage.getItem('omo_stub_local') || '{}'); } catch (e) {}
          const changes = {};
          for (const k of Object.keys(obj)) {
            changes[k] = { oldValue: saved[k], newValue: obj[k] };
            saved[k] = obj[k];
          }
          localStorage.setItem('omo_stub_local', JSON.stringify(saved));
          setTimeout(() => fire(L.storage, [changes, 'local']), 0);
          return Promise.resolve();
        }
      },
      onChanged: { addListener(fn) { L.storage.push(fn); } }
    },
    bookmarks: {
      getTree() { window.__treeCalls++; return Promise.resolve([clone(tree)]); },
      create(info) {
        const parent = find(info.parentId) || tree;
        const node = { id: 'n' + Date.now(), title: info.title || '', url: info.url, parentId: parent.id };
        (parent.children = parent.children || []).push(node);
        setTimeout(() => fire(L.created, [node.id, node]), 0);
        return Promise.resolve(node);
      },
      update(id, patch) {
        const node = find(id);
        if (node) Object.assign(node, patch);
        setTimeout(() => fire(L.changed, [id, patch]), 0);
        return Promise.resolve(node || {});
      },
      move(id, info) {
        const node = remove(tree, id);
        const parent = find(info.parentId) || tree;
        if (node) { node.parentId = parent.id; (parent.children = parent.children || []).push(node); }
        setTimeout(() => fire(L.moved, [id, info]), 0);
        return Promise.resolve(node || {});
      },
      remove(id) { const node = remove(tree, id); setTimeout(() => fire(L.removed, [id]), 0); return Promise.resolve(node || {}); },
      removeTree(id) { return this.remove(id); },
      onCreated: { addListener(fn) { L.created.push(fn); } },
      onRemoved: { addListener(fn) { L.removed.push(fn); } },
      onChanged: { addListener(fn) { L.changed.push(fn); } },
      onMoved: { addListener(fn) { L.moved.push(fn); } }
    }
  };
  // 同页模拟一次 storage.sync 写入并触发 onChanged（跨标签页事件在桩里无法传递）
  window.__setSync = function (obj) {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(SYNC_KEY) || '{}'); } catch (e) {}
    localStorage.setItem(SYNC_KEY, JSON.stringify(Object.assign(saved, obj)));
    fire(L.storage, [{}, 'sync']);
  };
  // 模拟另一个标签页写入 chrome.storage.local 并触发 onChanged
window.__setLocal = function (key, value) {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('omo_stub_local') || '{}'); } catch (e) {}
  const oldValue = saved[key];
  saved[key] = value;
  localStorage.setItem('omo_stub_local', JSON.stringify(saved));
  fire(L.storage, [{ [key]: { oldValue, newValue: value } }, 'local']);
};

// 本地同步文件夹测试桩：假的 FileSystemFileHandle（无真实文件对话框），内容保存在 window.__syncFile
window.__syncFile = { name: 'work-notes.json', text: '', writes: 0 };
window.__syncPermission = 'granted';
window.__syncOpenPerm = 'prompt';   // 「打开」拿到的句柄初始只有读权限，写权限要当场申请
window.__syncPickerCalls = 0;
window.__syncOpenPickerCalls = 0;
window.__syncSavePickerCalls = 0;
window.__syncLastPicker = '';
window.__makeSyncHandle = function (initialPerm) {
  window.__syncPermission = initialPerm;
  return {
    kind: 'file',
    name: window.__syncFile.name,
    getFile: async () => new File([window.__syncFile.text], window.__syncFile.name, { type: 'application/json' }),
    queryPermission: async () => window.__syncPermission,
    requestPermission: async () => { window.__syncPermission = 'granted'; return 'granted'; },
    createWritable: async () => {
      let chunks = [];
      return {
        write: async (data) => { chunks.push(typeof data === 'string' ? data : await data.text()); },
        close: async () => { window.__syncFile.text = chunks.join(''); window.__syncFile.writes++; },
        abort: async () => { chunks = []; }
      };
    }
  };
};
window.showSaveFilePicker = async function () {
  window.__syncPickerCalls++;
  window.__syncSavePickerCalls++;
  window.__syncLastPicker = 'save';
  return window.__makeSyncHandle('granted');
};
window.showOpenFilePicker = async function () {
  window.__syncPickerCalls++;
  window.__syncOpenPickerCalls++;
  window.__syncLastPicker = 'open';
  return [window.__makeSyncHandle(window.__syncOpenPerm)];
};

try { window.chrome = Object.assign(window.chrome || {}, chromeStub); }
  catch (e) { Object.assign(window.chrome, chromeStub); }
})();
`;
fs.writeFileSync(path.join(tmp, 'stub.js'), STUB, 'utf8');

// harness 页面：先执行经典桩脚本，再加载页面模块
for (const [src, dst] of [['newtab.html', 'harness.html'], ['options.html', 'options-harness.html']]) {
  let page = fs.readFileSync(path.join(tmp, src), 'utf8');
  page = page.replace(/<script([^>]*)><\/script>/, '<script src="stub.js"></script>\n  <script$1></script>');
  // 两页的 options 链接等保持不变；e2e 只通过本地 http 服务访问
  fs.writeFileSync(path.join(tmp, dst), page, 'utf8');
}

/* ---------- 2. 本地静态服务 ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.woff2': 'font/woff2',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon'
};
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (urlPath.startsWith('/_favicon/')) { res.writeHead(404); res.end('no favicon'); return; }
  const file = path.join(tmp, urlPath === '/' ? 'harness.html' : urlPath);
  if (!file.startsWith(tmp) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); res.end('not found'); return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

/* ---------- 3. 启动真实浏览器 ---------- */
function findBrowser() {
  const candidates = [
    process.env.BROWSER_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
  ];
  return candidates.find(p => p && fs.existsSync(p));
}
const browserPath = findBrowser();
if (!browserPath) { console.error('找不到 Edge/Chrome，可设置 BROWSER_PATH 后重试'); process.exit(2); }

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const port = await freePort();
const profileDir = path.join(tmp, 'profile');
const proc = spawn(browserPath, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', `--remote-debugging-port=${port}`, `--user-data-dir=${profileDir}`,
  '--window-size=1200,800', 'about:blank'
], { stdio: 'ignore' });

const results = [];
const pageErrors = [];
const requests = [];
let activeSession = -1;
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++send.seq;
  send.pending.set(id, { resolve, reject });
  const payload = { id, method, params };
  if (method.startsWith('Target.')) send.browserWs.send(JSON.stringify(payload));
  else send.ws.send(JSON.stringify(payload));
});
send.seq = 0; send.pending = new Map();

async function connect() {
  let target = null;
  for (let i = 0; i < 80 && !target; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = list.find(t => t.type === 'page');
    } catch (e) { /* 浏览器还没起来 */ }
    if (!target) await sleep(250);
  }
  if (!target) throw new Error('无法连接浏览器 CDP');
  send.ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { send.ws.onopen = res; send.ws.onerror = rej; });
  send.ws.onmessage = evt => {
    const m = JSON.parse(evt.data);
    if (m.id && send.pending.has(m.id)) {
      const { resolve, reject } = send.pending.get(m.id);
      send.pending.delete(m.id);
      m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
    } else if (m.method === 'Runtime.exceptionThrown') {
      pageErrors.push(String(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    } else if (m.method === 'Network.requestWillBeSent') {
      requests.push(m.params.request.url);
    }
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
}

const ev = async expr => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 600));
  return r.result.value;
};
const check = (name, ok, extra = '') => {
  results.push(!!ok);
  console.log((ok ? 'OK   ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
};
const waitFor = async (expr, timeout = 4000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { if (await ev(expr)) return true; } catch (e) { /* 页面切换中 */ }
    await sleep(100);
  }
  return false;
};
const KEYCODES = {
  Tab: [9, 'Tab'], Enter: [13, 'Enter'], Escape: [27, 'Escape'], ArrowDown: [40, 'ArrowDown'],
  ArrowUp: [38, 'ArrowUp'], ArrowLeft: [37, 'ArrowLeft'], ArrowRight: [39, 'ArrowRight'],
  F2: [113, 'F2'], F10: [121, 'F10'], PageDown: [34, 'PageDown']
};
async function key(k, modifiers = 0) {
  const [vk, code] = KEYCODES[k];
  const extra = k === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {};
  await send('Input.dispatchKeyEvent', Object.assign({ type: k === 'Enter' ? 'keyDown' : 'keyDown', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers }, extra));
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
  await sleep(110);
}
async function clickNoteCenter(id, selector = '.note-body') {
  const p = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note[data-id="${id}"] ${selector}'); const r = el.getBoundingClientRect(); return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); })()`));
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(450);
}

try {
  await connect();
  await send('Page.navigate', { url: `${base}/harness.html` });
  await sleep(900);   // 等模块脚本加载完成再开始轮询（导航中发 evaluate 在 Edge 上可能不返回）
  await waitFor(`!!document.querySelector('#bookmarkList .bm-row')`, 6000);
  await sleep(400);

  /* ---- 启动 / 渲染 / 字体/构建标记 ---- */
  const boot = JSON.parse(await ev(`JSON.stringify({
    build: document.querySelector('.foot-build') && document.querySelector('.foot-build').textContent,
    rows: document.querySelectorAll('#bookmarkList .bm-row').length,
    sections: document.querySelectorAll('#bookmarkList .bm-section').length,
    focused: document.activeElement && (document.activeElement.id || document.activeElement.tagName),
    activeStop: [...document.querySelectorAll('#bookmarkList .bm-section-head, #bookmarkList .bm-row, #bookmarkList .bm-folder-row')].filter(r => r.tabIndex === 0).length,
    rowTitles: [...document.querySelectorAll('#bookmarkList .bm-row .bm-title')].map(n => n.textContent)
    ,pages: [...document.querySelectorAll('section.page')].map(s => s.id)
    ,nav: [...document.querySelectorAll('#pageNav button')].map(b => b.getAttribute('aria-label'))
    ,activeDot: [...document.querySelectorAll('#pageNav button')].filter(b => b.classList.contains('active')).map(b => b.getAttribute('aria-label'))[0]
    ,scrollY: window.scrollY
  })`));
  check('页面模块正常启动且构建标记正确', /OMOnewtab \d{8}-\d+/.test(boot.build || ''), boot.build);
  check('收藏夹按分组渲染，移动设备书签被排除', boot.rows >= 3 && boot.sections >= 2 && !boot.rowTitles.includes('M'), JSON.stringify({ rows: boot.rows, sections: boot.sections }));
  check('四页结构：首页 → 工作页 → 收藏页 → 私人页，底部圆点同名并默认高亮首页', boot.pages.join(',') === 'pageHome,pageWork,pageFavs,pagePrivate' && boot.nav.join(',') === '首页,工作页,收藏页,私人页' && boot.activeDot === '首页', JSON.stringify({ pages: boot.pages, nav: boot.nav, activeDot: boot.activeDot }));
  check('启动停留在首页且自动聚焦搜索框', boot.scrollY === 0 && boot.focused === 'search', JSON.stringify({ scrollY: boot.scrollY, focused: boot.focused }));
  check('roving tabindex：整张收藏列表只有一个 Tab 停靠点', boot.activeStop === 1, String(boot.activeStop));

  /* ---- 字体分工：固定 UI 用内置 Sarasa UI SC，读取的数据用系统字体 ---- */
  await ev(`Promise.all([document.fonts.load('400 14px "Sarasa UI SC"'), document.fonts.load('600 76px "Sarasa UI SC"')]).then(() => document.fonts.ready).then(() => true)`);
  const fontBoot = JSON.parse(await ev(`JSON.stringify((() => {
    const ff = s => { const e = document.querySelector(s); return e ? getComputedStyle(e).fontFamily : ''; };
    const cs = getComputedStyle(document.getElementById('clock'));
    const span = document.createElement('span');
    span.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;';
    span.style.fontFamily = cs.fontFamily; span.style.fontSize = '76px'; span.style.fontWeight = cs.fontWeight; span.style.fontVariantNumeric = cs.fontVariantNumeric; span.style.letterSpacing = '0px';
    document.body.appendChild(span);
    const w = d => { span.textContent = d.repeat(10); return span.getBoundingClientRect().width; };
    const widths = '0123456789'.split('').map(w);
    span.remove();
    return {
      status: document.fonts.status,
      loaded400: document.fonts.check('400 14px "Sarasa UI SC"'),
      loaded600: document.fonts.check('600 76px "Sarasa UI SC"'),
      clock: cs.fontFamily, clockWeight: cs.fontWeight, clockVariant: cs.fontVariantNumeric,
      date: ff('.date'), body: ff('body'),
      btnNew: ff('#btnNew'), listTitle: ff('.list-head .list-title'),
      sectionName: ff('#bookmarkList .bm-section-head .name'),
      bmTitle: ff('#bookmarkList .bm-title'),
      toolName: ff('.page-home #workTools .tool-name'),
      privateTitle: ff('#privateToolsTitle'),
      searchInput: ff('#search'), placeholderFont: getComputedStyle(document.getElementById('search'), '::placeholder').fontFamily,
      digitsEqual: Math.max(...widths) - Math.min(...widths) <= 0.5,
      widths: widths.map(x => Math.round(x * 100) / 100)
    };
  })())`));
  check('固定 UI 使用内置 Sarasa UI SC 且字体已加载（400 / 600）', fontBoot.loaded400 && fontBoot.loaded600 && fontBoot.status === 'loaded' && /Sarasa UI SC/.test(fontBoot.clock) && /Sarasa UI SC/.test(fontBoot.date) && /Sarasa UI SC/.test(fontBoot.btnNew) && /Sarasa UI SC/.test(fontBoot.listTitle) && /Sarasa UI SC/.test(fontBoot.placeholderFont), JSON.stringify({ status: fontBoot.status, loaded400: fontBoot.loaded400, loaded600: fontBoot.loaded600, clock: fontBoot.clock.slice(0, 60), placeholder: fontBoot.placeholderFont.slice(0, 60) }));
  check('读取数据保持系统字体：body / 书签分组名 / 书签标题 / 工具名 / 工具文件夹名', !/Sarasa UI SC/.test(fontBoot.body) && !/Sarasa UI SC/.test(fontBoot.sectionName) && !/Sarasa UI SC/.test(fontBoot.bmTitle) && !/Sarasa UI SC/.test(fontBoot.toolName) && !/Sarasa UI SC/.test(fontBoot.privateTitle) && !/Sarasa UI SC/.test(fontBoot.searchInput), JSON.stringify({ body: fontBoot.body.slice(0, 60), bmTitle: fontBoot.bmTitle.slice(0, 60), toolName: fontBoot.toolName.slice(0, 60) }));
  check('大时钟使用 Sarasa UI SC 600 且 0–9 等宽不抖动', fontBoot.clockWeight === '600' && fontBoot.digitsEqual && /tabular-nums/.test(fontBoot.clockVariant), JSON.stringify({ weight: fontBoot.clockWeight, variant: fontBoot.clockVariant, widths: fontBoot.widths }));

  /* ---- 首页：工具保持单列并居中（标题 / 列表 / 搜索框中轴对齐），无引擎标签 ---- */
  const homeLayout = JSON.parse(await ev(`(() => {
    const q = s => document.querySelector(s);
    const rect = e => { const r = e.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height), cx: Math.round((r.left + r.right) / 2) }; };
    const wrap = q('#searchWrap'), list = q('#workTools');
    const items = [...document.querySelectorAll('#workTools .tool-item')];
    const cs = getComputedStyle(list);
    const irs = items.map(rect);
    return JSON.stringify({
      wrap: rect(wrap), list: rect(list), display: cs.display, dir: cs.flexDirection, overflowY: cs.overflowY,
      count: items.length,
      singleColumn: irs.every((r, i) => Math.abs(r.left - irs[0].left) <= 1 && (i === 0 || r.top > irs[i - 1].top)),
      viewportCenter: Math.round(window.innerWidth / 2),
      hasWorkHeader: !!q('#pageHome .tool-head'),
      hasWorkHeaderText: [...document.querySelectorAll('#pageHome .list-title')].some(e => e.textContent.trim() === '工作工具'),
      searchFocusShadow: getComputedStyle(q('#search')).boxShadow,
      bodyBg: getComputedStyle(document.body).backgroundImage,
      hasBadge: !!q('#searchEngineBadge'), hasIsEmpty: wrap.classList.contains('is-empty'),
      clearHidden: q('#searchClear').classList.contains('hidden')
    });
  })()`));
  check('首页工具区保持单列：flex column、所有工具项左对齐且逐行向下', homeLayout.display === 'flex' && homeLayout.dir === 'column' && homeLayout.count >= 1 && homeLayout.singleColumn && homeLayout.overflowY === 'auto', JSON.stringify({ display: homeLayout.display, dir: homeLayout.dir, count: homeLayout.count, singleColumn: homeLayout.singleColumn, overflowY: homeLayout.overflowY }));
  check('首页已去掉「工作工具」表头', !homeLayout.hasWorkHeader && !homeLayout.hasWorkHeaderText, JSON.stringify({ hasWorkHeader: homeLayout.hasWorkHeader, hasWorkHeaderText: homeLayout.hasWorkHeaderText }));
  check('首页工具保持单列并居中：列表与搜索框中轴对齐（列表 ≤420px，不再左对齐 600px）', homeLayout.wrap.width === 600 && homeLayout.list.width > 0 && homeLayout.list.width <= 421 && Math.abs(homeLayout.list.cx - homeLayout.viewportCenter) <= 1 && Math.abs(homeLayout.wrap.cx - homeLayout.viewportCenter) <= 1 && homeLayout.list.left > homeLayout.wrap.left + 80, JSON.stringify({ wrap: homeLayout.wrap, list: homeLayout.list, viewportCenter: homeLayout.viewportCenter }));
  check('首页轻质感生效：背景含径向高光、搜索框有静态微阴影', /radial-gradient/.test(homeLayout.bodyBg) && /0px 4px 16px/.test(homeLayout.searchFocusShadow), JSON.stringify({ bodyBg: homeLayout.bodyBg.slice(0, 90), shadow: homeLayout.searchFocusShadow }));
  check('搜索不再有多引擎标签 / 空态标记，初始清空按钮隐藏', !homeLayout.hasBadge && !homeLayout.hasIsEmpty && homeLayout.clearHidden, JSON.stringify({ hasBadge: homeLayout.hasBadge, hasIsEmpty: homeLayout.hasIsEmpty, clearHidden: homeLayout.clearHidden }));
  const homeRhythm = JSON.parse(await ev(`JSON.stringify((() => {
    const cs = s => getComputedStyle(document.querySelector(s));
    const r = s => document.querySelector(s).getBoundingClientRect();
    const item = r('#workTools .tool-item');
    const itemCss = cs('#workTools .tool-item');
    return {
      topPad: Math.round(r('#pageHome .page-inner').top + parseFloat(cs('#pageHome .page-inner').paddingTop)),
      dateMargin: parseFloat(cs('.date').marginTop),
      searchMarginTop: parseFloat(cs('.search-anchor').marginTop),
      searchMarginBottom: parseFloat(cs('.search-anchor').marginBottom),
      searchToList: Math.round(r('#workTools').top - r('#searchWrap').bottom),
      itemPadding: parseFloat(itemCss.paddingTop),
      itemHeight: Math.round(item.height),
      vh: window.innerHeight
    };
  })())`));
  check('首页纵向节奏：时间组最紧凑、搜索与工具区间距更大、工具行高 52px / 矮屏 44px', homeRhythm.topPad >= 60 && homeRhythm.topPad <= 68 && homeRhythm.dateMargin >= 4 && homeRhythm.dateMargin <= 6 && homeRhythm.searchMarginTop >= 22 && homeRhythm.searchMarginTop <= 26 && homeRhythm.searchMarginBottom >= 26 && homeRhythm.searchMarginBottom <= 30 && homeRhythm.dateMargin < homeRhythm.searchMarginTop && homeRhythm.searchMarginTop < homeRhythm.searchMarginBottom && homeRhythm.searchToList >= 26 && homeRhythm.searchToList <= 30 && (homeRhythm.vh <= 820 ? homeRhythm.itemPadding === 5 && homeRhythm.itemHeight === 44 : homeRhythm.itemPadding === 6 && homeRhythm.itemHeight === 52), JSON.stringify(homeRhythm));
  await ev(`(() => { const i = document.getElementById('search'); i.value = 'react'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(200);
  const clearTyping = JSON.parse(await ev(`JSON.stringify({ clearHidden: document.getElementById('searchClear').classList.contains('hidden'), panelOpen: !document.getElementById('searchPanel').classList.contains('hidden') })`));
  check('输入后显示清空按钮并打开面板', !clearTyping.clearHidden && clearTyping.panelOpen, JSON.stringify(clearTyping));
  await ev(`document.getElementById('searchClear').click()`);
  await sleep(200);
  const cleared = JSON.parse(await ev(`JSON.stringify({ value: document.getElementById('search').value, clearHidden: document.getElementById('searchClear').classList.contains('hidden'), panelHidden: document.getElementById('searchPanel').classList.contains('hidden'), focused: document.activeElement && document.activeElement.id })`));
  check('点清空后清空输入、关闭面板且焦点回到搜索框', cleared.value === '' && cleared.clearHidden && cleared.panelHidden && cleared.focused === 'search', JSON.stringify(cleared));

  /* ---- 全局右上角设置入口 + 页内设置弹窗 ---- */
  const settingsBtn = JSON.parse(await ev(`(() => { const b = document.getElementById('workSettings'); const r = b.getBoundingClientRect(); const cs = getComputedStyle(b); return JSON.stringify({ exists: !!b, visible: cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0, title: b.getAttribute('title'), aria: b.getAttribute('aria-label'), global: b.parentElement === document.body, position: cs.position, rightGap: Math.round(window.innerWidth - r.right), top: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }); })()`));
  check('设置按钮全局固定右上角（36px 热区、挂在 body 上、position: fixed）', settingsBtn.exists && settingsBtn.visible && settingsBtn.title === '设置' && settingsBtn.aria === '打开设置' && settingsBtn.global && settingsBtn.position === 'fixed' && settingsBtn.rightGap >= 0 && settingsBtn.rightGap <= 40 && settingsBtn.top <= 40 && settingsBtn.w === 36 && settingsBtn.h === 36, JSON.stringify(settingsBtn));
  await ev(`document.getElementById('workSettings').focus(); document.getElementById('workSettings').click()`);
  await sleep(200);
  const modalOpen = JSON.parse(await ev(`JSON.stringify({ hidden: document.getElementById('settingsMask').classList.contains('hidden'), role: document.querySelector('#settingsMask .modal').getAttribute('role'), ariaModal: document.querySelector('#settingsMask .modal').getAttribute('aria-modal'), labeled: document.querySelector('#settingsMask .modal').getAttribute('aria-labelledby'), active: document.activeElement && document.activeElement.id, optionsOpened: window.__optionsOpened, hasEngine: !!document.getElementById('setSearchEngine'), hasRecent: !!document.getElementById('setRecentDays'), searchBookmarks: document.getElementById('setSearchBookmarks').checked, cdn: document.getElementById('setFaviconCdn').checked, workFolder: document.getElementById('setWorkFolder').value, rect: (() => { const r = document.querySelector('#settingsMask .modal').getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), visible: r.height > 0 && r.width > 0 }; })() })`));
  check('点齿轮打开页内设置弹窗（不跳选项页、不打开新标签）', !modalOpen.hidden && modalOpen.role === 'dialog' && modalOpen.ariaModal === 'true' && modalOpen.labeled === 'settingsTitle' && modalOpen.optionsOpened === 0 && modalOpen.rect.visible, JSON.stringify(modalOpen));
  check('设置弹窗自动聚焦首项且按当前设置回填（默认搜索引擎与最近添加天数设置已移除）', modalOpen.active === 'setSearchBookmarks' && modalOpen.hasEngine === false && modalOpen.hasRecent === false && modalOpen.searchBookmarks === true && modalOpen.cdn === false && modalOpen.workFolder === '工具A', JSON.stringify(modalOpen));
  const settingsFonts = JSON.parse(await ev(`JSON.stringify({ title: getComputedStyle(document.querySelector('#settingsTitle')).fontFamily, label: getComputedStyle(document.querySelector('.settings-row label')).fontFamily, check: getComputedStyle(document.querySelector('.settings-check span')).fontFamily, source: getComputedStyle(document.getElementById('setToolSource')).fontFamily, folder: getComputedStyle(document.getElementById('setWorkFolder')).fontFamily })`));
  check('设置弹窗：标题 / 标签 / 复选框 / 来源策略用 Sarasa UI SC，文件夹下拉数据用系统字体', /Sarasa UI SC/.test(settingsFonts.title) && /Sarasa UI SC/.test(settingsFonts.label) && /Sarasa UI SC/.test(settingsFonts.check) && /Sarasa UI SC/.test(settingsFonts.source) && !/Sarasa UI SC/.test(settingsFonts.folder), JSON.stringify(settingsFonts));
  const folderSelects = JSON.parse(await ev(`JSON.stringify(['setWorkFolder', 'setSurfaceFolder', 'setInnerFolder'].map(id => { const s = document.getElementById(id); return { id, tag: s.tagName, value: s.value, options: [...s.options].map(o => ({ v: o.value, t: o.textContent })) }; }))`));
  check('工具文件夹是下拉选择：列出书签文件夹（带路径、剔除移动设备、保留当前值）',
    folderSelects.every(s => s.tag === 'SELECT')
    && folderSelects[0].options.some(o => o.v === '资料夹' && o.t === '书签栏 / 资料夹')
    && folderSelects[0].options.some(o => o.v === '书签栏')
    && folderSelects[0].options.some(o => o.v === '其他书签')
    && !folderSelects[0].options.some(o => o.v === '移动设备书签')
    && folderSelects[0].value === '工具A'
    && folderSelects[0].options.some(o => o.v === '工具A' && o.t.includes('未在书签中')),
    JSON.stringify(folderSelects[0]));

  // 校验：空文件夹名不写存储、不关弹窗
  await ev(`document.getElementById('setWorkFolder').value = '  '; document.getElementById('setSave').click()`);
  await sleep(250);
  const modalEmpty = JSON.parse(await ev(`JSON.stringify({ hidden: document.getElementById('settingsMask').classList.contains('hidden'), status: document.getElementById('setStatus').textContent, sets: window.__storageSets, active: document.activeElement && document.activeElement.id })`));
  check('设置弹窗校验空文件夹名：留在弹窗、聚焦对应输入框、不写存储', !modalEmpty.hidden && modalEmpty.status.includes('工具文件夹名不能为空') && modalEmpty.sets === 0 && modalEmpty.active === 'setWorkFolder', JSON.stringify(modalEmpty));

  // 合法保存：页内即时应用（不刷新）、关闭弹窗、焦点归还齿轮、Toast 提示
  await ev(`window.__modalMarker = 'kept'; document.getElementById('setSearchBookmarks').checked = false; document.getElementById('setFaviconCdn').checked = true; document.getElementById('setToolSource').value = 'auto'; document.getElementById('setWorkFolder').value = '资料夹'; document.getElementById('setSurfaceFolder').value = '其他书签'; document.getElementById('setInnerFolder').value = '书签栏'; document.getElementById('setSave').click()`);
  await sleep(700);
  const modalSaved = JSON.parse(await ev(`JSON.stringify({ hidden: document.getElementById('settingsMask').classList.contains('hidden'), marker: window.__modalMarker, sets: window.__storageSets, raw: JSON.parse(localStorage.getItem('omo_stub_sync')), active: document.activeElement && document.activeElement.id, toast: [...document.querySelectorAll('#toastStack .toast-text')].map(n => n.textContent).join('|') })`));
  check('设置弹窗保存：下拉选择的文件夹（表/里模式独立设置）、搜索开关生效、页内不刷新、关闭弹窗并归还焦点到齿轮', modalSaved.hidden && modalSaved.marker === 'kept' && modalSaved.sets === 1 && modalSaved.raw.searchBookmarks === false && modalSaved.raw.faviconCdn === true && modalSaved.raw.workFolder === '资料夹' && modalSaved.raw.surfaceFolder === '其他书签' && modalSaved.raw.innerFolder === '书签栏' && !('privateFolder' in modalSaved.raw) && !('toolcFolder' in modalSaved.raw) && !('recentDays' in modalSaved.raw) && !('searchEngine' in modalSaved.raw) && modalSaved.active === 'workSettings', JSON.stringify(modalSaved));
  check('设置保存后弹出 Toast 提示', modalSaved.toast.includes('设置已保存'), modalSaved.toast);

  // 再次打开回填已保存值；恢复默认仅回填表单，不立即写存储
  await ev(`document.getElementById('workSettings').click()`);
  await sleep(200);
  const modalReopen = JSON.parse(await ev(`JSON.stringify({ bookmarks: document.getElementById('setSearchBookmarks').checked, cdn: document.getElementById('setFaviconCdn').checked, source: document.getElementById('setToolSource').value, work: document.getElementById('setWorkFolder').value })`));
  check('设置弹窗再次打开回填已保存值（含搜索开关与所选文件夹）', modalReopen.bookmarks === false && modalReopen.cdn === true && modalReopen.source === 'auto' && modalReopen.work === '资料夹', JSON.stringify(modalReopen));
  await ev(`document.getElementById('setReset').click()`);
  await sleep(150);
  const afterReset = JSON.parse(await ev(`JSON.stringify({ bookmarks: document.getElementById('setSearchBookmarks').checked, cdn: document.getElementById('setFaviconCdn').checked, sets: window.__storageSets, raw: JSON.parse(localStorage.getItem('omo_stub_sync')) })`));
  check('设置弹窗「恢复默认」只回填表单、不立即写存储', afterReset.bookmarks === true && afterReset.cdn === false && afterReset.sets === 1 && afterReset.raw.searchBookmarks === false && afterReset.raw.faviconCdn === true, JSON.stringify(afterReset));
  // 保存默认值，恢复后续测试（选项页默认值）的前置条件
  await ev(`document.getElementById('setSave').click()`);
  await sleep(700);
  const modalDefaultsSaved = JSON.parse(await ev(`JSON.stringify({ hidden: document.getElementById('settingsMask').classList.contains('hidden'), sets: window.__storageSets, raw: JSON.parse(localStorage.getItem('omo_stub_sync')), active: document.activeElement && document.activeElement.id })`));
  check('设置弹窗保存默认值：写回默认并关闭、恢复测试前置状态（含表/里模式默认文件夹，无旧私人页字段）', modalDefaultsSaved.hidden && modalDefaultsSaved.sets === 2 && !('recentDays' in modalDefaultsSaved.raw) && !('searchEngine' in modalDefaultsSaved.raw) && !('privateFolder' in modalDefaultsSaved.raw) && !('toolcFolder' in modalDefaultsSaved.raw) && modalDefaultsSaved.raw.searchBookmarks === true && modalDefaultsSaved.raw.faviconCdn === false && modalDefaultsSaved.raw.toolSource === 'auto' && modalDefaultsSaved.raw.surfaceFolder === '工具B' && modalDefaultsSaved.raw.innerFolder === '工具C' && modalDefaultsSaved.active === 'workSettings', JSON.stringify(modalDefaultsSaved));

  // 取消不保存 / Esc 关闭 / 点遮罩关闭 / Tab 焦点陷阱
  await ev(`document.getElementById('workSettings').click()`);
  await sleep(150);
  await ev(`document.getElementById('setSearchBookmarks').checked = false; document.getElementById('setFaviconCdn').checked = true; document.getElementById('setCancel').click()`);
  await sleep(150);
  const afterCancel = JSON.parse(await ev(`JSON.stringify({ hidden: document.getElementById('settingsMask').classList.contains('hidden'), active: document.activeElement && document.activeElement.id, raw: JSON.parse(localStorage.getItem('omo_stub_sync')) })`));
  check('设置弹窗「取消」不保存并归还焦点到齿轮', afterCancel.hidden && afterCancel.active === 'workSettings' && afterCancel.raw.searchBookmarks === true && afterCancel.raw.faviconCdn === false && !('searchEngine' in afterCancel.raw), JSON.stringify(afterCancel));
  await ev(`document.getElementById('workSettings').click()`);
  await sleep(150);
  await key('Escape');
  await sleep(150);
  const afterEsc = JSON.parse(await ev(`JSON.stringify({ hidden: document.getElementById('settingsMask').classList.contains('hidden'), active: document.activeElement && document.activeElement.id })`));
  check('Esc 关闭设置弹窗并归还焦点到齿轮', afterEsc.hidden && afterEsc.active === 'workSettings', JSON.stringify(afterEsc));
  await ev(`document.getElementById('workSettings').click()`);
  await sleep(150);
  await ev(`document.getElementById('settingsMask').click()`);
  await sleep(150);
  const afterMask = JSON.parse(await ev(`JSON.stringify({ hidden: document.getElementById('settingsMask').classList.contains('hidden'), active: document.activeElement && document.activeElement.id })`));
  check('点击遮罩关闭设置弹窗', afterMask.hidden && afterMask.active === 'workSettings', JSON.stringify(afterMask));
  await ev(`document.getElementById('workSettings').click()`);
  await sleep(150);
  let insideAll = true;
  for (let i = 0; i < 16; i++) { await key('Tab'); insideAll = insideAll && await ev(`!!document.activeElement && document.getElementById('settingsMask').contains(document.activeElement)`); }
  check('设置弹窗 Tab 焦点陷阱：16 次 Tab 不逃出弹窗', insideAll);
  await key('Escape');
  await sleep(150);
  check('焦点陷阱测试后 Esc 正常关闭弹窗', await ev(`document.getElementById('settingsMask').classList.contains('hidden')`) === true);

  // 滚轮在设置弹窗内：只滚弹窗自身，绝不翻页、不滚动背后页面
  await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 460, deviceScaleFactor: 1, mobile: false });
  await sleep(200);
  await ev(`document.getElementById('workSettings').click()`);
  await sleep(250);
  const modalWheelInfo = JSON.parse(await ev(`JSON.stringify((() => { const m = document.querySelector('#settingsMask .modal'); const r = m.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), scrollable: m.scrollHeight > m.clientHeight + 4, scrollTop: m.scrollTop, pageY: window.scrollY }; })())`));
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: modalWheelInfo.x, y: modalWheelInfo.y, deltaX: 0, deltaY: 200, modifiers: 0 });
  await sleep(450);
  const afterModalWheel = JSON.parse(await ev(`JSON.stringify((() => { const m = document.querySelector('#settingsMask .modal'); return { scrollTop: m.scrollTop, pageY: window.scrollY, modalHidden: document.getElementById('settingsMask').classList.contains('hidden'), jumping: document.documentElement.classList.contains('js-jump') }; })())`));
  check('设置弹窗内滚轮只滚动弹窗自身，不翻页', modalWheelInfo.scrollable && afterModalWheel.scrollTop > 0 && afterModalWheel.pageY === modalWheelInfo.pageY && !afterModalWheel.modalHidden && !afterModalWheel.jumping, JSON.stringify({ before: modalWheelInfo, after: afterModalWheel }));
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: modalWheelInfo.x, y: modalWheelInfo.y, deltaX: 0, deltaY: 3000, modifiers: 0 });
  await sleep(250);
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: modalWheelInfo.x, y: modalWheelInfo.y, deltaX: 0, deltaY: 3000, modifiers: 0 });
  await sleep(450);
  const afterBottom = JSON.parse(await ev(`JSON.stringify({ pageY: window.scrollY, jumping: document.documentElement.classList.contains('js-jump'), modalHidden: document.getElementById('settingsMask').classList.contains('hidden') })`));
  check('设置弹窗内滚到底后继续滚：不翻页、不滚动背后页面', afterBottom.pageY === modalWheelInfo.pageY && !afterBottom.jumping && !afterBottom.modalHidden, JSON.stringify({ beforeY: modalWheelInfo.pageY, after: afterBottom }));
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 40, y: 300, deltaX: 0, deltaY: 600, modifiers: 0 });
  await sleep(450);
  const afterMaskWheel = JSON.parse(await ev(`JSON.stringify({ pageY: window.scrollY, jumping: document.documentElement.classList.contains('js-jump'), modalHidden: document.getElementById('settingsMask').classList.contains('hidden') })`));
  check('设置弹窗遮罩空白处滚轮同样不翻页', afterMaskWheel.pageY === modalWheelInfo.pageY && !afterMaskWheel.jumping && !afterMaskWheel.modalHidden, JSON.stringify({ beforeY: modalWheelInfo.pageY, after: afterMaskWheel }));
  await key('Escape');
  await sleep(200);
  await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(250);

  /* ---- 第二页「工作页」：便签洞洞板（空态 → 新建 → 拖动 → 编辑 → 键盘 → 删除撤销 → 同步/失败） ---- */
  await ev(`document.querySelector('#pageNav button[data-target="pageWork"]').click()`);
  await sleep(900);
  const onWork = JSON.parse(await ev(`JSON.stringify((() => {
    const p = document.getElementById('pageWork'), board = document.getElementById('workBoard'), canvas = document.getElementById('workBoardCanvas'), add = document.getElementById('btnAddWorkNote'), empty = document.getElementById('workBoardEmpty');
    const br = board.getBoundingClientRect(), cr = canvas.getBoundingClientRect(), ar = add.getBoundingClientRect();
    return {
      y: window.scrollY, workTop: p.offsetTop,
      activeDot: [...document.querySelectorAll('#pageNav button')].filter(b => b.classList.contains('active')).map(b => b.getAttribute('aria-label'))[0],
      boardVisible: br.width > 100 && br.height > 200, canvasW: Math.round(cr.width), canvasH: Math.round(cr.height),
      addVisible: ar.width > 0 && ar.height > 0 && getComputedStyle(add).display !== 'none',
      addInside: ar.left >= br.left && ar.right <= br.right && ar.top >= br.top && ar.bottom <= br.bottom,
      emptyVisible: !empty.classList.contains('hidden'), emptyTitle: document.getElementById('workBoardEmptyTitle').textContent,
      noPlaceholder: !document.querySelector('.page-placeholder-title, .page-placeholder-hint') && !p.textContent.includes('内容待添加'),
      modalHidden: document.getElementById('workNoteMask').classList.contains('hidden'),
      boardBg: getComputedStyle(board).backgroundImage
    };
  })())`));
  check('第二页工作页是便签洞洞板：翻页高亮、板面网格、空态与右下角入口', Math.abs(onWork.y - onWork.workTop) <= 2 && onWork.activeDot === '工作页' && onWork.boardVisible && onWork.canvasW > 400 && onWork.canvasH > 300 && onWork.addVisible && onWork.addInside && onWork.emptyVisible && onWork.emptyTitle === '这块板还空着' && onWork.noPlaceholder && onWork.modalHidden && /radial-gradient/.test(onWork.boardBg), JSON.stringify({ ...onWork, boardBg: onWork.boardBg.slice(0, 80) }));
  const stubLook = JSON.parse(await ev(`(() => { const b = document.getElementById('btnAddWorkNote'); const cs = getComputedStyle(b); const r = b.getBoundingClientRect(); return JSON.stringify({ cls: b.className, tag: b.tagName, tape: !!b.querySelector('.add-stub-tape'), plus: !!b.querySelector('.add-stub-plus'), label: (b.querySelector('.add-stub-label') || {}).textContent, bgImg: cs.backgroundImage, bgColor: cs.backgroundColor, radius: cs.borderTopLeftRadius, transform: cs.transform, w: Math.round(r.width), h: Math.round(r.height), color: cs.color }); })()`));
  check('右下角新增入口是一张带胶带、轻微歪斜的便签纸（不是蓝色胶囊按钮）', stubLook.cls === 'add-note-stub' && stubLook.tag === 'BUTTON' && stubLook.tape && stubLook.plus && stubLook.label === '写一张便签' && /linear-gradient/.test(stubLook.bgImg) && /rgba\(0, 0, 0, 0\)/.test(stubLook.bgColor) && stubLook.radius === '4px' && stubLook.transform !== 'none' && stubLook.w >= 130 && stubLook.h >= 90, JSON.stringify({ ...stubLook, bgImg: stubLook.bgImg.slice(0, 80) }));
  await ev(`document.getElementById('btnAddWorkNote').click()`);
  await sleep(200);
  const noteModal = JSON.parse(await ev(`JSON.stringify({ open: !document.getElementById('workNoteMask').classList.contains('hidden'), role: document.querySelector('#workNoteMask .note-modal').getAttribute('role'), ariaModal: document.querySelector('#workNoteMask .note-modal').getAttribute('aria-modal'), focus: document.activeElement && document.activeElement.id, colors: document.querySelectorAll('#workNoteMask input[name="noteColor"]').length, saveText: document.getElementById('btnWorkNoteSave').textContent, title: document.getElementById('workNoteModalTitle').textContent })`));
  check('点击便签入口打开 dialog 编辑弹窗并聚焦多行输入框（四色可选）', noteModal.open && noteModal.role === 'dialog' && noteModal.ariaModal === 'true' && noteModal.focus === 'workNoteText' && noteModal.colors === 4 && noteModal.saveText === '贴上去' && noteModal.title === '新建便签', JSON.stringify(noteModal));
  await ev(`document.getElementById('btnWorkNoteSave').click()`);
  await sleep(150);
  const emptyErr = JSON.parse(await ev(`JSON.stringify({ error: document.getElementById('workNoteError').textContent, shown: !document.getElementById('workNoteError').classList.contains('hidden'), open: !document.getElementById('workNoteMask').classList.contains('hidden'), sets: window.__localSets })`));
  check('空便签不写入存储且弹窗保留', emptyErr.error.includes('不能为空') && emptyErr.shown && emptyErr.open && emptyErr.sets === 0, JSON.stringify(emptyErr));
  const noteText = 'CAD 快捷键\nL 直线 · C 圆 · TR 修剪\nESC 取消 · 空格 重复上一命令\nM 移动 · CO 复制 · RO 旋转\nTR 修剪 · EX 延伸 · O 偏移\n<img src=x onerror="window.__xss=1">';
  await ev(`(() => { const t = document.getElementById('workNoteText'); t.value = ${JSON.stringify(noteText)}; t.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#workNoteMask input[name="noteColor"][value="lilac"]').checked = true; })()`);
  const setsBeforeSave = await ev(`window.__localSets`);
  await ev(`document.getElementById('btnWorkNoteSave').click()`);
  await sleep(500);
  const created = JSON.parse(await ev(`(() => {
    const el = document.querySelector('#workNoteLayer .note');
    const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board;
    const n = raw && raw.notes && raw.notes[0];
    const br = document.getElementById('workBoardCanvas').getBoundingClientRect();
    const r = el ? el.getBoundingClientRect() : null;
    return JSON.stringify({
      notes: document.querySelectorAll('#workNoteLayer .note').length, count: document.getElementById('workNoteCount').textContent,
      emptyHidden: document.getElementById('workBoardEmpty').classList.contains('hidden'), modalClosed: document.getElementById('workNoteMask').classList.contains('hidden'),
      focusedNote: document.activeElement && document.activeElement.classList.contains('note'),
      text: el && el.querySelector('.note-body').textContent, cls: el && el.querySelector('.note-inner').className, xss: !!window.__xss,
      stored: n ? { version: raw.version, nextZ: raw.nextZ, id: n.id, text: n.text, color: n.color, x: n.x, y: n.y, z: n.z } : null,
      setsDelta: window.__localSets - ${setsBeforeSave},
      inBounds: r ? (r.left >= br.left + 5 && r.top >= br.top + 5 && r.right <= br.right - 5 && r.bottom <= br.bottom - 5) : false,
      toast: document.querySelector('.toast-text') && document.querySelector('.toast-text').textContent
    });
  })()`));
  check('写下中文多行便签并贴上板面：纯文本安全、淡紫色、写入 storage.local 且不逃出板面', created.notes === 1 && created.count === '1 张' && created.emptyHidden && created.modalClosed && created.focusedNote && created.text === noteText && /note-lilac/.test(created.cls) && !created.xss && created.stored && created.stored.version === 1 && created.stored.nextZ === 2 && created.stored.text === noteText && created.stored.color === 'lilac' && created.stored.x >= 0 && created.stored.x <= 1 && created.stored.y >= 0 && created.stored.y <= 1 && created.stored.z === 1 && created.setsDelta === 1 && created.inBounds, JSON.stringify(created));
  const tapeLook = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note'); const inner = el.querySelector('.note-inner'); const tape = el.querySelector('.note-tape'); const ir = inner.getBoundingClientRect(); const tr = tape.getBoundingClientRect(); const cs = getComputedStyle(tape); return JSON.stringify({ topDelta: tr.top - ir.top, bottomDelta: tr.bottom - ir.top, centerDelta: Math.abs((tr.left + tr.right) / 2 - (ir.left + ir.right) / 2), position: cs.position, innerOverflow: getComputedStyle(inner).overflow }); })()`));
  check('写好的便签胶带跨在纸张上边缘居中（与新增便签的胶带位置一致，不再缩在纸内）', tapeLook.position === 'absolute' && tapeLook.topDelta < -3 && tapeLook.bottomDelta > 2 && tapeLook.centerDelta <= 2 && tapeLook.innerOverflow === 'visible', JSON.stringify(tapeLook));

  /* 拖动：只松手写一次、位置留在板面内、页面不翻页 */
  const dragInfo = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note'); const head = el.querySelector('.note-head').getBoundingClientRect(); const r = el.getBoundingClientRect(); const raw = JSON.parse(localStorage.getItem('omo_stub_local')).omo_work_board; return JSON.stringify({ id: el.dataset.id, headX: head.left + 30, headY: head.top + head.height / 2, left: r.left, top: r.top, x: raw.notes[0].x, y: raw.notes[0].y, sets: window.__localSets }); })()`));
  const dragDx = -90, dragDy = -46;
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragInfo.headX, y: dragInfo.headY });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dragInfo.headX, y: dragInfo.headY, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 6; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragInfo.headX + dragDx * i / 6, y: dragInfo.headY + dragDy * i / 6, button: 'left', buttons: 1 });
    await sleep(20);
  }
  const midWrites = await ev(`window.__localSets`);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dragInfo.headX + dragDx, y: dragInfo.headY + dragDy, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(500);
  const dragged = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note[data-id="${dragInfo.id}"]'); const r = el ? el.getBoundingClientRect() : null; const raw = JSON.parse(localStorage.getItem('omo_stub_local')).omo_work_board; const sn = raw.notes.find(n => n.id === '${dragInfo.id}'); const br = document.getElementById('workBoardCanvas').getBoundingClientRect(); return JSON.stringify({ dx: r ? Math.round(r.left - ${dragInfo.left}) : null, dy: r ? Math.round(r.top - ${dragInfo.top}) : null, x: sn && sn.x, y: sn && sn.y, setsDelta: window.__localSets - ${dragInfo.sets}, midDelta: ${midWrites} - ${dragInfo.sets}, dragging: !!document.querySelector('.is-dragging'), scrollY: window.scrollY, workTop: document.getElementById('pageWork').offsetTop, textStill: el && el.querySelector('.note-body').textContent === ${JSON.stringify(noteText)}, inBounds: r ? (r.left >= br.left + 5 && r.top >= br.top + 5 && r.right <= br.right - 5 && r.bottom <= br.bottom - 5) : false }); })()`));
  check('拖动便签像白板一样移动：拖动中不写存储、松手写一次、位置持久化且不翻页', Math.abs(dragged.dx - dragDx) <= 2 && Math.abs(dragged.dy - dragDy) <= 2 && dragged.x !== dragInfo.x && dragged.y !== dragInfo.y && dragged.setsDelta === 1 && dragged.midDelta === 0 && !dragged.dragging && Math.abs(dragged.scrollY - dragged.workTop) <= 2 && dragged.textStill && dragged.inBounds, JSON.stringify({ dragInfo, dragged }));

  /* 编辑：F2 打开同一弹窗，正文变短后像素位置不跳 */
  await ev(`(() => { const el = document.querySelector('#workNoteLayer .note'); el.focus(); })()`);
  const beforeEdit = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note'); const r = el.getBoundingClientRect(); return JSON.stringify({ left: Math.round(r.left * 100) / 100, top: Math.round(r.top * 100) / 100, height: r.height }); })()`));
  await key('F2');
  await sleep(200);
  const editModal = JSON.parse(await ev(`JSON.stringify({ open: !document.getElementById('workNoteMask').classList.contains('hidden'), title: document.getElementById('workNoteModalTitle').textContent, save: document.getElementById('btnWorkNoteSave').textContent, value: document.getElementById('workNoteText').value, color: document.querySelector('#workNoteMask input[name="noteColor"]:checked').value, focus: document.activeElement && document.activeElement.id })`));
  check('F2 打开编辑弹窗并回填内容与颜色', editModal.open && editModal.title === '编辑便签' && editModal.save === '保存' && editModal.value === noteText && editModal.color === 'lilac' && editModal.focus === 'workNoteText', JSON.stringify({ ...editModal, value: editModal.value.slice(0, 20) }));
  await ev(`(() => { const t = document.getElementById('workNoteText'); t.value = '改短后的便签'; })()`);
  await ev(`document.getElementById('btnWorkNoteSave').click()`);
  await sleep(600);
  const edited = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note'); const r = el.getBoundingClientRect(); const raw = JSON.parse(localStorage.getItem('omo_stub_local')).omo_work_board; return JSON.stringify({ text: el.querySelector('.note-body').textContent, left: Math.round(r.left * 100) / 100, top: Math.round(r.top * 100) / 100, height: r.height, x: raw.notes[0].x, y: raw.notes[0].y, focusedNote: document.activeElement && document.activeElement.classList.contains('note'), modalClosed: document.getElementById('workNoteMask').classList.contains('hidden') }); })()`));
  check('保存编辑后内容更新、弹窗关闭且便签像素位置不变（高度变化不跳位）', edited.text === '改短后的便签' && edited.modalClosed && edited.focusedNote && Math.abs(edited.left - beforeEdit.left) <= 1 && Math.abs(edited.top - beforeEdit.top) <= 1 && edited.height < beforeEdit.height - 10, JSON.stringify({ beforeEdit, edited }));
  check('内容改短后仍保持最小尺寸（高度不低于 140px）', edited.height >= 140 && edited.height <= 144, JSON.stringify({ height: edited.height }));

  /* 键盘方向键移动：Shift+→ 移动 32px，停止后防抖保存 */
  const kbBefore = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note'); const r = el.getBoundingClientRect(); return JSON.stringify({ left: Math.round(r.left), top: Math.round(r.top), sets: window.__localSets }); })()`));
  await key('ArrowRight', 8);
  await sleep(450);
  const kbAfter = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note'); const r = el.getBoundingClientRect(); const raw = JSON.parse(localStorage.getItem('omo_stub_local')).omo_work_board; return JSON.stringify({ left: Math.round(r.left), top: Math.round(r.top), x: raw.notes[0].x, setsDelta: window.__localSets - ${kbBefore.sets} }); })()`));
  check('聚焦便签后 Shift+→ 移动 32px 并防抖写回存储', kbAfter.left - kbBefore.left === 32 && kbAfter.top === kbBefore.top && kbAfter.setsDelta === 1, JSON.stringify({ kbBefore, kbAfter }));

  /* 删除 + Toast 撤销 */
  await ev(`document.querySelector('#workNoteLayer .note [data-action="delete"]').click()`);
  await sleep(500);
  const deleted = JSON.parse(await ev(`JSON.stringify({ notes: document.querySelectorAll('#workNoteLayer .note').length, emptyVisible: !document.getElementById('workBoardEmpty').classList.contains('hidden'), count: document.getElementById('workNoteCount').textContent, toast: [...document.querySelectorAll('.toast-text')].pop() && [...document.querySelectorAll('.toast-text')].pop().textContent, action: [...document.querySelectorAll('.toast-action')].pop() && [...document.querySelectorAll('.toast-action')].pop().textContent, stored: JSON.parse(localStorage.getItem('omo_stub_local')).omo_work_board.notes.length })`));
  check('删除便签后立即移除并显示可撤销 Toast', deleted.notes === 0 && deleted.emptyVisible && deleted.count === '0 张' && deleted.toast === '已删除便签' && deleted.action === '撤销' && deleted.stored === 0, JSON.stringify(deleted));
  await ev(`[...document.querySelectorAll('.toast-action')].pop().click()`);
  await sleep(500);
  const restored = JSON.parse(await ev(`JSON.stringify({ notes: document.querySelectorAll('#workNoteLayer .note').length, text: document.querySelector('#workNoteLayer .note .note-body') && document.querySelector('#workNoteLayer .note .note-body').textContent, emptyHidden: document.getElementById('workBoardEmpty').classList.contains('hidden'), stored: JSON.parse(localStorage.getItem('omo_stub_local')).omo_work_board.notes.length })`));
  check('撤销恢复便签及其内容与位置', restored.notes === 1 && restored.text === '改短后的便签' && restored.emptyHidden && restored.stored === 1, JSON.stringify(restored));

  /* 跨标签页同步：外部 local 更新（空闲时）自动刷新 UI */
  await ev(`window.__setLocal('omo_work_board', { version: 1, nextZ: 2, notes: [{ id: 'ext-1', text: '来自另一个标签页', color: 'mint', x: 0.2, y: 0.2, z: 1, createdAt: 1, updatedAt: 1 }] })`);
  await sleep(500);
  const synced = JSON.parse(await ev(`JSON.stringify({ text: document.querySelector('#workNoteLayer .note-body') && document.querySelector('#workNoteLayer .note-body').textContent, count: document.getElementById('workNoteCount').textContent, cls: document.querySelector('#workNoteLayer .note-inner') && document.querySelector('#workNoteLayer .note-inner').className })`));
  check('其他标签页写入 storage.local 后空闲状态自动刷新便签', synced.text === '来自另一个标签页' && synced.count === '1 张' && /note-mint/.test(synced.cls || ''), JSON.stringify(synced));

  /* 写入失败：弹窗保留、错误提示、草稿不丢 */
  await ev(`document.getElementById('btnAddWorkNote').click()`);
  await sleep(150);
  await ev(`(() => { window.__localSetError = true; const t = document.getElementById('workNoteText'); t.value = '失败时保留的草稿'; document.getElementById('btnWorkNoteSave').click(); })()`);
  await sleep(400);
  const saveFailed = JSON.parse(await ev(`JSON.stringify({ open: !document.getElementById('workNoteMask').classList.contains('hidden'), error: document.getElementById('workNoteError').textContent, shown: !document.getElementById('workNoteError').classList.contains('hidden'), draft: document.getElementById('workNoteText').value, notes: document.querySelectorAll('#workNoteLayer .note').length })`));
  check('写入失败时保留编辑弹窗与草稿并提示错误（不假成功）', saveFailed.open && saveFailed.shown && saveFailed.error.includes('保存失败') && saveFailed.draft === '失败时保留的草稿' && saveFailed.notes === 1, JSON.stringify(saveFailed));
  await ev(`window.__localSetError = false; document.getElementById('btnWorkNoteCancel').click()`);
  await sleep(200);

  /* 未来版本只读：不渲染、不覆盖，恢复合法数据后重新可用 */
  await ev(`window.__setLocal('omo_work_board', { version: 2, nextZ: 1, notes: [{ id: 'future', text: '更新的数据' }] })`);
  await sleep(500);
  const futureState = JSON.parse(await ev(`JSON.stringify({ title: document.getElementById('workBoardEmptyTitle').textContent, sub: document.getElementById('workBoardEmptySub').textContent, addDisabled: document.getElementById('btnAddWorkNote').disabled, notes: document.querySelectorAll('#workNoteLayer .note').length, storedVersion: JSON.parse(localStorage.getItem('omo_stub_local')).omo_work_board.version })`));
  check('未来 schema 版本只读提示并禁用新建，不覆盖新格式数据', futureState.title.includes('更新版本') && futureState.addDisabled === true && futureState.notes === 0 && futureState.storedVersion === 2, JSON.stringify(futureState));
  await ev(`window.__setLocal('omo_work_board', { version: 1, nextZ: 2, notes: [{ id: 'restored-1', text: '恢复后的便签', color: 'blue', x: 0.3, y: 0.3, z: 1, createdAt: 1, updatedAt: 1 }] })`);
  await sleep(500);
  const recovered = JSON.parse(await ev(`JSON.stringify({ notes: document.querySelectorAll('#workNoteLayer .note').length, text: document.querySelector('#workNoteLayer .note-body') && document.querySelector('#workNoteLayer .note-body').textContent, addDisabled: document.getElementById('btnAddWorkNote').disabled, count: document.getElementById('workNoteCount').textContent })`));
  check('恢复合法版本后便签重新渲染且新增按钮可用', recovered.notes === 1 && recovered.text === '恢复后的便签' && recovered.addDisabled === false && recovered.count === '1 张', JSON.stringify(recovered));
  /* 长便签：正文内部滚动，滚轮不翻页 */
  const longText = Array.from({ length: 30 }, (_, i) => '快捷指令 ' + (i + 1)).join('\n');
  await ev(`window.__setLocal('omo_work_board', { version: 1, nextZ: 2, notes: [{ id: 'long-1', text: ${JSON.stringify(longText)}, color: 'cloud', x: 0.3, y: 0.2, z: 1, createdAt: 1, updatedAt: 1 }] })`);
  await sleep(500);
  const longInfo = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note[data-id="long-1"]'); const body = el && el.querySelector('.note-body'); const r = body ? body.getBoundingClientRect() : null; return JSON.stringify({ has: !!el, scrollable: body ? body.scrollHeight > body.clientHeight : false, x: r ? r.left + r.width / 2 : 0, y: r ? r.top + 40 : 0, pageY: window.scrollY, workTop: document.getElementById('pageWork').offsetTop }); })()`));
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: longInfo.x, y: longInfo.y, deltaX: 0, deltaY: 120, modifiers: 0 });
  await sleep(500);
  const longAfter = JSON.parse(await ev(`(() => { const body = document.querySelector('#workNoteLayer .note[data-id="long-1"] .note-body'); return JSON.stringify({ scrollTop: body ? body.scrollTop : -1, pageY: window.scrollY, workTop: document.getElementById('pageWork').offsetTop, jumping: document.documentElement.classList.contains('js-jump') }); })()`));
  check('长便签正文内部滚动，滚轮不翻页', longInfo.has && longInfo.scrollable && longAfter.scrollTop > 0 && Math.abs(longAfter.pageY - longAfter.workTop) <= 2 && !longAfter.jumping, JSON.stringify({ longInfo, longAfter }));

  /* 右下角图钉按钮 → 图钉模式 → 点击便签固定/拔下；图钉只固定位置，便签操作栏只保留编辑/删除 */
  const noteActions = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('#workNoteLayer .note[data-id="long-1"] .note-action')].map(b => b.dataset.action))`));
  const cornerTools = JSON.parse(await ev(`(() => { const tools = document.getElementById('workModeTools').getBoundingClientRect(); const add = document.getElementById('btnAddWorkNote').getBoundingClientRect(); const pin = document.getElementById('btnPinMode'); const br = document.getElementById('workBoard').getBoundingClientRect(); return JSON.stringify({ actions: ${JSON.stringify(noteActions)}, pinLabel: pin.getAttribute('aria-label'), pinPressed: pin.getAttribute('aria-pressed'), toolsRight: Math.round(br.right - tools.right), toolsBottom: Math.round(br.bottom - tools.bottom), nearAdd: Math.round(add.left - tools.right), inCorner: tools.left > br.left + br.width / 2 && tools.top > br.top + br.height / 2 }); })()`));
  check('图钉入口在洞洞板右下角（紧邻新建便签纸），便签操作栏只保留编辑/删除', cornerTools.actions.join(',') === 'edit,delete' && cornerTools.pinLabel === '图钉模式' && cornerTools.pinPressed === 'false' && cornerTools.toolsRight >= 0 && cornerTools.toolsRight <= 240 && cornerTools.toolsBottom >= 0 && cornerTools.toolsBottom <= 60 && cornerTools.nearAdd >= 0 && cornerTools.nearAdd <= 30 && cornerTools.inCorner, JSON.stringify(cornerTools));
  await ev(`document.getElementById('btnPinMode').click()`);
  await sleep(200);
  const pinModeOn = JSON.parse(await ev(`JSON.stringify({ pressed: document.getElementById('btnPinMode').getAttribute('aria-pressed'), cls: document.getElementById('btnPinMode').className, pinning: document.getElementById('workBoardCanvas').classList.contains('is-pinning'), tool: document.getElementById('workBoardCanvas').dataset.tool, toast: [...document.querySelectorAll('.toast-text')].pop() && [...document.querySelectorAll('.toast-text')].pop().textContent })`));
  await key('Escape');
  await sleep(180);
  const pinModeEscOff = JSON.parse(await ev(`JSON.stringify({ pressed: document.getElementById('btnPinMode').getAttribute('aria-pressed'), pinning: document.getElementById('workBoardCanvas').classList.contains('is-pinning'), tool: document.getElementById('workBoardCanvas').dataset.tool })`));
  check('点右下角图钉按钮进入图钉模式（按钮高亮+提示），Esc 退出模式', pinModeOn.pressed === 'true' && /is-active/.test(pinModeOn.cls) && pinModeOn.pinning && pinModeOn.tool === 'pin' && pinModeOn.toast === '图钉模式：点击便签固定或拔下图钉（Esc 退出）' && pinModeEscOff.pressed === 'false' && !pinModeEscOff.pinning && pinModeEscOff.tool === '', JSON.stringify({ pinModeOn, pinModeEscOff }));
  await ev(`document.getElementById('btnPinMode').click()`);
  await sleep(180);
  await clickNoteCenter('long-1');
  const pinned = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note[data-id="long-1"]'); const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; const pin = el.querySelector('.note-pin'); const tape = el.querySelector('.note-tape'); return JSON.stringify({ cls: el.className, pinned: raw.notes[0].pinned, pinDisplay: getComputedStyle(pin).display, tapeDisplay: getComputedStyle(tape).display, modePressed: document.getElementById('btnPinMode').getAttribute('aria-pressed'), pinning: document.getElementById('workBoardCanvas').classList.contains('is-pinning'), toast: [...document.querySelectorAll('.toast-text')].pop() && [...document.querySelectorAll('.toast-text')].pop().textContent }); })()`));
  check('图钉模式下点便签固定：显示红色图钉、隐藏胶带、写入 pinned，模式保持激活', pinned.pinned === true && /is-pinned/.test(pinned.cls) && pinned.pinDisplay === 'block' && pinned.tapeDisplay === 'none' && pinned.modePressed === 'true' && pinned.pinning && pinned.toast === '已用图钉固定便签', JSON.stringify(pinned));
  await key('Escape');
  await sleep(180);
  const pinAfterEsc = JSON.parse(await ev(`JSON.stringify({ pinned: JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board.notes[0].pinned, pressed: document.getElementById('btnPinMode').getAttribute('aria-pressed'), pinning: document.getElementById('workBoardCanvas').classList.contains('is-pinning') })`));
  check('固定后可按 Esc 退出图钉模式，便签保持固定', pinAfterEsc.pinned === true && pinAfterEsc.pressed === 'false' && !pinAfterEsc.pinning, JSON.stringify(pinAfterEsc));
  const pinDragBox = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note[data-id="long-1"]'); const r = el.getBoundingClientRect(); const hr = el.querySelector('.note-head').getBoundingClientRect(); const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; return JSON.stringify({ left: r.left, top: r.top, headX: hr.left + 30, headY: hr.top + hr.height / 2, x: raw.notes[0].x, y: raw.notes[0].y, sets: window.__localSets }); })()`));
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pinDragBox.headX, y: pinDragBox.headY });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pinDragBox.headX, y: pinDragBox.headY, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pinDragBox.headX + 55, y: pinDragBox.headY + 35, button: 'left', buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pinDragBox.headX + 55, y: pinDragBox.headY + 35, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(400);
  const pinDragAfter = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note[data-id="long-1"]'); const r = el.getBoundingClientRect(); const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; return JSON.stringify({ left: r.left, top: r.top, x: raw.notes[0].x, y: raw.notes[0].y, setsDelta: window.__localSets - ${pinDragBox.sets}, dragging: !!document.querySelector('.is-dragging'), modalClosed: document.getElementById('workNoteMask').classList.contains('hidden'), links: raw.links.length }); })()`));
  check('用图钉固定的便签拖动无效且不写存储（图钉只固定位置，不因拖动凭空连出新便签）', Math.abs(pinDragAfter.left - pinDragBox.left) <= 1 && Math.abs(pinDragAfter.top - pinDragBox.top) <= 1 && pinDragAfter.x === pinDragBox.x && pinDragAfter.y === pinDragBox.y && pinDragAfter.setsDelta === 0 && !pinDragAfter.dragging && pinDragAfter.modalClosed && pinDragAfter.links === 0, JSON.stringify({ pinDragBox, pinDragAfter }));
  const pinKeyBefore = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note[data-id="long-1"]'); el.focus(); const r = el.getBoundingClientRect(); const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; return JSON.stringify({ left: Math.round(r.left), top: Math.round(r.top), x: raw.notes[0].x, sets: window.__localSets }); })()`));
  await key('ArrowRight');
  await sleep(400);
  const pinKeyAfter = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note[data-id="long-1"]'); const r = el.getBoundingClientRect(); const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; return JSON.stringify({ left: Math.round(r.left), top: Math.round(r.top), x: raw.notes[0].x, setsDelta: window.__localSets - ${pinKeyBefore.sets}, toast: [...document.querySelectorAll('.toast-text')].pop() && [...document.querySelectorAll('.toast-text')].pop().textContent }); })()`));
  check('用图钉固定的便签方向键也不移动并提示原因', pinKeyAfter.left === pinKeyBefore.left && pinKeyAfter.top === pinKeyBefore.top && pinKeyAfter.x === pinKeyBefore.x && pinKeyAfter.setsDelta === 0 && pinKeyAfter.toast === '便签已用图钉固定，拔下图钉后可移动', JSON.stringify({ pinKeyBefore, pinKeyAfter }));
  await ev(`document.getElementById('btnPinMode').click()`);
  await sleep(180);
  await clickNoteCenter('long-1');
  const unpinned = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note[data-id="long-1"]'); const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; return JSON.stringify({ cls: el.className, pinned: raw.notes[0].pinned, pinDisplay: getComputedStyle(el.querySelector('.note-pin')).display, tapeDisplay: getComputedStyle(el.querySelector('.note-tape')).display, modePressed: document.getElementById('btnPinMode').getAttribute('aria-pressed'), pinning: document.getElementById('workBoardCanvas').classList.contains('is-pinning'), toast: [...document.querySelectorAll('.toast-text')].pop() && [...document.querySelectorAll('.toast-text')].pop().textContent }); })()`));
  check('图钉模式下再点同一张便签拔下：恢复胶带并解除位置锁定', unpinned.pinned === false && !/is-pinned/.test(unpinned.cls) && unpinned.pinDisplay === 'none' && unpinned.tapeDisplay !== 'none' && unpinned.modePressed === 'true' && unpinned.pinning && unpinned.toast === '已拔下图钉，便签可以移动了', JSON.stringify(unpinned));
  await ev(`document.getElementById('btnPinMode').click()`);
  await sleep(180);
  const pinModeOff = JSON.parse(await ev(`JSON.stringify({ pressed: document.getElementById('btnPinMode').getAttribute('aria-pressed'), pinning: document.getElementById('workBoardCanvas').classList.contains('is-pinning'), tool: document.getElementById('workBoardCanvas').dataset.tool })`));
  check('再点一次图钉按钮退出图钉模式', pinModeOff.pressed === 'false' && !pinModeOff.pinning && pinModeOff.tool === '', JSON.stringify(pinModeOff));

  /* 连线：新增第二张便签 → 从第一张进入连线模式 → 点第二张连接 → 拖动跟随 → 重复/取消/撤销 */
  await ev(`document.getElementById('btnAddWorkNote').click()`);
  await sleep(200);
  await ev(`(() => { const t = document.getElementById('workNoteText'); t.value = '第二张便签\\n用来测试连线'; document.querySelector('#workNoteMask input[name="noteColor"][value="mint"]').checked = true; document.getElementById('btnWorkNoteSave').click(); })()`);
  await sleep(700);
  const twoNotes = JSON.parse(await ev(`(() => { const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; return JSON.stringify({ count: raw.notes.length, ids: raw.notes.map(n => n.id), texts: raw.notes.map(n => n.text), links: raw.links, groups: document.querySelectorAll('#workLinkLayer .work-link-group').length }); })()`));
  check('新增第二张便签后看板为 2 张且初始无连线', twoNotes.count === 2 && twoNotes.ids[0] === 'long-1' && twoNotes.texts[1] === '第二张便签\n用来测试连线' && Array.isArray(twoNotes.links) && twoNotes.links.length === 0 && twoNotes.groups === 0, JSON.stringify({ ...twoNotes, texts: twoNotes.texts.map(t => t.slice(0, 10)) }));
  const secondId = twoNotes.ids[1];
  const cornerNoLink = JSON.parse(await ev(`JSON.stringify({ btn: !!document.getElementById('btnLinkMode'), tools: document.querySelectorAll('#workModeTools .board-mode-btn').length, labels: [...document.querySelectorAll('#workModeTools .board-mode-btn')].map(b => b.getAttribute('aria-label')) })`));
  check('已取消连线模式：右下角只保留图钉模式按钮，连线改回顶部胶带 / 图钉直接拖出', !cornerNoLink.btn && cornerNoLink.tools === 1 && cornerNoLink.labels.join(',') === '图钉模式', JSON.stringify(cornerNoLink));
  const anchorDragStart = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note[data-id="long-1"]'); const ar = el.querySelector('.note-anchor').getBoundingClientRect(); const target = document.querySelector('#workNoteLayer .note[data-id="${secondId}"] .note-body').getBoundingClientRect(); return JSON.stringify({ startX: ar.left + ar.width / 2, startY: ar.top + ar.height / 2, targetX: target.left + target.width / 2, targetY: target.top + target.height / 2 }); })()`));
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: anchorDragStart.startX, y: anchorDragStart.startY });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: anchorDragStart.startX, y: anchorDragStart.startY, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 8; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: anchorDragStart.startX + (anchorDragStart.targetX - anchorDragStart.startX) * i / 8, y: anchorDragStart.startY + (anchorDragStart.targetY - anchorDragStart.startY) * i / 8, button: 'left', buttons: 1 });
    await sleep(25);
  }
  await sleep(60);
  const anchorDragMid = JSON.parse(await ev(`JSON.stringify({ draft: !!document.querySelector('#workLinkLayer .work-link-draft'), draftD: document.querySelector('#workLinkLayer .work-link-draft') && document.querySelector('#workLinkLayer .work-link-draft').getAttribute('d'), targetHighlight: document.querySelector('#workNoteLayer .note[data-id="${secondId}"]').classList.contains('is-link-target') })`));
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: anchorDragStart.targetX, y: anchorDragStart.targetY, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(700);
  const linked = JSON.parse(await ev(`(() => { const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; const g = document.querySelectorAll('#workLinkLayer .work-link-group'); const hit = document.querySelector('#workLinkLayer .work-link-hit'); const vis = document.querySelector('#workLinkLayer .work-link'); return JSON.stringify({ links: raw.links, groups: g.length, d: vis && vis.getAttribute('d'), hitPointer: hit && getComputedStyle(hit).pointerEvents, hitRole: hit && hit.getAttribute('role'), hitTab: hit && hit.getAttribute('tabindex'), hitLabel: hit && hit.getAttribute('aria-label'), stroke: vis && getComputedStyle(vis).stroke, linking: document.getElementById('workBoardCanvas').classList.contains('is-linking'), pinning: document.getElementById('workBoardCanvas').classList.contains('is-pinning'), pinPressed: document.getElementById('btnPinMode').getAttribute('aria-pressed'), sources: document.querySelectorAll('#workNoteLayer .note.is-link-source').length, toast: [...document.querySelectorAll('.toast-text')].pop() && [...document.querySelectorAll('.toast-text')].pop().textContent }); })()`));
  check('从顶部胶带直接拖到另一张便签完成连线：显示草稿并高亮目标，SVG 曲线持久化 links（无任何模式按钮被激活）', anchorDragMid.draft && /^M .+ Q /.test(anchorDragMid.draftD || '') && anchorDragMid.targetHighlight && linked.links.length === 1 && linked.links[0].from === 'long-1' && linked.links[0].to === secondId && linked.groups === 1 && /^M .+ Q /.test(linked.d || '') && linked.hitPointer === 'stroke' && linked.hitRole === 'button' && linked.hitTab === '0' && /取消连线/.test(linked.hitLabel || '') && linked.stroke !== 'none' && linked.linking === false && linked.pinning === false && linked.pinPressed === 'false' && linked.sources === 0 && linked.toast === '已把两张便签连在一起', JSON.stringify({ links: linked.links, groups: linked.groups, d: (linked.d || '').slice(0, 70), hitPointer: linked.hitPointer, toast: linked.toast }));
  const linkD0 = linked.d;
  const secondHead = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note[data-id="${secondId}"]'); const r = el.getBoundingClientRect(); const hr = el.querySelector('.note-head').getBoundingClientRect(); const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; return JSON.stringify({ left: r.left, top: r.top, headX: hr.left + hr.width / 2 - 60, headY: hr.top + hr.height / 2, x: raw.notes[1].x, y: raw.notes[1].y, sets: window.__localSets }); })()`));
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: secondHead.headX, y: secondHead.headY });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: secondHead.headX, y: secondHead.headY, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 5; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: secondHead.headX + 12 * i, y: secondHead.headY + 9 * i, button: 'left', buttons: 1 });
    await sleep(25);
  }
  const linkDMid = await ev(`document.querySelector('#workLinkLayer .work-link') && document.querySelector('#workLinkLayer .work-link').getAttribute('d')`);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: secondHead.headX + 60, y: secondHead.headY + 45, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(600);
  const linkAfterDrag = JSON.parse(await ev(`(() => { const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; const el = document.querySelector('#workNoteLayer .note[data-id="${secondId}"]'); const r = el.getBoundingClientRect(); return JSON.stringify({ d: document.querySelector('#workLinkLayer .work-link') && document.querySelector('#workLinkLayer .work-link').getAttribute('d'), groups: document.querySelectorAll('#workLinkLayer .work-link-group').length, links: raw.links.length, left: r.left, top: r.top, x: raw.notes[1].x, y: raw.notes[1].y, setsDelta: window.__localSets - ${secondHead.sets} }); })()`));
  check('拖动便签时连线实时跟随，松手后仍连接并保存新位置', linkDMid !== linkD0 && linkAfterDrag.d !== linkD0 && linkAfterDrag.groups === 1 && linkAfterDrag.links === 1 && Math.abs(linkAfterDrag.left - secondHead.left - 60) <= 2 && Math.abs(linkAfterDrag.top - secondHead.top - 45) <= 2 && linkAfterDrag.x !== secondHead.x && linkAfterDrag.setsDelta === 1, JSON.stringify({ d0: linkD0.slice(0, 50), dMid: (linkDMid || '').slice(0, 50), dAfter: (linkAfterDrag.d || '').slice(0, 50), left: linkAfterDrag.left, top: linkAfterDrag.top, setsDelta: linkAfterDrag.setsDelta }));
  const anchorAgain = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note[data-id="long-1"]'); const ar = el.querySelector('.note-anchor').getBoundingClientRect(); const target = document.querySelector('#workNoteLayer .note[data-id="${secondId}"] .note-body').getBoundingClientRect(); return JSON.stringify({ startX: ar.left + ar.width / 2, startY: ar.top + ar.height / 2, targetX: target.left + target.width / 2, targetY: target.top + target.height / 2 }); })()`));
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: anchorAgain.startX, y: anchorAgain.startY });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: anchorAgain.startX, y: anchorAgain.startY, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 8; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: anchorAgain.startX + (anchorAgain.targetX - anchorAgain.startX) * i / 8, y: anchorAgain.startY + (anchorAgain.targetY - anchorAgain.startY) * i / 8, button: 'left', buttons: 1 });
    await sleep(25);
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: anchorAgain.targetX, y: anchorAgain.targetY, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(600);
  const dupLink = JSON.parse(await ev(`(() => { const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; return JSON.stringify({ links: raw.links.length, groups: document.querySelectorAll('#workLinkLayer .work-link-group').length, toast: [...document.querySelectorAll('.toast-text')].pop() && [...document.querySelectorAll('.toast-text')].pop().textContent, linking: document.getElementById('workBoardCanvas').classList.contains('is-linking'), pinning: document.getElementById('workBoardCanvas').classList.contains('is-pinning') }); })()`));
  check('重复拖线连接同一对便签不会产生重复连线', dupLink.links === 1 && dupLink.groups === 1 && dupLink.toast === '这两张便签已经连在一起了' && !dupLink.linking && !dupLink.pinning, JSON.stringify(dupLink));
  await ev(`document.querySelector('#workLinkLayer .work-link-hit').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  await sleep(600);
  const linkRemoved = JSON.parse(await ev(`(() => { const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; return JSON.stringify({ links: raw.links.length, groups: document.querySelectorAll('#workLinkLayer .work-link-group').length, toast: [...document.querySelectorAll('.toast-text')].pop() && [...document.querySelectorAll('.toast-text')].pop().textContent, action: [...document.querySelectorAll('.toast-action')].pop() && [...document.querySelectorAll('.toast-action')].pop().textContent }); })()`));
  check('点击连线本身（或聚焦后回车）可取消连线并提示撤销', linkRemoved.links === 0 && linkRemoved.groups === 0 && linkRemoved.toast === '已取消连线' && linkRemoved.action === '撤销', JSON.stringify(linkRemoved));
  await ev(`[...document.querySelectorAll('.toast-action')].pop().click()`);
  await sleep(700);
  const linkUndone = JSON.parse(await ev(`(() => { const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; return JSON.stringify({ links: raw.links.length, groups: document.querySelectorAll('#workLinkLayer .work-link-group').length, toast: [...document.querySelectorAll('.toast-text')].pop() && [...document.querySelectorAll('.toast-text')].pop().textContent }); })()`));
  check('撤销取消连线后连线恢复', linkUndone.links === 1 && linkUndone.groups === 1 && linkUndone.toast === '已恢复连线', JSON.stringify(linkUndone));
  await ev(`document.querySelector('#workNoteLayer .note[data-id="${secondId}"] [data-action="delete"]').click()`);
  await sleep(600);
  const deletedLinked = JSON.parse(await ev(`(() => { const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; return JSON.stringify({ notes: raw.notes.length, noteIds: raw.notes.map(n => n.id), links: raw.links.length, groups: document.querySelectorAll('#workLinkLayer .work-link-group').length, toast: [...document.querySelectorAll('.toast-text')].pop() && [...document.querySelectorAll('.toast-text')].pop().textContent }); })()`));
  check('删除便签时一并删除与它相连的连线', deletedLinked.notes === 1 && deletedLinked.noteIds[0] === 'long-1' && deletedLinked.links === 0 && deletedLinked.groups === 0 && deletedLinked.toast === '已删除便签', JSON.stringify(deletedLinked));
  await ev(`[...document.querySelectorAll('.toast-action')].pop().click()`);
  await sleep(800);
  const restoredLinked = JSON.parse(await ev(`(() => { const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; return JSON.stringify({ notes: raw.notes.length, links: raw.links.length, groups: document.querySelectorAll('#workLinkLayer .work-link-group').length, toast: [...document.querySelectorAll('.toast-text')].pop() && [...document.querySelectorAll('.toast-text')].pop().textContent }); })()`));
  check('撤销删除便签时恢复它的图钉与连线', restoredLinked.notes === 2 && restoredLinked.links === 1 && restoredLinked.groups === 1 && restoredLinked.toast === '已恢复便签', JSON.stringify(restoredLinked));

  /* 双击空白处就地新建便签 */
  const blankDbl = JSON.parse(await ev(`(() => { const c = document.getElementById('workBoardCanvas'); const r = c.getBoundingClientRect(); for (let yy = r.bottom - 170; yy > r.top + 220; yy -= 40) { for (let xx = r.left + 140; xx < r.right - 140; xx += 40) { const e = document.elementFromPoint(xx, yy); if (e && !(e.closest && (e.closest('.note') || e.closest('button')))) return JSON.stringify({ x: xx, y: yy, canvasLeft: r.left, canvasTop: r.top }); } } return JSON.stringify({ none: true, r: { left: r.left, top: r.top, width: r.width, height: r.height } }); })()`));
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: blankDbl.x, y: blankDbl.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: blankDbl.x, y: blankDbl.y, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: blankDbl.x, y: blankDbl.y, button: 'left', buttons: 0, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: blankDbl.x, y: blankDbl.y, button: 'left', buttons: 1, clickCount: 2 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: blankDbl.x, y: blankDbl.y, button: 'left', buttons: 0, clickCount: 2 });
  await sleep(400);
  const dblModal = JSON.parse(await ev(`JSON.stringify({ open: !document.getElementById('workNoteMask').classList.contains('hidden'), title: document.getElementById('workNoteModalTitle').textContent, focus: document.activeElement && document.activeElement.id })`));
  check('双击洞洞板空白处弹出新建便签（就地贴）', !blankDbl.none && dblModal.open && dblModal.title === '新建便签' && dblModal.focus === 'workNoteText', JSON.stringify({ blankDbl, dblModal }));
  await ev(`(() => { const t = document.getElementById('workNoteText'); t.value = '双击空白新建\\n就地贴上'; document.querySelector('#workNoteMask input[name="noteColor"][value="cloud"]').checked = true; document.getElementById('btnWorkNoteSave').click(); })()`);
  await sleep(700);
  const dblNote = JSON.parse(await ev(`(() => { const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; const n = raw.notes.find(x => x.text === '双击空白新建\\n就地贴上'); if (!n) return JSON.stringify({ none: true, notes: raw.notes.length }); const el = document.querySelector('#workNoteLayer .note[data-id="' + n.id + '"]'); const cr = document.getElementById('workBoardCanvas').getBoundingClientRect(); const r = el.getBoundingClientRect(); return JSON.stringify({ id: n.id, notes: raw.notes.length, x: n.x, y: n.y, w: n.w, h: n.h, centerX: r.left + r.width / 2, anchorY: r.top + 7, canvasLeft: cr.left, canvasTop: cr.top, modalClosed: document.getElementById('workNoteMask').classList.contains('hidden'), focused: document.activeElement && document.activeElement.dataset && document.activeElement.dataset.id === n.id, toast: [...document.querySelectorAll('.toast-text')].pop() && [...document.querySelectorAll('.toast-text')].pop().textContent }); })()`));
  check('双击位置就地生成便签（中心与点击点对齐、内容保存、默认 240×auto）', !dblNote.none && dblNote.notes === 3 && dblNote.w === 240 && dblNote.h === 0 && Math.abs(dblNote.centerX - blankDbl.x) <= 4 && Math.abs(dblNote.anchorY - (blankDbl.y - 24 + 7)) <= 5 && dblNote.modalClosed && dblNote.focused && dblNote.toast === '已贴到工作页', JSON.stringify({ blankDbl, dblNote }));
  const dblId = dblNote.id;

  /* 拖右下角调整大小 + 键盘微调 + 最小尺寸限制 */
  const resizeStart = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note[data-id="${dblId}"]'); const r = el.getBoundingClientRect(); const hr = el.querySelector('.note-resize').getBoundingClientRect(); const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; const n = raw.notes.find(x => x.id === '${dblId}'); return JSON.stringify({ left: r.left, top: r.top, w: r.width, h: r.height, handleX: hr.left + hr.width / 2, handleY: hr.top + hr.height / 2, sw: n.w, sh: n.h, sets: window.__localSets }); })()`));
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: resizeStart.handleX, y: resizeStart.handleY });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: resizeStart.handleX, y: resizeStart.handleY, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 5; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: resizeStart.handleX + 80 * i / 5, y: resizeStart.handleY + 60 * i / 5, button: 'left', buttons: 1 });
    await sleep(25);
  }
  const resizeMidSets = await ev(`window.__localSets`);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: resizeStart.handleX + 80, y: resizeStart.handleY + 60, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(700);
  const resized = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note[data-id="${dblId}"]'); const r = el.getBoundingClientRect(); const inner = el.querySelector('.note-inner'); const body = el.querySelector('.note-body'); const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; const n = raw.notes.find(x => x.id === '${dblId}'); return JSON.stringify({ w: r.width, h: r.height, sw: n.w, sh: n.h, cls: el.className, innerH: getComputedStyle(inner).height, bodyMax: getComputedStyle(body).maxHeight, bodyMin: getComputedStyle(body).minHeight, setsDelta: window.__localSets - ${resizeStart.sets}, midDelta: ${resizeMidSets} - ${resizeStart.sets}, focused: document.activeElement && document.activeElement.dataset && document.activeElement.dataset.id === '${dblId}', resizing: el.classList.contains('is-resizing') }); })()`));
  check('拖右下角调大小：便签实时变大、松手写一次并持久化 w/h（可自由撑高正文区）', Math.abs(resized.w - (resizeStart.w + 80)) <= 3 && Math.abs(resized.h - (resizeStart.h + 60)) <= 3 && Math.abs(resized.sw - (resizeStart.w + 80)) <= 3 && Math.abs(resized.sh - (resizeStart.h + 60)) <= 3 && /has-custom-size/.test(resized.cls) && resized.bodyMax === 'none' && resized.bodyMin === '0px' && resized.setsDelta === 1 && resized.midDelta === 0 && !resized.resizing, JSON.stringify({ resizeStart, resized }));
  const kbResizeBefore = JSON.parse(await ev(`(() => { const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; const n = raw.notes.find(x => x.id === '${dblId}'); return JSON.stringify({ w: n.w, h: n.h }); })()`));
  await ev(`document.querySelector('#workNoteLayer .note[data-id="${dblId}"] .note-resize').focus()`);
  await key('ArrowRight');
  await sleep(400);
  const kbResizeMid = JSON.parse(await ev(`(() => { const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; const n = raw.notes.find(x => x.id === '${dblId}'); return JSON.stringify({ w: n.w, h: n.h, focusHandle: document.activeElement && document.activeElement.classList.contains('note-resize') }); })()`));
  await key('ArrowDown', 8);
  await sleep(400);
  const kbResizeAfter = JSON.parse(await ev(`(() => { const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; const n = raw.notes.find(x => x.id === '${dblId}'); return JSON.stringify({ w: n.w, h: n.h, focusHandle: document.activeElement && document.activeElement.classList.contains('note-resize') }); })()`));
  check('聚焦右下角手柄后方向键微调大小（→ +8，Shift+↓ +32）并保持手柄焦点', kbResizeMid.w === kbResizeBefore.w + 8 && kbResizeMid.h === kbResizeBefore.h && kbResizeMid.focusHandle && kbResizeAfter.w === kbResizeMid.w && kbResizeAfter.h === kbResizeMid.h + 32 && kbResizeAfter.focusHandle, JSON.stringify({ kbResizeBefore, kbResizeMid, kbResizeAfter }));
  const handleMin = JSON.parse(await ev(`(() => { const hr = document.querySelector('#workNoteLayer .note[data-id="${dblId}"] .note-resize').getBoundingClientRect(); return JSON.stringify({ x: hr.left + hr.width / 2, y: hr.top + hr.height / 2 }); })()`));
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: handleMin.x, y: handleMin.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: handleMin.x, y: handleMin.y, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 12, y: 12, button: 'left', buttons: 1 });
  await sleep(40);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 12, y: 12, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(700);
  const clamped = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note[data-id="${dblId}"]'); const r = el.getBoundingClientRect(); const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; const n = raw.notes.find(x => x.id === '${dblId}'); const cr = document.getElementById('workBoardCanvas').getBoundingClientRect(); return JSON.stringify({ sw: n.w, sh: n.h, w: Math.round(r.width), h: Math.round(r.height), inBounds: r.left >= cr.left + 5 && r.top >= cr.top + 5 && r.right <= cr.right - 5 && r.bottom <= cr.bottom - 5 }); })()`));
  check('拖到最小尺寸被限制在 200×140 且不会移出板面', clamped.sw === 200 && clamped.sh === 140 && clamped.w === 200 && clamped.h === 140 && clamped.inBounds, JSON.stringify(clamped));

  /* 未固定便签的胶带同样可以拖出连线（顶部居中锚点热区） */
  const tapeDragStart = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note[data-id="${dblId}"]'); const ar = el.querySelector('.note-anchor').getBoundingClientRect(); const r = el.getBoundingClientRect(); const target = document.querySelector('#workNoteLayer .note[data-id="${secondId}"] .note-body').getBoundingClientRect(); const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; return JSON.stringify({ startX: ar.left + ar.width / 2, startY: ar.top + ar.height / 2, targetX: target.left + target.width / 2, targetY: target.top + target.height / 2, left: r.left, top: r.top, pinned: raw.notes.find(x => x.id === '${dblId}').pinned, links: raw.links.length, anchorCursor: getComputedStyle(el.querySelector('.note-anchor')).cursor }); })()`));
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: tapeDragStart.startX, y: tapeDragStart.startY });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: tapeDragStart.startX, y: tapeDragStart.startY, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 8; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: tapeDragStart.startX + (tapeDragStart.targetX - tapeDragStart.startX) * i / 8, y: tapeDragStart.startY + (tapeDragStart.targetY - tapeDragStart.startY) * i / 8, button: 'left', buttons: 1 });
    await sleep(25);
  }
  await sleep(80);
  const tapeDragMid = JSON.parse(await ev(`JSON.stringify({ draft: !!document.querySelector('#workLinkLayer .work-link-draft'), targetHighlight: document.querySelector('#workNoteLayer .note[data-id="${secondId}"]').classList.contains('is-link-target'), draggingNote: document.getElementById('workNoteLayer').querySelector('.note.is-dragging') !== null })`));
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: tapeDragStart.targetX, y: tapeDragStart.targetY, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(700);
  const tapeDragDone = JSON.parse(await ev(`(() => { const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; const el = document.querySelector('#workNoteLayer .note[data-id="${dblId}"]'); const r = el.getBoundingClientRect(); const pair = raw.links.find(l => (l.from === '${dblId}' && l.to === '${secondId}') || (l.from === '${secondId}' && l.to === '${dblId}')); return JSON.stringify({ links: raw.links.length, groups: document.querySelectorAll('#workLinkLayer .work-link-group').length, pair: pair || null, toast: [...document.querySelectorAll('.toast-text')].pop() && [...document.querySelectorAll('.toast-text')].pop().textContent, left: r.left, top: r.top, draftGone: !document.querySelector('#workLinkLayer .work-link-draft') }); })()`));
  check('未固定的便签从顶部胶带也能拖线连接（不移动便签、与图钉共用锚点热区）', tapeDragStart.pinned === false && tapeDragStart.anchorCursor === 'crosshair' && tapeDragMid.draft && tapeDragMid.targetHighlight && !tapeDragMid.draggingNote && tapeDragDone.links === tapeDragStart.links + 1 && tapeDragDone.groups === tapeDragDone.links && !!tapeDragDone.pair && tapeDragDone.toast === '已把两张便签连在一起' && Math.abs(tapeDragDone.left - tapeDragStart.left) <= 1 && Math.abs(tapeDragDone.top - tapeDragStart.top) <= 1 && tapeDragDone.draftGone, JSON.stringify({ tapeDragStart, tapeDragMid, tapeDragDone }));

  /* 用右下角图钉模式固定 dblId，退出模式后再测试顶部红色图钉直接拖线 */
  await ev(`document.getElementById('btnPinMode').click()`);
  await sleep(180);
  await clickNoteCenter(dblId);
  const dblPinned = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note[data-id="${dblId}"]'); const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; return JSON.stringify({ pinned: raw.notes.find(x => x.id === '${dblId}').pinned, pinDisplay: getComputedStyle(el.querySelector('.note-pin')).display, tapeDisplay: getComputedStyle(el.querySelector('.note-tape')).display, pressed: document.getElementById('btnPinMode').getAttribute('aria-pressed') }); })()`));
  check('用右下角图钉模式点击便签即可固定并保持模式激活', dblPinned.pinned === true && dblPinned.pinDisplay === 'block' && dblPinned.tapeDisplay === 'none' && dblPinned.pressed === 'true', JSON.stringify(dblPinned));
  await key('Escape');
  await sleep(180);
  const pinDragStart = JSON.parse(await ev(`(() => { const el = document.querySelector('#workNoteLayer .note[data-id="${dblId}"]'); const ar = el.querySelector('.note-anchor').getBoundingClientRect(); const target = document.querySelector('#workNoteLayer .note[data-id="long-1"] .note-body').getBoundingClientRect(); const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; return JSON.stringify({ startX: ar.left + ar.width / 2, startY: ar.top + ar.height / 2, targetX: target.left + target.width / 2, targetY: target.top + target.height / 2, pinned: raw.notes.find(x => x.id === '${dblId}').pinned, links: raw.links.length }); })()`));
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pinDragStart.startX, y: pinDragStart.startY });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pinDragStart.startX, y: pinDragStart.startY, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 8; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pinDragStart.startX + (pinDragStart.targetX - pinDragStart.startX) * i / 8, y: pinDragStart.startY + (pinDragStart.targetY - pinDragStart.startY) * i / 8, button: 'left', buttons: 1 });
    await sleep(25);
  }
  await sleep(80);
  const pinDragMid = JSON.parse(await ev(`JSON.stringify({ draft: !!document.querySelector('#workLinkLayer .work-link-draft'), draftD: document.querySelector('#workLinkLayer .work-link-draft') && document.querySelector('#workLinkLayer .work-link-draft').getAttribute('d'), draggingClass: document.getElementById('workBoardCanvas').classList.contains('is-link-dragging'), source: document.querySelector('#workNoteLayer .note[data-id="${dblId}"]').classList.contains('is-link-source'), targetHighlight: document.querySelector('#workNoteLayer .note[data-id="long-1"]').classList.contains('is-link-target') })`));
  check('按住固定便签顶部拖出连线：出现虚线草稿并高亮目标便签', pinDragStart.pinned && pinDragMid.draft && /^M .+ Q /.test(pinDragMid.draftD || '') && pinDragMid.draggingClass && pinDragMid.source && pinDragMid.targetHighlight, JSON.stringify({ pinned: pinDragStart.pinned, ...pinDragMid }));
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pinDragStart.targetX, y: pinDragStart.targetY, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(700);
  const pinDragLinked = JSON.parse(await ev(`(() => { const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; const pair = raw.links.find(l => (l.from === '${dblId}' && l.to === 'long-1') || (l.from === 'long-1' && l.to === '${dblId}')); return JSON.stringify({ links: raw.links.length, groups: document.querySelectorAll('#workLinkLayer .work-link-group').length, pair: pair || null, toast: [...document.querySelectorAll('.toast-text')].pop() && [...document.querySelectorAll('.toast-text')].pop().textContent, draftGone: !document.querySelector('#workLinkLayer .work-link-draft'), targetGone: !document.querySelector('#workNoteLayer .note[data-id="long-1"]').classList.contains('is-link-target'), sourceGone: !document.querySelector('#workNoteLayer .note[data-id="${dblId}"]').classList.contains('is-link-source') }); })()`));
  check('在另一张便签上松手即通过拖线完成连接', pinDragLinked.links === pinDragStart.links + 1 && pinDragLinked.groups === pinDragLinked.links && !!pinDragLinked.pair && pinDragLinked.toast === '已把两张便签连在一起' && pinDragLinked.draftGone && pinDragLinked.targetGone && pinDragLinked.sourceGone, JSON.stringify(pinDragLinked));

  /* 从固定便签顶部拖线到空白处：松手新建一张便签并自动连好 */
  const blankDrop = JSON.parse(await ev(`(() => { const c = document.getElementById('workBoardCanvas'); const r = c.getBoundingClientRect(); for (let yy = r.bottom - 170; yy > r.top + 220; yy -= 40) { for (let xx = r.left + 150; xx < r.right - 150; xx += 40) { const e = document.elementFromPoint(xx, yy); if (e && !(e.closest && (e.closest('.note') || e.closest('button')))) { const el = document.querySelector('#workNoteLayer .note[data-id="${dblId}"]'); const ar = el.querySelector('.note-anchor').getBoundingClientRect(); return JSON.stringify({ x: xx, y: yy, startX: ar.left + ar.width / 2, startY: ar.top + ar.height / 2 }); } } } return JSON.stringify({ none: true }); })()`));
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: blankDrop.startX, y: blankDrop.startY });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: blankDrop.startX, y: blankDrop.startY, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 8; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: blankDrop.startX + (blankDrop.x - blankDrop.startX) * i / 8, y: blankDrop.startY + (blankDrop.y - blankDrop.startY) * i / 8, button: 'left', buttons: 1 });
    await sleep(25);
  }
  await sleep(60);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: blankDrop.x, y: blankDrop.y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(400);
  const linkDropModal = JSON.parse(await ev(`JSON.stringify({ open: !document.getElementById('workNoteMask').classList.contains('hidden'), title: document.getElementById('workNoteModalTitle').textContent, draftGone: !document.querySelector('#workLinkLayer .work-link-draft'), notes: JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board.notes.length })`));
  check('从图钉拖线到空白处松手：打开新建便签弹窗（尚未写入新便签）', !blankDrop.none && linkDropModal.open && linkDropModal.title === '新建便签' && linkDropModal.draftGone && linkDropModal.notes === 3, JSON.stringify({ blankDrop, linkDropModal }));
  await ev(`(() => { const t = document.getElementById('workNoteText'); t.value = '拉线新建的便签'; document.querySelector('#workNoteMask input[name="noteColor"][value="mint"]').checked = true; document.getElementById('btnWorkNoteSave').click(); })()`);
  await sleep(800);
  const droppedNote = JSON.parse(await ev(`(() => { const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; const n = raw.notes.find(x => x.text === '拉线新建的便签'); if (!n) return JSON.stringify({ none: true, notes: raw.notes.length }); const el = document.querySelector('#workNoteLayer .note[data-id="' + n.id + '"]'); const r = el.getBoundingClientRect(); const cr = document.getElementById('workBoardCanvas').getBoundingClientRect(); const link = raw.links.find(l => (l.from === '${dblId}' && l.to === n.id) || (l.from === n.id && l.to === '${dblId}')); return JSON.stringify({ id: n.id, notes: raw.notes.length, links: raw.links.length, groups: document.querySelectorAll('#workLinkLayer .work-link-group').length, link: link || null, centerX: r.left + r.width / 2, anchorY: r.top + 7, canvasLeft: cr.left, canvasTop: cr.top, toast: [...document.querySelectorAll('.toast-text')].pop() && [...document.querySelectorAll('.toast-text')].pop().textContent, draftGone: !document.querySelector('#workLinkLayer .work-link-draft, .work-link-group .work-link-draft') }); })()`));
  check('拖到空白处新建的便签落在松手位置，并自动与源便签连好线', !droppedNote.none && droppedNote.notes === 4 && droppedNote.links === 4 && droppedNote.groups === 4 && !!droppedNote.link && Math.abs(droppedNote.centerX - blankDrop.x) <= 4 && Math.abs(droppedNote.anchorY - blankDrop.y) <= 5 && droppedNote.toast === '已贴到工作页并连好线', JSON.stringify({ blankDrop, droppedNote }));
  const gearOnWork = JSON.parse(await ev(`(() => { const b = document.getElementById('workSettings'); const r = b.getBoundingClientRect(); const cs = getComputedStyle(b); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return JSON.stringify({ visible: cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0, position: cs.position, top: Math.round(r.top), rightGap: Math.round(window.innerWidth - r.right), onTop: hit === b || b.contains(hit) }); })()`));
  check('工作页上设置齿轮仍固定右上角且可点击', gearOnWork.visible && gearOnWork.position === 'fixed' && gearOnWork.top <= 40 && gearOnWork.rightGap >= 0 && gearOnWork.rightGap <= 40 && gearOnWork.onTop, JSON.stringify(gearOnWork));
  await ev(`document.getElementById('workSettings').focus(); document.getElementById('workSettings').click()`);
  await sleep(200);
  check('工作页点齿轮也能打开设置弹窗', await ev(`!document.getElementById('settingsMask').classList.contains('hidden')`) === true);
  await key('Escape');
  await sleep(150);

  /* ---- 本地同步文件夹：绑定 JSON → 自动写入 → 读取外部改动并合并 → 重新授权 → 解绑 ---- */
  {
    const syncInit = JSON.parse(await ev(`(() => { const b = document.getElementById('btnWorkFileSync'); const s = document.getElementById('workSyncStatus'); return JSON.stringify({ exists: !!b, label: b ? b.textContent.trim() : '', status: s ? s.textContent : '', state: s ? s.dataset.state : '' }); })()`));
    check('工作页有本地文件同步入口，初始未绑定', syncInit.exists && syncInit.label === '同步' && syncInit.status === '未绑定' && syncInit.state === 'unbound', JSON.stringify(syncInit));
    await ev(`document.getElementById('btnWorkFileSync').click()`);
    await sleep(300);
    const bindMenu = JSON.parse(await ev(`JSON.stringify({ visible: !document.getElementById('ctxMenu').classList.contains('hidden'), items: [...document.querySelectorAll('#ctxMenu .ctx-item')].map(b => b.textContent) })`));
    check('未绑定时点同步先选绑定方式：已有文件 / 新建文件（菜单真实可见，不被点击冒泡立刻关掉）', bindMenu.visible && bindMenu.items.includes('选择已有同步文件…') && bindMenu.items.includes('新建同步文件…'), JSON.stringify(bindMenu));
    await ev(`(() => { const b = [...document.querySelectorAll('#ctxMenu .ctx-item')].find(x => x.textContent === '新建同步文件…'); if (b) b.click(); })()`);
    await sleep(1600);
    const bound = JSON.parse(await ev(`(() => { const s = document.getElementById('workSyncStatus'); const b = document.getElementById('btnWorkFileSync'); let parsed = null; try { parsed = JSON.parse(window.__syncFile.text); } catch (e) {} return JSON.stringify({ state: s.dataset.state, text: s.textContent, picker: window.__syncPickerCalls, saveCalls: window.__syncSavePickerCalls, openCalls: window.__syncOpenPickerCalls, lastPicker: window.__syncLastPicker, writes: window.__syncFile.writes, notes: parsed && parsed.board && parsed.board.notes ? parsed.board.notes.length : -1, links: parsed && parsed.board && parsed.board.links ? parsed.board.links.length : -1, kind: parsed && parsed.kind, contentOnly: !!(parsed && parsed.board && parsed.board.notes && parsed.board.notes.every(n => Object.keys(n).sort().join(',') === 'color,createdAt,id,text,updatedAt')), localNotes: JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board.notes.length, boundClass: b.classList.contains('is-bound') }); })()`));
    check('选「新建同步文件」走保存对话框，绑定成功并立即写入：同步文件为 work-board-content，便签只有内容字段（无位置/尺寸/层级/图钉），连线保留', bound.picker === 1 && bound.saveCalls === 1 && bound.openCalls === 0 && bound.lastPicker === 'save' && bound.writes >= 1 && bound.kind === 'work-board-content' && bound.contentOnly && bound.links === 4 && bound.notes === bound.localNotes && bound.localNotes === 4 && bound.state === 'synced' && /^已同步 \d\d:\d\d$/.test(bound.text) && bound.boundClass, JSON.stringify(bound));
    // 新建一张便签 → 防抖后自动写回文件
    await ev(`document.getElementById('btnAddWorkNote').click()`);
    await sleep(200);
    await ev(`(() => { document.getElementById('workNoteText').value = '自动同步的新便签'; document.getElementById('btnWorkNoteSave').click(); })()`);
    await sleep(1800);
    const autoSaved = JSON.parse(await ev(`(() => { const parsed = JSON.parse(window.__syncFile.text); return JSON.stringify({ writes: window.__syncFile.writes, fileNotes: parsed.board.notes.length, hasText: parsed.board.notes.some(n => n.text === '自动同步的新便签'), local: JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board.notes.length, kind: parsed.kind, contentOnly: parsed.board.notes.every(n => Object.keys(n).sort().join(',') === 'color,createdAt,id,text,updatedAt') }); })()`));
    check('本地新增便签后自动防抖写入同步文件（内容格式，不带布局）', autoSaved.writes >= 2 && autoSaved.kind === 'work-board-content' && autoSaved.contentOnly && autoSaved.fileNotes === 5 && autoSaved.local === 5 && autoSaved.hasText, JSON.stringify(autoSaved));
    // 模拟另一台电脑/NAS 同步客户端改写了文件：立即同步应拉取并合入本地
    await ev(`(() => { const obj = JSON.parse(window.__syncFile.text); obj.board.notes.push({ id: 'remote-sync-1', text: '来自另一台电脑的便签', color: 'mint', x: 0.3, y: 0.3, z: 8, w: 240, h: 140, pinned: false, createdAt: Date.now() - 5000, updatedAt: Date.now() + 1000 }); obj.board.nextZ = 9; window.__syncFile.text = JSON.stringify(obj); })()`);
    await ev(`document.getElementById('btnWorkFileSync').click()`);
    await sleep(350);
    const menu = JSON.parse(await ev(`JSON.stringify({ visible: !document.getElementById('ctxMenu').classList.contains('hidden'), items: [...document.querySelectorAll('#ctxMenu .ctx-item')].map(b => b.textContent) })`));
    check('已绑定时点同步按钮打开同步菜单', menu.visible && menu.items.includes('立即同步') && menu.items.includes('更换同步文件') && menu.items.includes('解除绑定'), JSON.stringify(menu));
    await ev(`(() => { const b = [...document.querySelectorAll('#ctxMenu .ctx-item')].find(x => x.textContent === '立即同步'); if (b) b.click(); })()`);
    await sleep(1600);
    const pulled = JSON.parse(await ev(`(() => { const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; const parsed = JSON.parse(window.__syncFile.text); const s = document.getElementById('workSyncStatus'); const rn = raw.notes.find(n => n.id === 'remote-sync-1'); return JSON.stringify({ localNotes: raw.notes.length, hasRemote: raw.notes.some(n => n.text === '来自另一台电脑的便签'), hasLocal: raw.notes.some(n => n.text === '自动同步的新便签'), fileHasBoth: parsed.board.notes.some(n => n.text === '来自另一台电脑的便签') && parsed.board.notes.some(n => n.text === '自动同步的新便签'), domHasRemote: [...document.querySelectorAll('#workNoteLayer .note')].some(n => n.textContent.includes('来自另一台电脑的便签')), remotePos: rn ? { x: rn.x, y: rn.y, w: rn.w, h: rn.h } : null, state: s.dataset.state, text: s.textContent }); })()`));
    check('外部修改同步文件后点「立即同步」：远端新增便签合并进本地并显示，两边都不丢', pulled.localNotes === 6 && pulled.hasRemote && pulled.hasLocal && pulled.fileHasBoth && pulled.domHasRemote && pulled.state === 'synced', JSON.stringify(pulled));
    check('远端新增便签附带的旧布局不被采用：本机按默认尺寸自动找空位摆放', !!pulled.remotePos && pulled.remotePos.w === 240 && pulled.remotePos.h === 0 && pulled.remotePos.x >= 0 && pulled.remotePos.x <= 1 && pulled.remotePos.y >= 0 && pulled.remotePos.y <= 1 && !(Math.abs(pulled.remotePos.x - 0.3) < 1e-9 && Math.abs(pulled.remotePos.y - 0.3) < 1e-9), JSON.stringify(pulled.remotePos));
    // ① 模拟另一台电脑改同一张便签的正文（并附带不同位置/尺寸）：同步后本机正文更新，布局仍是本机的
    const beforeRemoteEdit = JSON.parse(await ev(`(() => { const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; const target = raw.notes.find(n => n.text === '自动同步的新便签'); const snap = {}; raw.notes.forEach(n => { snap[n.id] = { x: n.x, y: n.y, w: n.w, h: n.h, z: n.z, pinned: n.pinned }; }); return JSON.stringify({ id: target.id, updatedAt: target.updatedAt, snap }); })()`));
    await ev(`(() => { const obj = JSON.parse(window.__syncFile.text); const id = ${JSON.stringify(beforeRemoteEdit.id)}; const n = obj.board.notes.find(n => n.id === id); n.text = '远端改过的正文'; n.updatedAt = Date.now() + 60000; n.x = 0.99; n.y = 0.99; n.w = 500; n.h = 300; n.z = 77; n.pinned = true; window.__syncFile.text = JSON.stringify(obj); })()`);
    await ev(`document.getElementById('btnWorkFileSync').click()`);
    await sleep(300);
    await ev(`(() => { const b = [...document.querySelectorAll('#ctxMenu .ctx-item')].find(x => x.textContent === '立即同步'); if (b) b.click(); })()`);
    await sleep(1600);
    const afterRemoteEdit = JSON.parse(await ev(`(() => { const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; const n = raw.notes.find(n => n.id === ${JSON.stringify(beforeRemoteEdit.id)}); const el = document.querySelector('#workNoteLayer .note[data-id="' + n.id + '"]'); return JSON.stringify({ text: n.text, domText: el && el.querySelector('.note-body').textContent, updatedAt: n.updatedAt, x: n.x, y: n.y, w: n.w, h: n.h, z: n.z, pinned: n.pinned }); })()`));
    const snap0 = beforeRemoteEdit.snap[beforeRemoteEdit.id];
    check('远端改同一张便签的正文（附带不同位置/尺寸/图钉）后同步：正文更新，本机位置/尺寸/层级/图钉原封不动', afterRemoteEdit.text === '远端改过的正文' && afterRemoteEdit.domText === '远端改过的正文' && afterRemoteEdit.updatedAt > beforeRemoteEdit.updatedAt && afterRemoteEdit.x === snap0.x && afterRemoteEdit.y === snap0.y && afterRemoteEdit.w === snap0.w && afterRemoteEdit.h === snap0.h && afterRemoteEdit.z === snap0.z && afterRemoteEdit.pinned === snap0.pinned, JSON.stringify({ before: snap0, after: afterRemoteEdit }));
    // ② 模拟另一台电脑只挪位置（正文完全相同）：本机布局不变，同步文件也不被改写
    const writesBeforeLayout = await ev(`window.__syncFile.writes`);
    const localBeforeLayout = JSON.parse(await ev(`localStorage.getItem('omo_stub_local') || '{}'`)).omo_work_board;
    await ev(`(() => { const obj = JSON.parse(window.__syncFile.text); obj.board.notes.forEach(n => { n.x = 0.5; n.y = 0.5; n.w = 400; n.h = 120; n.z = 99; n.pinned = true; }); window.__syncFile.text = JSON.stringify(obj); })()`);
    await ev(`document.getElementById('btnWorkFileSync').click()`);
    await sleep(300);
    await ev(`(() => { const b = [...document.querySelectorAll('#ctxMenu .ctx-item')].find(x => x.textContent === '立即同步'); if (b) b.click(); })()`);
    await sleep(1400);
    const afterLayoutOnly = JSON.parse(await ev(`(() => { const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; return JSON.stringify({ layout: raw.notes.map(n => ({ id: n.id, x: n.x, y: n.y, w: n.w, h: n.h, z: n.z, pinned: n.pinned })), writes: window.__syncFile.writes, state: document.getElementById('workSyncStatus').dataset.state }); })()`));
    const layoutSame = localBeforeLayout.notes.every(n => { const cur = afterLayoutOnly.layout.find(x => x.id === n.id); return cur && cur.x === n.x && cur.y === n.y && cur.w === n.w && cur.h === n.h && cur.z === n.z && cur.pinned === n.pinned; });
    check('远端只改了位置/尺寸（内容没变）时同步：本机布局完全不动，也不会改写同步文件', layoutSame && afterLayoutOnly.layout.length === localBeforeLayout.notes.length && afterLayoutOnly.writes === writesBeforeLayout && afterLayoutOnly.state === 'synced', JSON.stringify({ layoutSame, writesBefore: writesBeforeLayout, writesAfter: afterLayoutOnly.writes }));
    // ③ 本机挪动便签：位置变了但内容时间戳不变，同步文件也不因布局变化被改写
    const moveBefore = JSON.parse(await ev(`(() => { const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; const target = raw.notes.filter(n => !n.pinned).sort((a, b) => (b.z || 0) - (a.z || 0))[0]; const el = document.querySelector('#workNoteLayer .note[data-id="' + target.id + '"]'); if (el) el.focus(); return JSON.stringify({ id: target.id, x: target.x, updatedAt: target.updatedAt, pinned: target.pinned, z: target.z, focused: document.activeElement === el, writes: window.__syncFile.writes }); })()`));
    await sleep(350);
    await ev(`(() => { const el = document.querySelector('#workNoteLayer .note[data-id="${moveBefore.id}"]'); if (el) el.focus(); })()`);
    await sleep(80);
    await key('ArrowRight');
    await sleep(1700);
    const movedLocal = JSON.parse(await ev(`(() => { const raw = JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_work_board; const n = raw.notes.find(n => n.id === ${JSON.stringify(moveBefore.id)}); return JSON.stringify({ x: n.x, updatedAt: n.updatedAt, writes: window.__syncFile.writes, state: document.getElementById('workSyncStatus').dataset.state }); })()`));
    check('本机挪动便签不改 updatedAt，也不会把布局写进同步文件', movedLocal.x !== moveBefore.x && movedLocal.updatedAt === moveBefore.updatedAt && movedLocal.writes === moveBefore.writes && movedLocal.state === 'synced', JSON.stringify({ moveBefore, movedLocal }));
    // 更换同步文件：选「已有文件」走打开对话框（不弹保存的覆盖确认）；打开句柄只有读权限，绑定时要当场申请读写
    await ev(`document.getElementById('btnWorkFileSync').click()`);
    await sleep(300);
    await ev(`(() => { const b = [...document.querySelectorAll('#ctxMenu .ctx-item')].find(x => x.textContent === '更换同步文件'); if (b) b.click(); })()`);
    await sleep(300);
    const rebindMenu = JSON.parse(await ev(`JSON.stringify({ visible: !document.getElementById('ctxMenu').classList.contains('hidden'), items: [...document.querySelectorAll('#ctxMenu .ctx-item')].map(b => b.textContent) })`));
    await ev(`(() => { const b = [...document.querySelectorAll('#ctxMenu .ctx-item')].find(x => x.textContent === '选择已有同步文件…'); if (b) b.click(); })()`);
    await sleep(1400);
    const rebound = JSON.parse(await ev(`(() => { const s = document.getElementById('workSyncStatus'); const b = document.getElementById('btnWorkFileSync'); return JSON.stringify({ state: s.dataset.state, text: s.textContent, openCalls: window.__syncOpenPickerCalls, saveCalls: window.__syncSavePickerCalls, perm: window.__syncPermission, lastPicker: window.__syncLastPicker, boundClass: b.classList.contains('is-bound') }); })()`));
    check('「更换同步文件」→「选择已有同步文件」走打开对话框（无覆盖确认），当场取得读写权限并同步成功', rebindMenu.visible && rebindMenu.items.includes('选择已有同步文件…') && rebindMenu.items.includes('新建同步文件…') && rebound.openCalls === 1 && rebound.saveCalls === 1 && rebound.perm === 'granted' && rebound.lastPicker === 'open' && rebound.boundClass && rebound.state === 'synced' && /^已同步 \d\d:\d\d$/.test(rebound.text), JSON.stringify(rebound));
    // 权限过期（浏览器重启后常见）：点按钮重新请求授权并自动同步
    await ev(`window.__syncPermission = 'prompt'`);
    await ev(`document.getElementById('btnWorkFileSync').click()`);
    await sleep(900);
    const rePerm = JSON.parse(await ev(`JSON.stringify({ perm: window.__syncPermission, state: document.getElementById('workSyncStatus').dataset.state, menuHidden: document.getElementById('ctxMenu').classList.contains('hidden') })`));
    check('文件权限需重新确认时：点同步请求授权并自动继续同步（不弹菜单）', rePerm.perm === 'granted' && rePerm.state === 'synced' && rePerm.menuHidden, JSON.stringify(rePerm));
    // 解除绑定
    await ev(`document.getElementById('btnWorkFileSync').click()`);
    await sleep(350);
    await ev(`(() => { const b = [...document.querySelectorAll('#ctxMenu .ctx-item')].find(x => x.textContent === '解除绑定'); if (b) b.click(); })()`);
    await sleep(400);
    const unbound = JSON.parse(await ev(`JSON.stringify({ state: document.getElementById('workSyncStatus').dataset.state, text: document.getElementById('workSyncStatus').textContent, boundClass: document.getElementById('btnWorkFileSync').classList.contains('is-bound') })`));
    check('解除绑定后状态回到未绑定，不再自动写文件', unbound.state === 'unbound' && unbound.text === '未绑定' && !unbound.boundClass, JSON.stringify(unbound));
  }

  /* ---- 第三页「收藏页」：收藏夹管理栏搬到这里，只显示收藏夹（无工具侧栏） ---- */
  await ev(`document.querySelector('#pageNav button[data-target="pageFavs"]').click()`);
  await sleep(900);
  const onFavs = JSON.parse(await ev(`(() => { const p = document.getElementById('pageFavs'); const list = document.getElementById('bookmarkList'); const pr = p.getBoundingClientRect(); const lr = list.getBoundingClientRect(); const main = p.querySelector('.favs-main'); const mr = main.getBoundingClientRect(); const side = p.querySelector('.favs-sidebar'); const sr = side.getBoundingClientRect(); const fh = p.querySelector('.ft-head').getBoundingClientRect(); const lh = p.querySelector('.favs-main .list-head').getBoundingClientRect(); return JSON.stringify({ y: window.scrollY, favsTop: p.offsetTop, activeDot: [...document.querySelectorAll('#pageNav button')].filter(b => b.classList.contains('active')).map(b => b.getAttribute('aria-label'))[0], hasList: p.contains(list), title: document.getElementById('favsTitle').textContent, tools: p.querySelectorAll('.tool-list').length, listVisible: lr.height > 0, mainInView: mr.left >= 0 && mr.right <= window.innerWidth, mainWidth: Math.round(mr.width), hasSidebar: !!side, hasTree: !!document.getElementById('folderTree'), sideW: Math.round(sr.width), sideRight: Math.round(sr.right), mainLeft: Math.round(mr.left), sideTop: Math.round(sr.top), mainTop: Math.round(mr.top), ftHeadH: Math.round(fh.height), listHeadH: Math.round(lh.height), treeRows: document.querySelectorAll('#folderTree .ft-row').length, activeTree: (document.querySelector('#folderTree .ft-row.is-active .ft-name') || {}).textContent || '' }); })()`));
  check('第三页收藏页仿 Edge：左侧文件夹总览 + 右侧收藏夹内容两栏并排，上缘与表头同高对齐、无工具侧栏', Math.abs(onFavs.y - onFavs.favsTop) <= 2 && onFavs.activeDot === '收藏页' && onFavs.hasList && onFavs.title === '全部收藏' && onFavs.tools === 0 && onFavs.listVisible && onFavs.mainInView && onFavs.mainWidth > 600 && onFavs.hasSidebar && onFavs.hasTree && onFavs.sideW === 232 && onFavs.sideRight <= onFavs.mainLeft && Math.abs(onFavs.sideTop - onFavs.mainTop) <= 1 && onFavs.ftHeadH === 52 && onFavs.listHeadH === 52 && onFavs.treeRows >= 4 && onFavs.activeTree === '全部收藏', JSON.stringify(onFavs));
  const gearOnFavs = JSON.parse(await ev(`(() => { const b = document.getElementById('workSettings'); const r = b.getBoundingClientRect(); const cs = getComputedStyle(b); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return JSON.stringify({ visible: cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0, position: cs.position, top: Math.round(r.top), rightGap: Math.round(window.innerWidth - r.right), onTop: hit === b || b.contains(hit) }); })()`));
  check('收藏页上设置齿轮仍固定右上角且可点击', gearOnFavs.visible && gearOnFavs.position === 'fixed' && gearOnFavs.top <= 40 && gearOnFavs.rightGap >= 0 && gearOnFavs.rightGap <= 40 && gearOnFavs.onTop, JSON.stringify(gearOnFavs));
  await ev(`document.getElementById('workSettings').focus(); document.getElementById('workSettings').click()`);
  await sleep(200);
  check('收藏页点齿轮也能打开设置弹窗', await ev(`!document.getElementById('settingsMask').classList.contains('hidden')`) === true);
  await key('Escape');
  await sleep(150);
  // 收藏列表里滚滚轮：列表自己滚（或滚到头停住），不翻页
  {
    const lr = JSON.parse(await ev(`(() => { const r = document.getElementById('bookmarkList').getBoundingClientRect(); return JSON.stringify({ x: r.left + r.width / 2, y: r.top + Math.min(120, r.height / 2) }); })()`));
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: lr.x, y: lr.y, deltaX: 0, deltaY: 400, modifiers: 0 });
    await sleep(700);
    const afterWheel = JSON.parse(await ev(`JSON.stringify({ y: window.scrollY, favsTop: document.getElementById('pageFavs').offsetTop, jumping: document.documentElement.classList.contains('js-jump'), activeDot: [...document.querySelectorAll('#pageNav button')].filter(b => b.classList.contains('active')).map(b => b.getAttribute('aria-label'))[0] })`));
    check('收藏页列表内滚轮不翻页', Math.abs(afterWheel.y - afterWheel.favsTop) <= 2 && !afterWheel.jumping && afterWheel.activeDot === '收藏页', JSON.stringify(afterWheel));
  }

  /* ---- roving 键盘导航 ---- */
  const nav = await ev(`(() => {
    const items = () => [...document.querySelectorAll('#bookmarkList .bm-section-head, #bookmarkList .bm-row, #bookmarkList .bm-folder-row')].filter(r => r.offsetParent !== null);
    const first = document.querySelector('#bookmarkList .bm-row[data-id="b1"]');
    first.focus();
    return { items: items().map(r => r.dataset.id) };
  })()`);
  await key('ArrowDown');
  let cur = await ev(`document.activeElement && document.activeElement.dataset && document.activeElement.dataset.id`);
  const nextId = nav.items[nav.items.indexOf('b1') + 1];
  check('↓ 移动焦点到下一个可见行并保持唯一停靠点', cur === nextId && await ev(`[...document.querySelectorAll('#bookmarkList .bm-row, #bookmarkList .bm-folder-row, #bookmarkList .bm-section-head')].filter(r => r.tabIndex === 0).length === 1`), String(cur));
  // 文件夹行 ←/→ 收起/展开
  await ev(`document.querySelector('#bookmarkList .bm-folder-row[data-id="f1"]').focus()`);
  await key('ArrowRight');
  let folderOpen = await ev(`document.querySelector('#bookmarkList .bm-folder-row[data-id="f1"]').getAttribute('aria-expanded')`);
  check('→ 展开文件夹', folderOpen === 'true', String(folderOpen));
  await key('ArrowDown');
  cur = await ev(`document.activeElement && document.activeElement.dataset && document.activeElement.dataset.id`);
  check('展开后 ↓ 可进入子书签', cur === 'b2', String(cur));
  await ev(`document.querySelector('#bookmarkList .bm-folder-row[data-id="f1"]').focus()`);
  await key('ArrowLeft');
  folderOpen = await ev(`document.querySelector('#bookmarkList .bm-folder-row[data-id="f1"]').getAttribute('aria-expanded')`);
  check('← 收起文件夹', folderOpen === 'false', String(folderOpen));
  const btnTab = await ev(`(() => { const row = document.querySelector('#bookmarkList .bm-row[data-id="b1"]'); row.focus(); return [...row.querySelectorAll('.icon-btn')].map(b => b.tabIndex); })()`);
  check('当前行内按钮可 Tab，其余行按钮退出 Tab 序列', btnTab.length >= 2 && btnTab.every(v => v === 0) && await ev(`[...document.querySelectorAll('#bookmarkList .bm-row:not(:focus-within) .bm-actions .icon-btn')].every(b => b.tabIndex === -1)`), JSON.stringify(btnTab));

  /* ---- 搜索命令面板 + noopener ---- */
  await ev(`(() => { const i = document.getElementById('search'); i.focus(); i.value = 'react'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(200);
  const search = JSON.parse(await ev(`JSON.stringify({
    open: !document.getElementById('searchPanel').classList.contains('hidden'),
    rows: document.querySelectorAll('#searchResults .search-row').length,
    active: document.querySelectorAll('#searchResults .search-row.active').length
  })`));
  check('输入关键词弹出本地搜索面板并有高亮行', search.open && search.rows > 0 && search.active === 1, JSON.stringify(search));
  const searchFonts = JSON.parse(await ev(`JSON.stringify({ result: getComputedStyle(document.querySelector('#searchResults .search-row .search-title')).fontFamily, footer: getComputedStyle(document.querySelector('#searchFooter .search-row')).fontFamily })`));
  check('搜索结果条目用系统字体，底部必应动作行用 Sarasa UI SC', !/Sarasa UI SC/.test(searchFonts.result) && /Sarasa UI SC/.test(searchFonts.footer), JSON.stringify(searchFonts));
  await key('Escape');
  check('Esc 关闭搜索面板', await ev(`document.getElementById('searchPanel').classList.contains('hidden')`));
  await ev(`(() => { const i = document.getElementById('search'); i.focus(); i.value = 'g react hooks'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(200);
  await key('Enter');
  let opened = JSON.parse(await ev(`JSON.stringify(window.__opened)`));
  check('搜索固定用必应：g 前缀原样作为关键词且带 noopener', opened.length === 1 && opened[0][0] === 'https://www.bing.com/search?q=g%20react%20hooks' && opened[0][2] === 'noopener', JSON.stringify(opened.slice(-1)));
  await ev(`(() => { const i = document.getElementById('search'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await ev(`window.__setSync({ searchBookmarks: false })`);
  await sleep(300);
  await ev(`(() => { const i = document.getElementById('search'); i.focus(); i.value = 'react'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(200);
  const searchOff = JSON.parse(await ev(`JSON.stringify({ open: !document.getElementById('searchPanel').classList.contains('hidden'), rows: document.querySelectorAll('#searchResults .search-row').length, footer: document.querySelectorAll('#searchFooter .search-row').length, footerText: (document.querySelector('#searchFooter .search-row .search-title') || {}).textContent || '' })`));
  check('关闭「搜索时显示收藏内容」后不出现本地收藏候选，只保留必应搜索行', searchOff.open && searchOff.rows === 0 && searchOff.footer === 1 && /用 必应 搜索/.test(searchOff.footerText), JSON.stringify(searchOff));
  await key('Enter');
  opened = JSON.parse(await ev(`JSON.stringify(window.__opened)`));
  check('关闭后回车直接走必应搜索且带 noopener', opened.length === 2 && opened[1][0] === 'https://www.bing.com/search?q=react' && opened[1][2] === 'noopener', JSON.stringify(opened.slice(-1)));
  await ev(`(() => { const i = document.getElementById('search'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await ev(`window.__setSync({ searchBookmarks: true })`);
  await sleep(300);

  /* ---- 弹窗 / 菜单无障碍 ---- */
  await ev(`(() => { const r = document.querySelector('#bookmarkList .bm-row[data-id="b1"]'); r.focus(); })()`);
  await sleep(150);
  await key('F2');
  let modal = JSON.parse(await ev(`JSON.stringify({
    open: !document.getElementById('modalMask').classList.contains('hidden'),
    role: document.getElementById('modalMask').querySelector('.modal').getAttribute('role'),
    aria: document.getElementById('modalMask').querySelector('.modal').getAttribute('aria-modal'),
    active: document.activeElement && document.activeElement.id
  })`));
  check('F2 打开编辑弹窗，具备 dialog 语义且焦点进入输入框', modal.open && modal.role === 'dialog' && modal.aria === 'true' && modal.active === 'fldTitle', JSON.stringify(modal));
  const modalFonts = JSON.parse(await ev(`JSON.stringify({ title: getComputedStyle(document.getElementById('modalTitle')).fontFamily, input: getComputedStyle(document.getElementById('fldTitle')).fontFamily })`));
  check('书签编辑弹窗：标题用 Sarasa UI SC，书名/网址输入值用系统字体', /Sarasa UI SC/.test(modalFonts.title) && !/Sarasa UI SC/.test(modalFonts.input), JSON.stringify(modalFonts));
  await ev(`(() => { const m = document.querySelector('#modalMask .modal'); const first = m.querySelector('#fldTitle'); first.focus(); })()`);
  const focusableCount = await ev(`[...document.querySelectorAll('#modalMask input, #modalMask select, #modalMask button')].filter(e => !e.disabled && e.offsetParent !== null).length`);
  for (let i = 0; i < focusableCount; i++) await key('Tab');
  const focusAfterTabs = await ev(`document.activeElement && document.activeElement.id`);
  check(`Tab 在弹窗内循环（${focusableCount} 个可聚焦控件走一圈回到标题输入框）`, focusAfterTabs === 'fldTitle', String(focusAfterTabs));
  await key('Escape');
  modal = JSON.parse(await ev(`JSON.stringify({ open: !document.getElementById('modalMask').classList.contains('hidden'), active: document.activeElement && document.activeElement.dataset && document.activeElement.dataset.id })`));
  check('Esc 关闭弹窗并把焦点归还给原行', !modal.open && modal.active === 'b1', JSON.stringify(modal));

  await ev(`(() => { document.querySelector('#bookmarkList .bm-row[data-id="b1"]').focus(); })()`);
  await sleep(150);
  await key('F10', 8);
  let menu = JSON.parse(await ev(`JSON.stringify({
    open: !document.getElementById('ctxMenu').classList.contains('hidden'),
    role: document.getElementById('ctxMenu').getAttribute('role'),
    activeIn: document.getElementById('ctxMenu').contains(document.activeElement)
  })`));
  check('Shift+F10 打开右键菜单且焦点进第一项', menu.open && menu.role === 'menu' && menu.activeIn, JSON.stringify(menu));
  const firstItem = await ev(`document.activeElement.textContent.trim()`);
  await key('ArrowDown');
  const secondItem = await ev(`document.activeElement.textContent.trim()`);
  check('菜单 ↓ 移动焦点', firstItem !== secondItem, `${firstItem} → ${secondItem}`);
  await key('Enter');
  opened = JSON.parse(await ev(`JSON.stringify(window.__opened)`));
  check('菜单 Enter 执行「在新标签页打开」且带 noopener', opened.length === 3 && opened[2][0] === 'https://react.dev/' && opened[2][2] === 'noopener', JSON.stringify(opened.slice(-1)));
  check('执行后菜单收起', await ev(`document.getElementById('ctxMenu').classList.contains('hidden')`));

  /* ---- 多选：Ctrl / Shift 点击 ---- */
  const clickRow = async (id, modifiers) => {
    const rect = JSON.parse(await ev(`(() => { const r = document.querySelector('#bookmarkList .bm-row[data-id="${id}"]').getBoundingClientRect(); return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); })()`));
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x: rect.x, y: rect.y, button: 'left', clickCount: 1, modifiers });
    }
    await sleep(150);
  };
  await clickRow('b1', 2);   // Ctrl
  let multi = JSON.parse(await ev(`JSON.stringify({ body: document.body.classList.contains('multi-mode'), bar: !document.getElementById('multiBar').classList.contains('hidden'), selected: document.querySelectorAll('#bookmarkList .multi-selected').length })`));
  check('Ctrl+点击进入多选并选中该行', multi.body && multi.bar && multi.selected === 1, JSON.stringify(multi));
  await clickRow('b3', 8);   // Shift
  multi = JSON.parse(await ev(`JSON.stringify({ selected: document.querySelectorAll('#bookmarkList .multi-selected').length })`));
  check('Shift+点击按范围多选', multi.selected >= 2, JSON.stringify(multi));
  await key('Escape');
  check('Esc 退出多选模式', await ev(`!document.body.classList.contains('multi-mode') && !document.querySelector('#bookmarkList .multi-selected')`));
  await clickRow('b1', 0);
  opened = JSON.parse(await ev(`JSON.stringify(window.__opened)`));
  check('普通点击书签在新标签打开且带 noopener', opened.length === 4 && opened[3][0] === 'https://react.dev/' && opened[3][2] === 'noopener', JSON.stringify(opened.slice(-1)));

  /* ---- 保存后不重复重绘（getTree 计数）---- */
  await ev(`(() => { document.querySelector('#bookmarkList .bm-row[data-id="b1"]').focus(); })()`);
  await sleep(120);
  await key('F2');
  await ev(`document.getElementById('fldTitle').value = 'React 文档（改）'`);
  const beforeCalls = await ev(`window.__treeCalls`);
  await key('Enter');
  await sleep(950);
  let calls = await ev(`window.__treeCalls`);
  check('保存后只重绘一次（忽略自身触发的防抖刷新）', calls - beforeCalls === 1 && await ev(`document.getElementById('modalMask').classList.contains('hidden')`), JSON.stringify({ before: beforeCalls, after: calls }));
  await ev(`window.__fire('changed', 'b1', { title: '外部改动' })`);
  await sleep(800);
  calls = await ev(`window.__treeCalls`);
  check('外部书签变化仍会自动刷新', calls - beforeCalls === 2, JSON.stringify({ before: beforeCalls, after: calls }));

  /* ---- favicon 隐私：默认零第三方请求 → 占位；开启后才请求 CDN ---- */
  const cdnReqs = () => requests.filter(u => u.includes('cravatar.cn') || u.includes('icon.horse'));
  const cdnBaseline = cdnReqs().length;   // 以当前为基线（前面设置弹窗测试曾开启过在线图标）
  let placeholders = await ev(`document.querySelectorAll('#bookmarkList .bm-ico-fallback').length`);
  const imgRows = await ev(`document.querySelectorAll('#bookmarkList .bm-row').length`);
  check('默认不向第三方 CDN 发 favicon 请求，本地失败显示首字母占位', cdnReqs().length === cdnBaseline && placeholders >= imgRows - 1, JSON.stringify({ baseline: cdnBaseline, cdnCount: cdnReqs().length, placeholders, imgRows }));
  await ev(`window.__setSync({ faviconCdn: true })`);
  await sleep(900);
  const cdnAfterOn = cdnReqs().length;
  check('开启在线图标补全后才请求 CDN（仅携带域名）', cdnAfterOn > cdnBaseline && cdnReqs().slice(cdnBaseline).some(u => u.includes('react.dev') || u.includes('four.example')), JSON.stringify({ baseline: cdnBaseline, cdnCount: cdnAfterOn, sample: cdnReqs().slice(-2) }));
  await ev(`window.__setSync({ faviconCdn: false })`);
  await sleep(900);
  const afterOff = cdnReqs().length;
  await sleep(400);
  check('关闭后不再新增 CDN 请求并恢复本地占位', cdnReqs().length === afterOff && await ev(`document.querySelectorAll('#bookmarkList .bm-ico-fallback').length`) > 0, JSON.stringify({ before: afterOff, after: cdnReqs().length }));

  /* ---- 收藏页左侧文件夹总览：选中文件夹只展示该文件夹内容、平铺限范围、新建默认落入当前文件夹 ---- */
  {
    await ev(`document.querySelector('#folderTree .ft-row[data-id="f1"] .ft-label').click()`);
    await sleep(400);
    const scoped = JSON.parse(await ev(`JSON.stringify({ title: document.getElementById('favsTitle').textContent, active: document.querySelector('#folderTree .ft-row.is-active .ft-name').textContent, sections: [...document.querySelectorAll('#bookmarkList .bm-section')].map(s => s.dataset.id), heads: [...document.querySelectorAll('#bookmarkList .bm-section-head .name')].map(n => n.textContent), rows: [...document.querySelectorAll('#bookmarkList .bm-row .bm-title')].map(n => n.textContent), visibleRows: [...document.querySelectorAll('#bookmarkList .bm-row')].filter(r => r.offsetParent !== null).map(r => r.dataset.id), expanded: document.querySelector('#bookmarkList .bm-section-head').getAttribute('aria-expanded') })`));
    check('点左侧文件夹：右侧只显示该文件夹子树并强制展开，标题与高亮同步', scoped.title === '资料夹' && scoped.active === '资料夹' && scoped.sections.length === 1 && scoped.sections[0] === 'f1' && scoped.heads.join(',') === '资料夹' && scoped.rows.join(',') === 'Inner' && scoped.visibleRows.join(',') === 'b2' && scoped.expanded === 'true', JSON.stringify(scoped));
    await ev(`document.querySelector('#folderTree .ft-row[data-id="1"] .ft-label').click()`);
    await sleep(400);
    const rootView = JSON.parse(await ev(`JSON.stringify({ title: document.getElementById('favsTitle').textContent, rows: [...document.querySelectorAll('#bookmarkList .bm-row')].filter(r => r.offsetParent !== null).map(r => r.dataset.id), folders: [...document.querySelectorAll('#bookmarkList .bm-folder-row')].filter(r => r.offsetParent !== null).map(r => r.dataset.id) })`));
    check('点「书签栏」只显示其直接子项（书签 + 子文件夹）', rootView.title === '书签栏' && rootView.rows.join(',') === 'b1,b3' && rootView.folders.join(',') === 'f1', JSON.stringify(rootView));
    await ev(`document.getElementById('btnView').click()`);
    await sleep(400);
    const flatScoped = JSON.parse(await ev(`JSON.stringify({ flat: document.getElementById('btnView').textContent, rows: [...document.querySelectorAll('#bookmarkList .bm-row')].map(r => r.dataset.id) })`));
    check('平铺视图限定在当前文件夹范围（书签栏 → b1/b2/b3）', flatScoped.flat === '平铺' && flatScoped.rows.join(',') === 'b1,b2,b3', JSON.stringify(flatScoped));
    await ev(`document.getElementById('btnView').click()`);
    await sleep(400);
    await ev(`document.getElementById('btnNew').click()`);
    await sleep(250);
    const newParent = JSON.parse(await ev(`JSON.stringify({ open: !document.getElementById('modalMask').classList.contains('hidden'), parent: document.getElementById('fldParent').value })`));
    check('在选中文件夹里点「新建文件夹」默认位置就是该文件夹', newParent.open && newParent.parent === '1', JSON.stringify(newParent));
    await ev(`document.getElementById('btnCancel').click()`);
    await sleep(200);
    await ev(`document.querySelector('#folderTree .ft-row[data-id="__all__"] .ft-label').click()`);
    await sleep(400);
    const allBack = JSON.parse(await ev(`JSON.stringify({ title: document.getElementById('favsTitle').textContent, sections: [...document.querySelectorAll('#bookmarkList .bm-section')].map(s => s.dataset.id), active: document.querySelector('#folderTree .ft-row.is-active .ft-name').textContent })`));
    check('点「全部收藏」恢复跨分组完整视图', allBack.title === '全部收藏' && allBack.sections.join(',') === '1,2' && allBack.active === '全部收藏', JSON.stringify(allBack));
    {
      const tr = JSON.parse(await ev(`(() => { const r = document.getElementById('folderTree').getBoundingClientRect(); return JSON.stringify({ x: r.left + r.width / 2, y: r.top + Math.min(60, r.height / 2) }); })()`));
      const beforeTreeWheel = await ev(`window.scrollY`);
      await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: tr.x, y: tr.y, deltaX: 0, deltaY: 400, modifiers: 0 });
      await sleep(700);
      const afterTreeWheel = JSON.parse(await ev(`JSON.stringify({ y: window.scrollY, activeDot: [...document.querySelectorAll('#pageNav button')].filter(b => b.classList.contains('active')).map(b => b.getAttribute('aria-label'))[0] })`));
      check('左侧文件夹栏内滚轮不翻页', Math.abs(afterTreeWheel.y - beforeTreeWheel) <= 2 && afterTreeWheel.activeDot === '收藏页', JSON.stringify({ beforeTreeWheel, after: afterTreeWheel }));
    }
    // 拖放：把右侧书签行拖到左侧文件夹总览的文件夹上 → 移入该文件夹
    const dragMid = JSON.parse(await ev(`(() => { const dt = new DataTransfer(); window.__dragDt = dt; const src = document.querySelector('#bookmarkList .bm-row[data-id="b1"]'); src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt })); const target = document.querySelector('#folderTree .ft-row[data-id="f1"]'); const overAllowed = target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt })); return JSON.stringify({ overAllowed: overAllowed, highlight: target.classList.contains('drag-over'), dragging: src.classList.contains('dragging') }); })()`));
    check('把书签拖到左侧文件夹上：拖动中半透明、目标文件夹高亮虚线并允许放置', dragMid.overAllowed === false && dragMid.highlight === true && dragMid.dragging === true, JSON.stringify(dragMid));
    await ev(`(() => { const target = document.querySelector('#folderTree .ft-row[data-id="f1"]'); target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: window.__dragDt })); })()`);
    await sleep(900);
    const draggedInto = JSON.parse(await ev(`JSON.stringify({ parentId: (document.querySelector('#bookmarkList .bm-row[data-id="b1"]') || {}).dataset ? document.querySelector('#bookmarkList .bm-row[data-id="b1"]').dataset.parentId : '', f1Count: (document.querySelector('#folderTree .ft-row[data-id="f1"] .ft-count') || {}).textContent || '', dragOverLeft: document.querySelectorAll('.drag-over').length })`));
    check('书签成功移入左侧文件夹（父级变为该文件夹，左侧计数同步，拖放高亮清除）', draggedInto.parentId === 'f1' && draggedInto.f1Count === '2' && draggedInto.dragOverLeft === 0, JSON.stringify(draggedInto));
    await ev(`chrome.bookmarks.move('b1', { parentId: '1', index: 0 })`);
    await sleep(900);
    const dragRestored = JSON.parse(await ev(`JSON.stringify({ parentId: (document.querySelector('#bookmarkList .bm-row[data-id="b1"]') || {}).dataset ? document.querySelector('#bookmarkList .bm-row[data-id="b1"]').dataset.parentId : '' })`));
    check('恢复测试夹具：b1 移回书签栏', dragRestored.parentId === '1', JSON.stringify(dragRestored));
  }

  /* ---- scroll-snap：宽屏启用、动画期间关闭、窄屏不启用 ---- */
  await ev(`window.scrollTo(0, 0)`);
  await sleep(300);
  let snap = JSON.parse(await ev(`JSON.stringify({ type: getComputedStyle(document.documentElement).scrollSnapType, align: getComputedStyle(document.getElementById('pageHome')).scrollSnapAlign })`));
  check('宽屏启用 CSS scroll-snap（y + .page start）', (snap.type === 'y' || snap.type === 'y proximity') && snap.align === 'start', JSON.stringify(snap));
  await ev(`document.querySelector('#pageNav button[data-target="pagePrivate"]').click()`);
  await sleep(180);
  let mid = JSON.parse(await ev(`JSON.stringify({ jumping: document.documentElement.classList.contains('js-jump'), type: getComputedStyle(document.documentElement).scrollSnapType, y: window.scrollY, target: document.getElementById('pagePrivate').offsetTop })`));
  check('翻页动画中临时关闭 snap 并处于两页之间', mid.jumping && mid.type === 'none' && mid.y > 0 && mid.y < mid.target, JSON.stringify(mid));
  await sleep(850);
  let after = JSON.parse(await ev(`JSON.stringify({ jumping: document.documentElement.classList.contains('js-jump'), type: getComputedStyle(document.documentElement).scrollSnapType, y: window.scrollY, target: document.getElementById('pagePrivate').offsetTop })`));
  check('动画结束恢复 snap 并准确落到私人页', !after.jumping && (after.type === 'y' || after.type === 'y proximity') && Math.abs(after.y - after.target) <= 2, JSON.stringify(after));
  const privInfo = JSON.parse(await ev(`(() => { const p = document.getElementById('pagePrivate'); const panel = p.querySelector('.private-block'); const toggle = document.getElementById('privateModeToggle'); const dot = toggle.querySelector('.private-mode-dot'); const r = panel.getBoundingClientRect(); return JSON.stringify({ hasBookmarkList: !!p.querySelector('#bookmarkList'), hasSecondList: !!document.getElementById('privateToolsC'), tools: [...p.querySelectorAll('.tool-list')].map(e => e.id), title: document.getElementById('privateToolsTitle').textContent, mode: p.dataset.mode, pressed: toggle.getAttribute('aria-pressed'), label: toggle.getAttribute('aria-label'), visible: r.width > 0 && r.height > 0, centered: Math.abs((r.left + r.right) / 2 - window.innerWidth / 2) <= 2, toggleInHead: toggle.parentElement && toggle.parentElement.classList.contains('tool-head'), toggleH: Math.round(toggle.getBoundingClientRect().height), toggleW: Math.round(toggle.getBoundingClientRect().width), toggleText: toggle.textContent.trim(), toggleTitle: toggle.getAttribute('title'), toggleOpacity: parseFloat(getComputedStyle(toggle).opacity), dotW: dot ? Math.round(dot.getBoundingClientRect().width) : 0, dotH: dot ? Math.round(dot.getBoundingClientRect().height) : 0, dotBg: dot ? getComputedStyle(dot).backgroundColor : '', dotBorder: dot ? parseFloat(getComputedStyle(dot).borderTopWidth) : 0 }); })()`));
  check('第四页私人页只保留一个隐蔽切换标识与单个文件夹面板，默认表模式（工具B）', privInfo.hasBookmarkList === false && privInfo.hasSecondList === false && privInfo.tools.join(',') === 'privateTools' && privInfo.title === '工具B' && privInfo.mode === 'surface' && privInfo.pressed === 'false' && privInfo.label === '切换到里模式' && privInfo.visible && privInfo.centered && privInfo.toggleInHead, JSON.stringify(privInfo));
  check('切换标识不留文字：标题行右侧 5px 很低透明度小圆点（空心=表模式，无 title 提示）', privInfo.toggleInHead && privInfo.toggleW <= 22 && privInfo.toggleH <= 22 && privInfo.toggleText === '' && privInfo.toggleTitle === null && privInfo.toggleOpacity <= 0.3 && privInfo.dotW <= 6 && privInfo.dotH <= 6 && privInfo.dotBg === 'rgba(0, 0, 0, 0)' && privInfo.dotBorder >= 1, JSON.stringify({ toggleInHead: privInfo.toggleInHead, toggleH: privInfo.toggleH, toggleText: privInfo.toggleText, toggleTitle: privInfo.toggleTitle, toggleOpacity: privInfo.toggleOpacity, dotW: privInfo.dotW, dotH: privInfo.dotH, dotBg: privInfo.dotBg, dotBorder: privInfo.dotBorder }));
  {
    const cr = JSON.parse(await ev(`(() => { const r = document.querySelector('#pagePrivate .private-block').getBoundingClientRect(); return JSON.stringify({ x: r.left + r.width / 2, y: r.top + Math.min(100, r.height / 2) }); })()`));
    const beforeColWheel = await ev(`window.scrollY`);
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cr.x, y: cr.y, deltaX: 0, deltaY: 300, modifiers: 0 });
    await sleep(700);
    const afterColWheel = JSON.parse(await ev(`JSON.stringify({ y: window.scrollY, activeDot: [...document.querySelectorAll('#pageNav button')].filter(b => b.classList.contains('active')).map(b => b.getAttribute('aria-label'))[0] })`));
    check('私人页文件夹面板内滚轮不翻页', Math.abs(afterColWheel.y - beforeColWheel) <= 2 && afterColWheel.activeDot === '私人页', JSON.stringify({ beforeColWheel, after: afterColWheel }));
  }
  // 表/里模式：分别展示两个独立文件夹的内容；切换写 storage.local 并记住，重载后仍停在里模式
  await ev(`window.__setSync({ surfaceFolder: '资料夹', innerFolder: '书签栏' })`);
  await sleep(400);
  const surfMode = JSON.parse(await ev(`JSON.stringify({ title: document.getElementById('privateToolsTitle').textContent, names: [...document.querySelectorAll('#privateTools .private-card .private-card-name')].map(e => e.textContent), mode: document.getElementById('pagePrivate').dataset.mode, pressed: document.getElementById('privateModeToggle').getAttribute('aria-pressed'), stored: JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_private_mode })`));
  check('表模式展示表模式文件夹（资料夹）的书签', surfMode.title === '资料夹' && surfMode.names.includes('Inner') && !surfMode.names.includes('React 官方文档') && surfMode.mode === 'surface' && surfMode.pressed === 'false' && surfMode.stored === undefined, JSON.stringify(surfMode));
  const privGrid = JSON.parse(await ev(`(() => { const p = document.querySelector('#pagePrivate .private-block'); const grid = document.getElementById('privateTools'); const card = grid.querySelector('.private-card'); const r = p.getBoundingClientRect(); const cr = card ? card.getBoundingClientRect() : null; const gs = getComputedStyle(grid); return JSON.stringify({ panelW: Math.round(r.width), maxW: getComputedStyle(document.querySelector('.private-shell')).maxWidth, display: gs.display, cols: gs.gridTemplateColumns.split(' ').length, gap: gs.columnGap, cardW: cr ? Math.round(cr.width) : 0, cardH: cr ? Math.round(cr.height) : 0, cardName: card && card.querySelector('.private-card-name') && card.querySelector('.private-card-name').textContent, cardHost: card && card.querySelector('.private-card-host') && card.querySelector('.private-card-host').textContent, centered: Math.abs((r.left + r.right) / 2 - window.innerWidth / 2) <= 2, docW: document.documentElement.scrollWidth, iw: window.innerWidth }); })()`));
  check('私人页扩为整页宽卡片网格：1440 下 4 列、卡片含名称+域名、面板居中不横向溢出', privGrid.display === 'grid' && privGrid.cols === 4 && privGrid.gap === '16px' && privGrid.panelW >= 1100 && privGrid.maxW === '1200px' && privGrid.cardW >= 240 && privGrid.cardH >= 68 && privGrid.cardName === 'Inner' && privGrid.cardHost === 'inner.example' && privGrid.centered && privGrid.docW <= privGrid.iw + 1, JSON.stringify(privGrid));
  await ev(`document.getElementById('privateModeToggle').click()`);
  await sleep(350);
  const innerMode = JSON.parse(await ev(`(() => { const t = document.getElementById('privateModeToggle'); const d = t.querySelector('.private-mode-dot'); return JSON.stringify({ title: document.getElementById('privateToolsTitle').textContent, names: [...document.querySelectorAll('#privateTools .private-card .private-card-name')].map(e => e.textContent), mode: document.getElementById('pagePrivate').dataset.mode, pressed: t.getAttribute('aria-pressed'), label: t.getAttribute('aria-label'), innerClass: t.classList.contains('is-inner'), dotBg: getComputedStyle(d).backgroundColor, stored: JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_private_mode }); })()`));
  check('点小圆点后只显示里模式文件夹（书签栏）的书签，圆点变实心并写入 chrome.storage.local 记住选择', innerMode.title === '书签栏' && innerMode.names.some(n => n.startsWith('React')) && innerMode.names.includes('Third') && !innerMode.names.includes('Inner') && innerMode.mode === 'inner' && innerMode.pressed === 'true' && innerMode.label === '切换到表模式' && innerMode.innerClass && innerMode.dotBg !== 'rgba(0, 0, 0, 0)' && innerMode.stored === 'inner', JSON.stringify(innerMode));
  await send('Page.reload', { ignoreCache: true });
  await sleep(900);
  await waitFor(`!!document.getElementById('search')`, 5000);
  await ev(`document.querySelector('#pageNav button[data-target="pagePrivate"]').click()`);
  await sleep(900);
  const reloadedMode = JSON.parse(await ev(`JSON.stringify({ mode: document.getElementById('pagePrivate').dataset.mode, title: document.getElementById('privateToolsTitle').textContent, names: [...document.querySelectorAll('#privateTools .private-card .private-card-name')].map(e => e.textContent), pressed: document.getElementById('privateModeToggle').getAttribute('aria-pressed'), innerClass: document.getElementById('privateModeToggle').classList.contains('is-inner') })`));
  check('重新打开新标签页后私人页仍停在最近选择的里模式（小圆点保持实心）', reloadedMode.mode === 'inner' && reloadedMode.title === '书签栏' && reloadedMode.names.includes('React 官方文档') && !reloadedMode.names.includes('Inner') && reloadedMode.pressed === 'true' && reloadedMode.innerClass, JSON.stringify(reloadedMode));
  await ev(`window.__setLocal('omo_private_mode', 'surface')`);
  await sleep(350);
  const crossTabMode = JSON.parse(await ev(`JSON.stringify({ mode: document.getElementById('pagePrivate').dataset.mode, title: document.getElementById('privateToolsTitle').textContent, names: [...document.querySelectorAll('#privateTools .private-card .private-card-name')].map(e => e.textContent), pressed: document.getElementById('privateModeToggle').getAttribute('aria-pressed'), stored: JSON.parse(localStorage.getItem('omo_stub_local') || '{}').omo_private_mode })`));
  check('另一个标签页切换回表模式时当前页跟随更新（storage.onChanged，小圆点恢复空心）', crossTabMode.mode === 'surface' && crossTabMode.title === '资料夹' && crossTabMode.names.includes('Inner') && crossTabMode.pressed === 'false' && crossTabMode.stored === 'surface', JSON.stringify(crossTabMode));
  await ev(`window.__setSync({ surfaceFolder: '工具B', innerFolder: '工具C' })`);
  await sleep(350);
  const gearOnPrivate = JSON.parse(await ev(`(() => { const b = document.getElementById('workSettings'); const r = b.getBoundingClientRect(); const cs = getComputedStyle(b); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return JSON.stringify({ visible: cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0, position: cs.position, top: Math.round(r.top), rightGap: Math.round(window.innerWidth - r.right), onTop: hit === b || b.contains(hit) }); })()`));
  check('私人页上设置齿轮仍固定右上角且可点击', gearOnPrivate.visible && gearOnPrivate.position === 'fixed' && gearOnPrivate.top <= 40 && gearOnPrivate.rightGap >= 0 && gearOnPrivate.rightGap <= 40 && gearOnPrivate.onTop, JSON.stringify(gearOnPrivate));
  await ev(`document.getElementById('workSettings').focus(); document.getElementById('workSettings').click()`);
  await sleep(200);
  check('私人页点齿轮也能打开设置弹窗', await ev(`!document.getElementById('settingsMask').classList.contains('hidden')`) === true);
  await key('Escape');
  await sleep(150);
  await send('Emulation.setDeviceMetricsOverride', { width: 800, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  snap = JSON.parse(await ev(`JSON.stringify({ type: getComputedStyle(document.documentElement).scrollSnapType, align: getComputedStyle(document.getElementById('pageHome')).scrollSnapAlign })`));
  check('窄屏不启用 CSS scroll-snap', snap.type === 'none', JSON.stringify(snap));
  const narrowHome = JSON.parse(await ev(`(() => { const w = document.getElementById('workTools'); const wrap = document.getElementById('searchWrap'); const items = [...document.querySelectorAll('#workTools .tool-item')].map(e => e.getBoundingClientRect().left); return JSON.stringify({ iw: window.innerWidth, docW: document.documentElement.scrollWidth, listW: Math.round(w.getBoundingClientRect().width), wrapW: Math.round(wrap.getBoundingClientRect().width), sameLeft: items.every(x => Math.abs(x - items[0]) <= 1), dir: getComputedStyle(w).flexDirection }); })()`));
  check('窄屏（800px）首页工具仍单列且不横向溢出', narrowHome.dir === 'column' && narrowHome.sameLeft && narrowHome.listW <= narrowHome.wrapW && narrowHome.wrapW <= 600 && narrowHome.docW <= narrowHome.iw + 1, JSON.stringify(narrowHome));
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  const phoneHome = JSON.parse(await ev(`(() => { const w = document.getElementById('workTools'); const wrap = document.getElementById('searchWrap'); const items = [...document.querySelectorAll('#workTools .tool-item')].map(e => e.getBoundingClientRect().left); return JSON.stringify({ iw: window.innerWidth, docW: document.documentElement.scrollWidth, listW: Math.round(w.getBoundingClientRect().width), wrapW: Math.round(wrap.getBoundingClientRect().width), sameLeft: items.every(x => Math.abs(x - items[0]) <= 1), dir: getComputedStyle(w).flexDirection }); })()`));
  check('手机宽度（390px）首页工具仍单列且无横向溢出', phoneHome.dir === 'column' && phoneHome.sameLeft && phoneHome.listW <= phoneHome.wrapW && phoneHome.wrapW <= 390 && phoneHome.docW <= phoneHome.iw + 1, JSON.stringify(phoneHome));

  /* ---- 选项页：默认值 / 校验 / 保存 / 恢复默认 ---- */
  await send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 820, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${base}/options-harness.html` });
  await sleep(800);
  await waitFor(`!!document.getElementById('form')`, 5000);
  await sleep(400);
  const optDefaults = JSON.parse(await ev(`JSON.stringify({ hasEngine: !!document.getElementById('searchEngine'), hasRecent: !!document.getElementById('recentDays'), searchBookmarks: document.getElementById('searchBookmarks').checked, cdn: document.getElementById('faviconCdn').checked, raw: localStorage.getItem('omo_stub_sync') })`));
  check('选项页默认值正确且默认不开启在线图标（默认搜索引擎与最近添加天数设置已移除）', optDefaults.hasEngine === false && optDefaults.hasRecent === false && optDefaults.searchBookmarks === true && optDefaults.cdn === false, JSON.stringify(optDefaults));
  await ev(`Promise.all([document.fonts.load('400 14px "Sarasa UI SC"'), document.fonts.load('600 14px "Sarasa UI SC"')]).then(() => document.fonts.ready).then(() => true)`);
  const optFonts = JSON.parse(await ev(`JSON.stringify({ body: getComputedStyle(document.body).fontFamily, h1: getComputedStyle(document.querySelector('.head h1')).fontFamily, source: getComputedStyle(document.getElementById('toolSource')).fontFamily, folder: getComputedStyle(document.getElementById('workFolder')).fontFamily, loaded: document.fonts.check('400 14px "Sarasa UI SC"') && document.fonts.check('600 14px "Sarasa UI SC"') })`));
  check('选项页：固定 UI 用 Sarasa UI SC，工具文件夹下拉用系统字体', /Sarasa UI SC/.test(optFonts.body) && /Sarasa UI SC/.test(optFonts.h1) && /Sarasa UI SC/.test(optFonts.source) && !/Sarasa UI SC/.test(optFonts.folder) && optFonts.loaded, JSON.stringify(optFonts));
  const optFolders = JSON.parse(await ev(`JSON.stringify(['workFolder', 'surfaceFolder', 'innerFolder'].map(id => { const s = document.getElementById(id); return { id, tag: s.tagName, value: s.value, options: [...s.options].map(o => ({ v: o.value, t: o.textContent })) }; }))`));
  check('选项页工具文件夹也是下拉选择：列出书签文件夹并保留当前默认值',
    optFolders.every(s => s.tag === 'SELECT' && s.value)
    && optFolders[0].options.some(o => o.v === '资料夹' && o.t === '书签栏 / 资料夹')
    && optFolders[0].options.some(o => o.v === '书签栏')
    && optFolders[0].options.some(o => o.v === '工具A' && o.t.includes('未在书签中'))
    && !optFolders[0].options.some(o => o.v === '移动设备书签'),
    JSON.stringify(optFolders[0]));
  await ev(`(() => { document.getElementById('workFolder').value = ''; document.getElementById('saveBtn').click(); })()`);
  await sleep(400);
  const invalid = JSON.parse(await ev(`JSON.stringify({ status: document.getElementById('status').textContent, sets: window.__storageSets, raw: localStorage.getItem('omo_stub_sync') })`));
  check('空工具文件夹名被拒绝且不写入存储', invalid.sets === 0 && invalid.status.includes('工具文件夹名不能为空'), JSON.stringify(invalid));
  await ev(`(() => { document.getElementById('searchBookmarks').checked = false; document.getElementById('faviconCdn').checked = true; document.getElementById('workFolder').value = '资料夹'; document.getElementById('saveBtn').click(); })()`);
  await sleep(500);
  const saved = JSON.parse(await ev(`JSON.stringify({ status: document.getElementById('status').textContent, sets: window.__storageSets, raw: JSON.parse(localStorage.getItem('omo_stub_sync')) })`));
  check('保存合法设置写入 storage.sync（含搜索开关与下拉选择的文件夹、不再写 searchEngine / recentDays / 旧私人页字段）', saved.sets === 1 && !('recentDays' in saved.raw) && !('searchEngine' in saved.raw) && !('privateFolder' in saved.raw) && !('toolcFolder' in saved.raw) && saved.raw.searchBookmarks === false && saved.raw.faviconCdn === true && saved.raw.workFolder === '资料夹' && saved.raw.surfaceFolder === '工具B' && saved.raw.innerFolder === '工具C', JSON.stringify(saved));
  await ev(`document.getElementById('resetBtn').click()`);
  await sleep(500);
  const reset = JSON.parse(await ev(`JSON.stringify({ searchBookmarks: document.getElementById('searchBookmarks').checked, cdn: document.getElementById('faviconCdn').checked, raw: JSON.parse(localStorage.getItem('omo_stub_sync')) })`));
  check('恢复默认并写回默认值（含表/里模式默认文件夹）', reset.searchBookmarks === true && reset.cdn === false && !('recentDays' in reset.raw) && !('searchEngine' in reset.raw) && !('privateFolder' in reset.raw) && !('toolcFolder' in reset.raw) && reset.raw.searchBookmarks === true && reset.raw.faviconCdn === false && reset.raw.workFolder === '工具A' && reset.raw.surfaceFolder === '工具B' && reset.raw.innerFolder === '工具C', JSON.stringify(reset));

  const closeBtn = JSON.parse(await ev(`JSON.stringify((() => { const b = document.getElementById('closeBtn'); return { text: b.textContent.trim(), title: b.title, type: b.type, visible: b.offsetParent !== null }; })())`));
  check('选项页有「退出」按钮（普通按钮，不触发保存）', closeBtn.text === '退出' && closeBtn.type === 'button' && closeBtn.visible && /回到新标签页/.test(closeBtn.title), JSON.stringify(closeBtn));
  await ev(`document.getElementById('closeBtn').click()`);
  await sleep(600);
  const exitPath = await ev(`location.pathname`);
  check('点退出直接回到新标签页（不关闭标签页）', exitPath === '/harness.html' && await ev(`!!document.getElementById('search')`), exitPath);

  check('页面运行期间无未捕获异常', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));
} catch (e) {
  results.push(false);
  console.error('FAIL 测试脚本异常：' + (e && e.stack || e));
} finally {
  try { send.ws && send.ws.close(); } catch (e) {}
  try { server.close(); } catch (e) {}
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    else proc.kill('SIGKILL');
  } catch (e) {}
  await sleep(400);
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); } catch (e) { /* 临时目录清理失败不影响结果 */ }
}

const failed = results.filter(x => !x).length;
console.log(`\n${results.length - failed}/${results.length} 通过`);
process.exit(failed ? 1 : 0);
