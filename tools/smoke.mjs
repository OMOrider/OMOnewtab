// 冒烟测试：用假 DOM / 假 chrome 在 Node 里跑真实页面模块，验证没有运行时错误。
// 用法：node tools/smoke.mjs
import fs from 'node:fs';

const read = rel => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
const srcDir = new URL('../src/', import.meta.url);
const srcFiles = fs.readdirSync(srcDir).filter(f => f.endsWith('.js')).sort();
// 静态断言面向全部页面源码（入口 + 拆出的模块）
const code = read('../newtab.js') + '\n' + srcFiles.map(f => read('../src/' + f)).join('\n');
const configSrc = read('../src/config.js');
const searchSrc = read('../src/search-core.js');
const css = fs.readFileSync(new URL('../style.css', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../newtab.html', import.meta.url), 'utf8');
const optionsHtml = fs.readFileSync(new URL('../options.html', import.meta.url), 'utf8');
const optionsJs = fs.readFileSync(new URL('../options.js', import.meta.url), 'utf8');
const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));

let textWrites = 0;   // 统计 textContent 写入次数（用来验证日期不每秒重绘）

class FakeEl {
  constructor(tag = 'div') {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.dataset = {};
    this.style = {};
    this._text = '';
    this._html = '';
    this._className = '';
    this._attrs = {};
    this.value = '';
    this.scrollTop = 0;
    this.offsetParent = {};
    this._listeners = {};
    const s = new Set();
    this.classList = {
      add: (...c) => c.forEach(x => s.add(x)),
      remove: (...c) => c.forEach(x => s.delete(x)),
      contains: c => s.has(c),
      toggle: (c, f) => { const on = f === undefined ? !s.has(c) : !!f; on ? s.add(c) : s.delete(c); return on; }
    };
  }
  set className(v) { this._className = v; }
  get className() { return this._className; }
  set textContent(v) { textWrites++; this._writes = (this._writes || 0) + 1; this._text = String(v); }
  get textContent() { return this._text; }
  set innerHTML(v) { this._html = String(v); if (String(v) === '') this.children = []; }
  get innerHTML() { return this._html; }
  appendChild(c) { this.children.push(c); c.parentElement = this; return c; }
  append(...cs) { cs.forEach(c => this.appendChild(c)); }
  replaceChild(n, o) { const i = this.children.indexOf(o); if (i >= 0) this.children[i] = n; n.parentElement = this; }
  removeChild(n) { const i = this.children.indexOf(n); if (i >= 0) this.children.splice(i, 1); if (n) n.parentElement = null; return n; }
  insertBefore(n) { return this.appendChild(n); }
  addEventListener(t, fn) { (this._listeners[t] ||= []).push(fn); }
  removeEventListener() {}
  querySelectorAll(sel) {
    const parts = sel.split(',').map(s => s.trim());
    const hit = e => parts.some(p => {
      const attr = p.match(/\[data-id="([^"]+)"\]/);
      const base = p.replace(/\[.*$/, '').trim();
      const clsOk = !base.startsWith('.') || (e.className || '').split(/\s+/).includes(base.slice(1));
      const tagOk = base.startsWith('.') || e.tagName === base.toUpperCase();
      const attrOk = !attr || e.dataset.id === attr[1];
      return clsOk && tagOk && attrOk;
    });
    const out = [];
    const walk = el => { for (const c of el.children) { if (hit(c)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelector(sel) {
    const found = this.querySelectorAll(sel);
    if (found.length) return found[0];
    const fallback = new FakeEl('div');   // 页面静态结构不在假 DOM 里，给个空元素兜底
    fallback.className = sel.replace(/^\./, '');
    return fallback;
  }
  closest(sel) {
    const parts = sel.split(',').map(s => s.trim());
    const hit = e => parts.some(p =>
      (e.className || '').split(/\s+/).includes(p.replace(/^\./, '')) || e.tagName === p.toUpperCase());
    let cur = this;
    while (cur) { if (hit(cur)) return cur; cur = cur.parentElement; }
    return null;
  }
  focus() { document.activeElement = this; }
  click() { (this._listeners.click || []).forEach(fn => fn({ target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} })); }
  remove() {}
  getBoundingClientRect() { return { top: 0, left: 0, right: 1200, bottom: 800, width: 1200, height: 800 }; }
  setAttribute(k, v) { this._attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null; }
  removeAttribute(k) { delete this._attrs[k]; }
}

const byId = new Map();
const documentListeners = {};   // 记录 document 上注册的监听，供 Esc 分层关闭回归测试触发
const document = {
  hidden: false,
  activeElement: null,
  getElementById(id) {
    if (!byId.has(id)) {
      const e = new FakeEl();
      e.id = id;
      if (id === 'modalMask' || id === 'settingsMask' || id === 'workNoteMask' || id === 'ctxMenu' || id === 'searchPanel') e.classList.add('hidden');   // 与 newtab.html 初始状态一致
      byId.set(id, e);
    }
    return byId.get(id);
  },
  createElement(tag) { return new FakeEl(tag); },
  createDocumentFragment() { return new FakeEl('fragment'); },
  querySelectorAll() { return []; },
  addEventListener(t, fn) { (documentListeners[t] ||= []).push({ fn }); },
  body: new FakeEl('body'),
};

class MouseEvent {
  constructor(type, opts) { this.type = type; Object.assign(this, opts); this.preventDefault = () => { }; }
}

const now = Date.now();
const tree = [{
  id: '0', title: '', children: [
    { id: '1', title: '书签栏', children: [{ id: '11', title: 'A', url: 'https://a.com/', dateAdded: now }, { id: '12', title: '目录', children: [] }] },
    { id: '2', title: '其他书签', children: [{ id: '21', title: 'B', url: 'https://b.com/' }] },
    { id: '3', title: '移动设备书签', children: [{ id: '31', title: 'M', url: 'https://m.com/' }] },
  ]
}];

const noop = () => { };
const opened = [];
const openArgs = [];          // 记录每次 window.open 的完整参数（验证 noopener）
let treeCalls = 0;
const pendingTimers = new Map();   // 可控定时器：不立即执行，避免 Toast 一出现就被自动关闭
let timerSeq = 0;
const bookmarkCalls = { create: [], move: [], update: [], remove: [], removeTree: [] };
const storage = new Map();          // 可控 localStorage，用于验证展开状态持久化
const syncValues = {};              // chrome.storage.sync 的假数据
const localValues = {};             // chrome.storage.local 的假数据（工作页便签）
let localGetError = false;
let localSetError = false;
const storageChangeListeners = [];
const windowListeners = {};   // 记录 window 上注册的监听，供窄屏滚轮回归测试触发
let scrollToCalls = 0;
let mqMatches = false;        // 可切换的媒体查询：模拟窄屏/宽屏
const mqObj = {
  get matches() { return mqMatches; },
  addEventListener: noop, addListener: noop
};
let reducedMatches = false;   // 可切换的 prefers-reduced-motion
const reducedMqObj = {
  get matches() { return reducedMatches; },
  addEventListener: noop, addListener: noop
};
const chrome = {
  runtime: { getURL: p => 'chrome-extension://fake' + p },
  bookmarks: {
    getTree: () => { treeCalls++; return Promise.resolve(tree); },
    create: (info) => { bookmarkCalls.create.push(info); return Promise.resolve({ id: 'new-' + bookmarkCalls.create.length }); },
    move: (id, info) => { bookmarkCalls.move.push({ id, ...info }); return Promise.resolve({}); },
    update: (id, info) => { bookmarkCalls.update.push({ id, ...info }); return Promise.resolve({}); },
    remove: (id) => { bookmarkCalls.remove.push(id); return Promise.resolve(); },
    removeTree: (id) => { bookmarkCalls.removeTree.push(id); return Promise.resolve(); },
    onCreated: { addListener: noop }, onChanged: { addListener: noop },
    onRemoved: { addListener: noop }, onMoved: { addListener: noop },
  },
  storage: {
    sync: {
      get: (defaults) => Promise.resolve(Object.assign({}, defaults, syncValues)),
      set: (obj) => { Object.assign(syncValues, obj); return Promise.resolve(); }
    },
    local: {
      get: (keys) => {
        if (localGetError) return Promise.reject(new Error('local get failed'));
        if (typeof keys === 'string') return Promise.resolve(localValues[keys] === undefined ? {} : { [keys]: localValues[keys] });
        const out = {};
        if (Array.isArray(keys)) keys.forEach(k => { if (localValues[k] !== undefined) out[k] = localValues[k]; });
        else if (keys && typeof keys === 'object') Object.assign(out, keys, localValues);
        else Object.assign(out, localValues);
        return Promise.resolve(out);
      },
      set: (obj) => {
        if (localSetError) return Promise.reject(new Error('local set failed'));
        Object.assign(localValues, JSON.parse(JSON.stringify(obj)));
        return Promise.resolve();
      }
    },
    onChanged: { addListener: (fn) => storageChangeListeners.push(fn) }
  },
};

// 浏览器全局 shim：ES module 从 globalThis 解析 document / window / chrome 等
const windowObj = {
  open: (u, target, features) => { opened.push(u); openArgs.push([u, target, features]); },
  addEventListener: (t, fn, opts) => { (windowListeners[t] ||= []).push({ fn, opts }); },
  scrollTo: () => { scrollToCalls++; },
  innerWidth: 1400, innerHeight: 900, location: { href: '' },
  matchMedia: (q) => (String(q).includes('prefers-reduced-motion') ? reducedMqObj : mqObj)
};
const localStorageStub = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => { storage.set(k, String(v)); }
};
const browserGlobals = {
  document, chrome, MouseEvent, window: windowObj, localStorage: localStorageStub,
  confirm: () => true, alert: m => console.log('  [alert]', m),
  setInterval: () => 0,
  setTimeout: (f) => { const id = ++timerSeq; pendingTimers.set(id, f); return id; },
  clearTimeout: (id) => { pendingTimers.delete(id); },
  IntersectionObserver: class { constructor(cb) { this.cb = cb; } observe() {} unobserve() {} disconnect() {} },
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  requestAnimationFrame: f => { f(); return 0; },
  matchMedia: windowObj.matchMedia,
  getComputedStyle: () => ({ overflowY: 'visible' }),
};
Object.assign(globalThis, browserGlobals);

const pageModule = await import(new URL('../newtab.js', import.meta.url).href);
const wbModel = await import(new URL('../src/work-board-model.js', import.meta.url).href);
const syncCore = await import(new URL('../src/work-sync-core.js', import.meta.url).href);

const tick = () => new Promise(r => setImmediate(r));
await tick();
await tick();

const t = pageModule.__test;
const fail = [];
const check = (name, cond, extra = '') => { console.log((cond ? '  OK   ' : '  FAIL ') + name + (extra ? ' — ' + extra : '')); if (!cond) fail.push(name); };

console.log('build =', t.BUILD, '| viewMode =', t.viewMode);
const all = t.allBookmarks().map(b => b.title);
check('移动设备书签被排除', !all.includes('M'), JSON.stringify(all));
check('可见书签数 = 2', all.length === 2, String(all.length));
check('rootChildren 排除 id 3', t.rootChildren().every(c => c.id !== '3'));
check('四页结构：PAGES = 首页 / 工作页 / 收藏页 / 私人页', JSON.stringify(t.PAGES) === JSON.stringify(['pageHome', 'pageWork', 'pageFavs', 'pagePrivate']));
check('启动时自动聚焦搜索框（此刻首页承载时钟/搜索栏）', document.activeElement === document.getElementById('search'));
check('搜索框带 autofocus 属性', /<input id="search"[^>]*autofocus/.test(html));
check('首页 / 工作页 / 收藏页 / 私人页四节依次排列',
  /<section id="pageHome"[^>]*class="page page-home"[^>]*aria-label="首页"[\s\S]*?<section id="pageWork"[^>]*class="page page-work"[^>]*aria-label="工作页"[\s\S]*?<section id="pageFavs"[^>]*class="page page-favs"[^>]*aria-label="收藏页"[\s\S]*?<section id="pagePrivate"[^>]*class="page page-private"[^>]*aria-label="私人页"/.test(html));
{
  const homeStart = html.indexOf('id="pageHome"');
  const workStart = html.indexOf('id="pageWork"');
  check('首页就是原工作页：时钟 / 搜索栏 / 工作工具都在第一页',
    homeStart >= 0 && workStart > homeStart
    && ['id="clock"', 'id="search"', 'id="workTools"'].every(id => { const i = html.indexOf(id); return i > homeStart && i < workStart; }));
  const navIdx = html.indexOf('id="pageNav"');
  const gearIdx = html.indexOf('id="workSettings"');
  check('设置齿轮在四个页面之外：每一页共用同一个固定入口',
    gearIdx > navIdx && gearIdx < html.indexOf('id="ctxMenu"'));
}
check('工作页（第二页）是便签洞洞板：入口、空态、编辑弹窗与冷色纸张样式',
  !/内容待添加/.test(html)
  && /<section id="pageWork"[\s\S]*?class="work-board"[\s\S]*?id="workBoardCanvas"[\s\S]*?id="btnAddWorkNote"/.test(html)
  && /id="workModeTools"[^>]*role="group"/.test(html)
  && /<button id="btnPinMode" class="board-mode-btn"[^>]*aria-pressed="false"/.test(html)
  && !/id="btnLinkMode"/.test(html)
  && /id="btnWorkBoardRetry"/.test(html)
  && /<div id="workNoteMask"[^>]*class="modal-mask hidden"/.test(html)
  && /id="workNoteMask"[\s\S]*?role="dialog"[\s\S]*?id="workNoteText"[\s\S]*?type="radio" name="noteColor" value="blue"[\s\S]*?id="btnWorkNoteSave"[^>]*>贴上去</.test(html)
  && /\.work-board\s*\{[^}]*radial-gradient\(circle at 1px 1px[^}]*24px 24px/.test(css)
  && /\.note-head\s*\{[^}]*touch-action:\s*none/.test(css)
  && /\.note-tape\s*\{[^}]*position:\s*absolute[^}]*top:\s*-7px[^}]*left:\s*50%[^}]*transform:\s*translateX\(-50%\) rotate\(-1\.5deg\)/.test(css)
  && /\.note-inner\s*\{[^}]*overflow:\s*visible/.test(css)
  && /\.note\s*\{[^}]*min-width:\s*min\(200px, calc\(100vw - 48px\)\)/.test(css)
  && /\.note-inner\s*\{[^}]*min-height:\s*140px/.test(css)
  && /\.note-body\s*\{[^}]*flex:\s*1 1 auto[^}]*min-height:\s*110px/.test(css)
  && /\.note-body\s*\{[^}]*font-family:\s*var\(--font-system\)/.test(css)
  && /#workNoteText\s*\{[^}]*font-family:\s*var\(--font-system\)/.test(css)
  && /\.work-title, \.work-sub, \.work-count, \.work-tip/.test(css)
  && /\.work-board-empty/.test(css)
  && /<button id="btnAddWorkNote" class="add-note-stub" type="button" title="新建便签" aria-label="新建便签">\s*<span class="add-stub-tape"[^>]*><\/span>[\s\S]*?class="add-stub-plus"[\s\S]*?写一张便签/.test(html)
  && /\.add-note-stub\s*\{[^}]*border-radius:\s*4px 4px 7px 5px[^}]*transform:\s*rotate\(-2\.6deg\)/.test(css)
  && /\.add-stub-tape\s*\{[^}]*top:\s*-7px/.test(css)
  && /<div class="work-board-canvas" id="workBoardCanvas">\s*<svg class="work-link-layer" id="workLinkLayer" role="group" aria-label="便签连线"><\/svg>\s*<div class="work-note-layer" id="workNoteLayer">/.test(html)
  && /\.work-link-layer\s*\{[^}]*z-index:\s*0[^}]*pointer-events:\s*none/.test(css)
  && /\.work-note-layer\s*\{[^}]*z-index:\s*1/.test(css)
  && /\.note-pin\s*\{[^}]*display:\s*none[^}]*top:\s*-10px/.test(css)
  && /\.note\.is-pinned \.note-tape\s*\{\s*display:\s*none;\s*\}/.test(css)
  && /\.note\.is-pinned \.note-pin\s*\{\s*display:\s*block;\s*\}/.test(css)
  && /\.note-anchor\s*\{[^}]*cursor:\s*crosshair[^}]*touch-action:\s*none/.test(css)
  && /\.note\.is-pinned \.note-head\s*\{\s*cursor:\s*default;\s*\}/.test(css)
  && /\.board-corner-tools\s*\{[^}]*position:\s*absolute[^}]*right:\s*194px[^}]*bottom:\s*24px/.test(css)
  && /\.board-mode-btn\s*\{[^}]*width:\s*46px[^}]*height:\s*46px/.test(css)
  && /\.board-mode-btn\.is-active,\s*\.board-mode-btn\[aria-pressed="true"\]\s*\{[^}]*background:\s*var\(--primary\)/.test(css)
  && /\.work-board-canvas\.is-pinning \.note/.test(css)
  && /\.note\.is-link-target \.note-inner\s*\{[^}]*outline:\s*2px solid/.test(css)
  && /\.work-link-draft\s*\{[^}]*stroke-dasharray:\s*5 4/.test(css)
  && /\.note-resize\s*\{[^}]*cursor:\s*nwse-resize/.test(css)
  && /\.note\.has-custom-size \.note-body\s*\{[^}]*max-height:\s*none;\s*min-height:\s*0/.test(css)
  && /@media \(max-width: 880px\)[\s\S]*?\.page-work \.page-inner\s*\{[^}]*height:\s*auto/.test(css));
check('工作页便签只写入 chrome.storage.local，不新增权限也不走 sync',
  /WORK_BOARD_STORAGE_KEY = 'omo_work_board'/.test(code)
  && /chrome\.storage\.local\.get/.test(read('../src/work-board.js'))
  && /chrome\.storage\.local\.set/.test(read('../src/work-board.js'))
  && !/chrome\.storage\.sync/.test(read('../src/work-board.js'))
  && /"storage"/.test(JSON.stringify(manifest.permissions)));
check('工作页已移除导出/导入按钮，仅保留本地同步入口；不引入联网同步',
  !/id="btnExportWorkNotes"|id="btnImportWorkNotes"|id="workImportFile"/.test(html)
  && /\.board-tool-btn\s*\{[^}]*height:\s*28px/.test(css)
  && !/exportToFile|importWorkBoardText|importWorkBoardFile|exportWorkBoardJSON/.test(read('../src/work-board.js'))
  && !/URL\.createObjectURL\(blob\)/.test(read('../src/work-board.js'))
  && /makeWorkLink/.test(read('../src/work-board.js'))
  && /togglePin/.test(read('../src/work-board.js'))
  && /completeLink/.test(read('../src/work-board.js'))
  && /removeLinkWithUndo/.test(read('../src/work-board.js'))
  && /startLinkDrag/.test(read('../src/work-board.js'))
  && /anchor\.addEventListener\('pointerdown'/.test(read('../src/work-board.js'))
  && !/if \(note\.pinned\) \{ startLinkDrag/.test(read('../src/work-board.js'))
  && /pinModeBtn\.addEventListener\('click',\s*\(\)\s*=>\s*\{\s*togglePinMode\(\)/.test(read('../src/work-board.js'))
  && !/linkModeBtn|toggleToolMode/.test(read('../src/work-board.js'))
  && /activeTool === 'pin'/.test(read('../src/work-board.js'))
  && !/activeTool === 'link'/.test(read('../src/work-board.js'))
  && /workBoard\.isPinning\(\)/.test(read('../newtab.js'))
  && !/noteActionButton\('(link|pin)'/.test(read('../src/work-board.js'))
  && /startResize/.test(read('../src/work-board.js'))
  && /onResizeKeydown/.test(read('../src/work-board.js'))
  && /canvas\.addEventListener\('dblclick'/.test(read('../src/work-board.js'))
  && /draftPosAt\(e\.clientX, e\.clientY, 24\)/.test(read('../src/work-board.js'))
  && /note-resize/.test(read('../src/work-board.js'))
  && !/fetch\(|XMLHttpRequest|WebSocket/.test(read('../src/work-board.js'))
  && !/https?:\/\//.test(read('../src/work-board.js').replace(/http:\/\/www\.w3\.org\/2000\/svg/g, '')));
{
  const m = wbModel;
  const e = m.emptyWorkBoard();
  check('便签模型：默认空板与版本 1', e.version === 1 && e.nextZ === 1 && Array.isArray(e.notes) && e.notes.length === 0);
  const bad = m.normalizeWorkBoard('not-an-object');
  check('便签模型：非法根数据不抛异常且尽量 salvage', bad.readOnly === false && bad.board.notes.length === 0 && bad.issues.length > 0);
  const future = m.normalizeWorkBoard({ version: 2, notes: [{ id: 'a', text: 'x' }] });
  check('便签模型：未来版本只读，不解读也不覆盖', future.readOnly === true && future.board.notes.length === 0 && future.issues.includes('future-version'));
  const longText = 'x'.repeat(4500);
  const raw = {
    version: 1,
    nextZ: 2,
    notes: [
      { id: 'a', text: '第一行\r\n第二行', color: 'mint', x: 1.7, y: -0.3, z: 2, createdAt: 100, updatedAt: 200 },
      { id: 'a', text: '重复 id', color: 'blue' },
      { id: '', text: '无 id' },
      { id: 'b', text: '   ' },
      { id: 'c', text: longText, color: 'nope', x: 'bad', y: null, z: 0 }
    ]
  };
  const n = m.normalizeWorkBoard(raw);
  const a = n.board.notes.find(x => x.id === 'a');
  const c = n.board.notes.find(x => x.id === 'c');
  check('便签模型：清洗字段、去重、默认颜色、限制长度与坐标',
    n.readOnly === false && n.board.notes.length === 2 && a.text === '第一行\n第二行' && a.color === 'mint' && a.x === 1 && a.y === 0
    && c.text.length === m.MAX_NOTE_TEXT && c.color === 'blue' && c.x === 0.45 && c.y === 0.4 && c.z === 2
    && n.issues.includes('duplicate-id') && n.issues.includes('truncated-note')
    && n.board.nextZ === 3);
  const many = m.normalizeWorkBoard({ version: 1, notes: Array.from({ length: 120 }, (_, i) => ({ id: 'n' + i, text: 't' + i, color: 'cloud', x: 0.5, y: 0.5, z: i + 1 })) });
  check('便签模型：最多保存 100 张', many.board.notes.length === 100 && many.issues.includes('invalid-note'));
  const px = m.normalizedToPixels(0.5, 0.25, 1000, 800, 240, 140, 6);
  const back = m.pixelsToNormalized(px.left, px.top, px.rangeX, px.rangeY, 6);
  check('便签坐标：归一化与像素来回换算', px.rangeX === 748 && px.rangeY === 648 && Math.abs(back.x - 0.5) < 1e-9 && Math.abs(back.y - 0.25) < 1e-9);
  const zero = m.normalizedToPixels(0.8, 0.2, 100, 80, 240, 140, 6);
  const fb = m.pixelsToNormalized(6, 6, zero.rangeX, zero.rangeY, 6, 0.8, 0.2);
  check('便签坐标：画布过小 range=0 时保留原归一化值', zero.rangeX === 0 && zero.rangeY === 0 && fb.x === 0.8 && fb.y === 0.2);
  const made = m.makeWorkNote({ id: 'z', text: 'a\r\nb', color: 'lilac', x: 0.2, y: 0.3, z: 5, now: 123 });
  check('便签模型：新建便签字段完整', made.text === 'a\nb' && made.color === 'lilac' && made.x === 0.2 && made.y === 0.3 && made.z === 5 && made.createdAt === 123 && made.updatedAt === 123);
  /* JSON 备份：导出内容/位置/颜色/层级，严格校验导入 */
  const sampleBoard = {
    version: 1, nextZ: 8,
    notes: [
      { id: 'imp-1', text: '第一张\n位置在左下', color: 'mint', x: 0.15, y: 0.8, z: 2, w: 240, h: 0, pinned: true, createdAt: 111, updatedAt: 222 },
      { id: 'imp-2', text: '第二张', color: 'lilac', x: 0.72, y: 0.25, z: 7, w: 300, h: 220, pinned: false, createdAt: 333, updatedAt: 444 }
    ],
    links: [{ id: 'link-1', from: 'imp-2', to: 'imp-1', createdAt: 555 }]
  };
  const exportedObj = m.buildWorkBoardExport(sampleBoard, Date.UTC(2026, 11, 31, 4, 0, 0));
  exportedObj.board.notes[0].x = 0.99;
  check('导出模型：附带应用/类型/导出时间，且不改动内存看板', exportedObj.app === 'OMOnewtab' && exportedObj.kind === 'work-board' && exportedObj.exportedAt === '2026-12-31T04:00:00.000Z' && sampleBoard.notes[0].x === 0.15);
  const expText = m.serializeWorkBoardExport(sampleBoard, Date.UTC(2026, 11, 31, 4, 0, 0));
  const parsedExp = m.parseWorkBoardImport(expText);
  check('导入模型：导出 JSON 可完整回读（内容/颜色/坐标/层级/时间戳 + 图钉/连线）',
    parsedExp.ok && parsedExp.warnings.length === 0 && parsedExp.rawCount === 2 && JSON.stringify(parsedExp.board) === JSON.stringify(sampleBoard));
  const parsedRaw = m.parseWorkBoardImport(JSON.stringify(sampleBoard));
  check('导入模型：兼容直接保存的看板对象（无信封）', parsedRaw.ok && JSON.stringify(parsedRaw.board) === JSON.stringify(sampleBoard));
  const parsedEmpty = m.parseWorkBoardImport(JSON.stringify({ version: 1, nextZ: 1, notes: [] }));
  check('导入模型：空看板文件合法（用于清空/迁移）', parsedEmpty.ok && parsedEmpty.board.notes.length === 0);
  const oldBoard = m.normalizeWorkBoard({ version: 1, nextZ: 1, notes: [{ id: 'old-1', text: '旧数据', color: 'blue' }] });
  check('兼容旧数据：缺省尺寸/图钉/连线时补为 240×auto / false / 空数组', oldBoard.board.notes[0].w === 240 && oldBoard.board.notes[0].h === 0 && oldBoard.board.notes[0].pinned === false && Array.isArray(oldBoard.board.links) && oldBoard.board.links.length === 0);
  const sized = m.normalizeWorkBoard({ version: 1, notes: [
    { id: 's1', text: '小宽超高', w: 50, h: 9999 },
    { id: 's2', text: '坏尺寸', w: 'bad', h: -5 },
    { id: 's3', text: '太宽太矮', w: 800, h: 10 }
  ] });
  check('便签尺寸模型：宽高按最小/最大值收敛（200–560 × 140–520），非法/负值回退默认',
    sized.board.notes[0].w === m.MIN_NOTE_WIDTH && sized.board.notes[0].h === m.MAX_NOTE_HEIGHT
    && sized.board.notes[1].w === m.DEFAULT_NOTE_WIDTH && sized.board.notes[1].h === 0
    && sized.board.notes[2].w === m.MAX_NOTE_WIDTH && sized.board.notes[2].h === m.MIN_NOTE_HEIGHT);
  const linkBoard = m.normalizeWorkBoard({ version: 1, nextZ: 3, notes: [
    { id: 'a', text: 'A', color: 'blue', x: 0.2, y: 0.2, z: 1 },
    { id: 'b', text: 'B', color: 'mint', x: 0.7, y: 0.6, z: 2 }
  ], links: [
    { id: 'l1', from: 'a', to: 'b', createdAt: 10 },
    { id: 'l2', from: 'b', to: 'a', createdAt: 20 },
    { id: 'l1', from: 'a', to: 'b', createdAt: 30 },
    { id: 'l3', from: 'a', to: 'a', createdAt: 40 },
    { id: 'l4', from: 'a', to: '不存在', createdAt: 50 },
    null
  ] });
  check('连线模型：只保留两端存在、非自连、id/无向对不重复的连线（保留图钉字段）',
    linkBoard.board.links.length === 1 && linkBoard.board.links[0].id === 'l1' && linkBoard.board.links[0].from === 'a' && linkBoard.board.links[0].to === 'b' && linkBoard.board.links[0].createdAt === 10
    && linkBoard.issues.includes('duplicate-link') && linkBoard.issues.includes('invalid-link') && linkBoard.board.notes[0].pinned === false && linkBoard.board.notes[1].pinned === false);
  const madeLink = m.makeWorkLink({ id: 'link-z', from: 'a', to: 'b', now: 123 });
  check('连线模型：新建连线字段完整', madeLink.id === 'link-z' && madeLink.from === 'a' && madeLink.to === 'b' && madeLink.createdAt === 123);
  const parsedDirty = m.parseWorkBoardImport(JSON.stringify({ version: 1, nextZ: 1, notes: [
    { id: 'a', text: 'x'.repeat(4100), color: 'mint', x: 2, y: -1, z: 1 },
    { id: 'a', text: '重复', color: 'blue', x: 0.5, y: 0.5, z: 2 },
    { id: 'b', text: '   ', color: 'blue', x: 0.5, y: 0.5, z: 3 }
  ] }));
  check('导入模型：保留有效便签并记录清洗警告（截断/重复/无效）',
    parsedDirty.ok && parsedDirty.board.notes.length === 1 && parsedDirty.board.notes[0].text.length === m.MAX_NOTE_TEXT && parsedDirty.board.notes[0].x === 1 && parsedDirty.board.notes[0].y === 0 && parsedDirty.warnings.includes('truncated-note') && parsedDirty.warnings.includes('duplicate-id') && parsedDirty.warnings.includes('invalid-note'));
  const badImports = [
    ['', '文件内容为空'],
    ['{oops', '不是有效的 JSON 文件'],
    ['[]', '文件格式不正确'],
    [JSON.stringify({ app: 'OtherApp', kind: 'work-board', board: { version: 1, notes: [] } }), '不是 OMOnewtab 工作便签导出文件'],
    [JSON.stringify({ version: 2, notes: [] }), '文件来自更新版本'],
    [JSON.stringify({ version: 1 }), '缺少便签列表'],
    [JSON.stringify({ version: 1, notes: Array.from({ length: 101 }, (_, i) => ({ id: 'n' + i, text: 'x' })) }), '超过上限'],
    [JSON.stringify({ version: 1, notes: [{ id: '', text: '无效' }] }), '没有可导入的有效便签']
  ];
  let badAll = true;
  const badDetails = [];
  for (const [text, expected] of badImports) {
    const r = m.parseWorkBoardImport(text);
    if (r.ok || !r.error.includes(expected)) { badAll = false; badDetails.push({ expected, got: r }); }
  }
  check('导入模型：非法 JSON / 错应用 / 未来版本 / 缺字段 / 超上限 / 全无效 均明确拒绝', badAll, JSON.stringify(badDetails).slice(0, 300));
}

// —— 全局右上角设置入口：打开页内设置弹窗（静态结构断言，交互在后文设置区测试） ——
{
  check('设置按钮结构：title + aria-label', /<button id="workSettings"[^>]*title="设置"[^>]*aria-label="打开设置"/.test(html));
  check('设置按钮全局固定右上角（position: fixed + top/right + z-index 950）',
    /\.work-settings\s*\{[^}]*position:\s*fixed[^}]*top:\s*clamp\([^}]*right:\s*clamp\([^}]*z-index:\s*950/.test(css));
  check('设置按钮 36px 热区 + 可见焦点样式',
    /\.work-settings\s*\{[^}]*width:\s*36px[^}]*height:\s*36px/.test(css)
    && /\.work-settings:focus-visible\s*\{[^}]*outline:/.test(css));
  check('设置弹窗带 dialog 语义与完整表单项',
    /<div id="settingsMask"[^>]*class="modal-mask hidden"/.test(html)
    && /id="settingsTitle"/.test(html)
    && /role="dialog" aria-modal="true" aria-labelledby="settingsTitle"/.test(html)
    && ['setSearchBookmarks', 'setFaviconCdn', 'setToolSource', 'setWorkFolder', 'setSurfaceFolder', 'setInnerFolder', 'setReset', 'setCancel', 'setSave'].every(id => html.includes('id="' + id + '"'))
    && !/id="setSearchEngine"|id="setRecentDays"|最近添加/.test(html));
  check('设置弹窗三个工具文件夹改为下拉选择',
    /<select id="setWorkFolder" aria-label="首页工具文件夹"><\/select>/.test(html)
    && /<select id="setSurfaceFolder"[^>]*><\/select>/.test(html)
    && /<select id="setInnerFolder"[^>]*><\/select>/.test(html));
  check('齿轮改为页内弹窗，不再跳转扩展选项页', !/openOptionsPage/.test(read('../newtab.js')) && !/options\.html/.test(read('../newtab.js')));
  check('设置弹窗有自适应宽度与既有配色样式', /\.settings-modal\s*\{[^}]*width:\s*560px/.test(css) && /\.settings-row\s*\{[^}]*grid-template-columns:\s*168px/.test(css));
}

// —— 启动只发一次 getTree（4 个面板 + 书签列表共用） ——
check('启动 getTree 次数 = 1', treeCalls === 1, String(treeCalls));
check('工具A 面板已渲染', byId.get('workTools').children.length > 0, String(byId.get('workTools').children.length));
check('工具B 面板已渲染', byId.get('privateTools').children.length > 0, String(byId.get('privateTools').children.length));
{
  const toggle = byId.get('privateModeToggle');
  check('私人页默认表模式：隐藏开关为空心（aria-pressed=false）、面板标题指向表模式文件夹',
    t.getPrivateMode() === 'surface' && toggle.getAttribute('aria-pressed') === 'false'
    && toggle.getAttribute('aria-label') === '切换到里模式' && !toggle.classList.contains('is-inner')
    && byId.get('privateToolsTitle').textContent === '工具B', byId.get('privateToolsTitle').textContent);
  await t.setPrivateMode('inner');
  check('切到里模式：写入 chrome.storage.local、开关变实心并即时切换文件夹标题',
    t.getPrivateMode() === 'inner' && localValues[t.PRIVATE_MODE_KEY] === 'inner'
    && toggle.getAttribute('aria-pressed') === 'true' && toggle.getAttribute('aria-label') === '切换到表模式'
    && toggle.classList.contains('is-inner')
    && byId.get('privateToolsTitle').textContent === '工具C', byId.get('privateToolsTitle').textContent);
  await t.loadPrivateMode();
  check('重新打开页面（loadPrivateMode）读回上次选择的里模式', t.getPrivateMode() === 'inner' && toggle.getAttribute('aria-pressed') === 'true' && toggle.classList.contains('is-inner'));
  localValues[t.PRIVATE_MODE_KEY] = 'surface';
  storageChangeListeners.forEach(fn => fn({ [t.PRIVATE_MODE_KEY]: { newValue: 'surface' } }, 'local'));
  await tick();
  check('其他标签页切换表/里模式时当前页跟随更新', t.getPrivateMode() === 'surface' && toggle.getAttribute('aria-pressed') === 'false' && !toggle.classList.contains('is-inner') && byId.get('privateToolsTitle').textContent === '工具B');
  check('表/里模式非法值回退表模式', t.normalizePrivateMode('inner') === 'inner' && t.normalizePrivateMode('bogus') === 'surface' && t.normalizePrivateMode(undefined) === 'surface');
}
// —— renderTree 的 force 语义 ——
const before = treeCalls;
t.renderTree(false);
await tick();
check('renderTree(false) 复用已有树', treeCalls === before, String(treeCalls - before));
t.renderTree(true);
await tick();
check('renderTree(true) 重新取树', treeCalls === before + 1, String(treeCalls - before));

// favicon 隐私默认：在线图标补全关闭 → 本地缓存失败直接首字母占位，不做任何 CDN 请求
check('faviconCdn 默认关闭', t.settings.faviconCdn === false, String(t.settings.faviconCdn));
{
  const wrapOff = new FakeEl();
  const imgOff = new FakeEl('img');
  imgOff.parentElement = wrapOff;
  wrapOff.appendChild(imgOff);
  t.fallbackToCdn(imgOff, 'https://private.example/x');
  check('关闭时本地失败直接换首字母占位', wrapOff.children[0] && wrapOff.children[0].className === 'bm-ico-fallback' && wrapOff.children[0].textContent === 'P', wrapOff.children[0] && (wrapOff.children[0].className + '/' + wrapOff.children[0].textContent));
  check('关闭时不向 CDN 发请求', !imgOff.src && (imgOff._listeners.error || []).length === 0, String(imgOff.src));
}

// favicon 降级链路（仅当用户主动开启「在线图标补全」）：cravatar.cn → icon.horse → 首字母
t.settings.faviconCdn = true;
const wrap = new FakeEl();
const img = new FakeEl('img');
img.parentElement = wrap;
wrap.appendChild(img);
t.fallbackToCdn(img, 'https://example.com/x');
check('第一级 cravatar.cn', String(img.src).includes('cravatar.cn'), String(img.src));
check('stage=1', img.dataset.stage === '1', img.dataset.stage);
img._listeners.error.at(-1)();
check('第二级 icon.horse', String(img.src).includes('icon.horse'), String(img.src));
check('stage=2', img.dataset.stage === '2', img.dataset.stage);
img._listeners.error.at(-1)();
check('第三级换成首字母占位', wrap.children[0] && wrap.children[0].className === 'bm-ico-fallback', wrap.children[0] && wrap.children[0].className);
t.settings.faviconCdn = false;   // 还原默认，后续默认值断言基于真实默认状态

// —— 时钟：日期跨天前不重绘、隐藏时不更新 ——
const dateEl = byId.get('date');
const clockEl = byId.get('clock');
const dateWritesBefore = dateEl._writes || 0;
t.updateClock();
check('同一日期不重复写 DOM', (dateEl._writes || 0) === dateWritesBefore, String((dateEl._writes || 0) - dateWritesBefore));
check('日期文本正确', /年.*月.*日 星期[日一二三四五六]$/.test(dateEl.textContent), dateEl.textContent);
const clockWrites = clockEl._writes || 0;
document.hidden = true;
t.updateClock();
check('页面隐藏时不更新时钟', (clockEl._writes || 0) === clockWrites);
document.hidden = false;

// 列表渲染
const list = byId.get('bookmarkList');
check('列表已渲染', list && list.children.length > 0, list ? String(list.children.length) : 'no list');

// —— 键盘可达 ——
const rows = list.querySelectorAll('.bm-row, .bm-folder-row, .bm-section-head');
const byData = id => rows.find(r => r.dataset.id === id);
const bmA = byData('11');
const folder12 = byData('12');
const head1 = byData('1');
check('列表初始只有一个 Tab 停靠点（首项为分组头）',
  head1 && head1.tabIndex === 0 && bmA && bmA.tabIndex === -1 && folder12 && folder12.tabIndex === -1,
  [head1, bmA, folder12].map(r => r && r.tabIndex).join('/'));
check('书签行 role=link', bmA && bmA.getAttribute('role') === 'link');
check('书签行 aria-label', bmA && /A/.test(bmA.getAttribute('aria-label') || ''), bmA && bmA.getAttribute('aria-label'));
check('文件夹行 role=button', folder12 && folder12.getAttribute('role') === 'button', folder12 && folder12.getAttribute('role'));
check('文件夹默认收起 aria-expanded=false', folder12 && folder12.getAttribute('aria-expanded') === 'false', folder12 && folder12.getAttribute('aria-expanded'));
check('分组头 role=button', head1 && head1.getAttribute('role') === 'button', head1 && head1.getAttribute('role'));
check('分组头默认展开 aria-expanded=true', head1 && head1.getAttribute('aria-expanded') === 'true', head1 && head1.getAttribute('aria-expanded'));

// 回车打开书签
bmA._listeners.keydown[0]({ key: 'Enter', target: bmA, currentTarget: bmA, preventDefault() {}, shiftKey: false });
check('回车打开书签', opened.includes('https://a.com/'), JSON.stringify(opened));

// 文件夹行回车切换展开 + aria 同步
folder12.click();
check('点开后 aria-expanded=true', folder12.getAttribute('aria-expanded') === 'true', folder12.getAttribute('aria-expanded'));
check('展开文件夹写入 localStorage', JSON.parse(storage.get('newtab_expanded')).includes('12'), storage.get('newtab_expanded'));
folder12.click();
check('再点收起 aria-expanded=false', folder12.getAttribute('aria-expanded') === 'false', folder12.getAttribute('aria-expanded'));
check('收起文件夹同步移除存储', !JSON.parse(storage.get('newtab_expanded')).includes('12'), storage.get('newtab_expanded'));

// —— 时间排序：dateAdded 缺失时仍按 id 稳定排序 ——
t.setSortMode('time');
await tick();
const sorted = t.sortFlatItems([{ id: '5' }, { id: '9' }, { id: '7' }]).map(n => n.id);
check('时间排序缺 dateAdded 也有序', sorted.join(',') === '9,7,5', sorted.join(','));
t.setSortMode('default');
await tick();

// —— 多选：全选 / 整组选中 ——
t.enterMultiMode(null);
const ids = t.selectableIds();
check('可选项数量 > 0', ids.length > 0, String(ids.length));
t.toggleSelectAll();
check('全选后数量一致', t.multiSel.size === ids.length, t.multiSel.size + '/' + ids.length);
t.toggleSelectAll();
check('再点全选清空', t.multiSel.size === 0, String(t.multiSel.size));

t.toggleSection('1');
check('分组头整组选中', t.multiSel.has('11') && t.multiSel.has('12'), JSON.stringify([...t.multiSel]));
t.toggleSection('1');
check('再点分组头整组取消', t.multiSel.size === 0, String(t.multiSel.size));
t.exitMultiMode();

// 根分组不可拖拽、子项可拖
check('根分组不可拖动', t.dragValid('1', { mode: 'into', folderId: '2', rowId: '2' }) === false);
check('子项可拖动', t.dragValid('11', { mode: 'into', folderId: '12', rowId: '12' }) === true);
check('isRootId 判定', t.isRootId('1') && !t.isRootId('11'));

// —— 清理掉的死代码不再回来 ——
check('style.css 没有 .wrap 死规则', !/\.wrap\s*\{/.test(css));
check('newtab.js 没有 scrollSnapType', !code.includes('scrollSnapType'));

// —— 响应式：断点必须真的能覆盖到（历史上 @media 里的 .cols 被 .page-work .cols 的优先级压掉过）——
const hasMq = (q) => css.includes('@media (' + q + ')');
check('时钟字号随视口缩放', /\.clock\s*\{[^}]*font-size:\s*var\(--clock\)/.test(css));
check('三栏宽度用 --side-w', /\.page-home \.cols\s*\{[^}]*var\(--side-w\)/.test(css));
check('有窄屏断点 1200px', hasMq('max-width: 1200px'));
check('有窄屏断点 880px', hasMq('max-width: 880px'));
check('有矮屏断点 820px', hasMq('max-height: 820px'));
check('窄屏断点里工作页收成一栏',
  /@media \(max-width: 1200px\)[\s\S]*?\.page-home \.cols\s*\{[^}]*minmax\(0, 1fr\)/.test(css));

// —— 工作页工具列表：列高受限、列表自己滚动（小窗口里靠后的工具要能滚到）——
check('工作页列高按视口计算',
  /\.page-home \.col-main\s*\{[^}]*max-height:\s*calc\(100vh/.test(css));
check('#workTools 是滚动容器',
  /\.page-home #workTools\s*\{[^}]*overflow-y:\s*auto/.test(css));
check('#workTools 在 flex 列里可收缩',
  /\.page-home #workTools\s*\{[^}]*flex:\s*1 1 auto[\s\S]{0,120}?min-height:\s*0/.test(css));
check('#workTools 有可见滚动条样式', /#workTools::-webkit-scrollbar\s*\{\s*width:\s*6px/.test(css));
check('工具列表滚到头不翻页', /scrollable\.closest\('#workTools'\)/.test(code));

// —— 搜索栏只在首页（收藏页、私人页没有）——
check('收藏页与私人页没有搜索框占位', !/id="anchorFavs"|id="anchorPrivate"/.test(html));
check('工作页仍有搜索框', /id="searchWrap"/.test(html));
check('代码不再搬运搜索框', !/syncSearchAnchor|syncSearchToCurrentPage/.test(code));
check('收藏页左右两栏表头同高同基线上缘对齐（52px 高、同下分隔线）',
  /\.ft-head\s*\{[^}]*height:\s*52px[\s\S]*?border-bottom:\s*1px solid/.test(css)
  && /\.page-favs \.favs-main \.list-head\s*\{[^}]*height:\s*52px[\s\S]*?border-bottom:\s*1px solid/.test(css)
  && /\.page-favs \.favs-main \.list-title\s*\{[^}]*font-family:\s*var\(--font-ui\)/.test(css));
const homeHtml = html.slice(html.indexOf('id="pageHome"'), html.indexOf('id="pageWork"'));
check('首页工具区保持单列居中，且已去掉「工作工具」表头',
  !/class="tool-head"|工作工具/.test(homeHtml)
  && /<div id="workTools" class="tool-list"><\/div>/.test(homeHtml)
  && !/\.page-home \.tool-head/.test(css)
  && /\.tool-list\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column[^}]*max-width:\s*420px[^}]*margin:\s*0 auto/.test(css)
  && /\.page-home #workTools\s*\{[^}]*flex:\s*1 1 auto[^}]*overflow-y:\s*auto/.test(css)
  && !/\.page-home #workTools\s*\{[^}]*(max-width:\s*600px|width:\s*100%)/.test(css)
  && /\.tool-item\s*\{[^}]*text-align:\s*left/.test(css)
  && !/\.page-home (?:#workTools|\.tool-list)[^{]*\{[^}]*display:\s*grid/.test(css));
check('首页纵向节奏：时间组紧凑、搜索独立、工具行更轻',
  /\.page-home\s*\{[^}]*--work-top-pad:\s*clamp\(24px,\s*8vh,\s*104px\)/.test(css)
  && /\.date\s*\{[^}]*margin-top:\s*clamp\(4px,\s*0\.6vh,\s*8px\)/.test(css)
  && /\.search-anchor\s*\{[^}]*margin:\s*clamp\(12px,\s*3vh,\s*28px\) 0 clamp\(12px,\s*3\.4vh,\s*32px\)/.test(css)
  && /\.tool-item\s*\{[^}]*padding:\s*6px 12px/.test(css));
const uiFontBlock = (css.match(/\/\* ===== 字体分工[\s\S]*?\n\}/) || [''])[0];
const optionsCss = fs.readFileSync(new URL('../options.css', import.meta.url), 'utf8');
check('字体分工：固定 UI 使用内置 Sarasa UI SC 子集，读取的数据保持系统字体',
  /@font-face\s*\{[^}]*font-family:\s*"Sarasa UI SC";[^}]*url\("fonts\/sarasa-ui-sc-400\.woff2"\)[^}]*font-weight:\s*400 500/.test(css)
  && /@font-face\s*\{[^}]*font-family:\s*"Sarasa UI SC";[^}]*url\("fonts\/sarasa-ui-sc-600\.woff2"\)[^}]*font-weight:\s*600/.test(css)
  && /url\("fonts\/sarasa-ui-sc-400\.woff2"\)/.test(optionsCss) && /url\("fonts\/sarasa-ui-sc-600\.woff2"\)/.test(optionsCss)
  && /--font-ui:\s*"Sarasa UI SC"/.test(css) && /--font-system:\s*system-ui/.test(css)
  && /body\s*\{[^}]*font-family:\s*var\(--font-system\)/.test(css)
  && /body\s*\{[^}]*font-family:\s*var\(--font-ui\)/.test(optionsCss)
  && /\.clock\s*\{[^}]*font-family:\s*var\(--font-ui\)/.test(css)
  && /\.date\s*\{[^}]*font-family:\s*var\(--font-ui\)/.test(css)
  && /\.search::placeholder\s*\{[^}]*font-family:\s*var\(--font-ui\)/.test(css)
  && /\.search-footer \.search-row, \.search-tag\s*\{/.test(uiFontBlock)
  && /\.modal h3, \.form-row label, \.modal-actions \.btn/.test(uiFontBlock)
  && /\.settings-row label, \.settings-hint, \.settings-check, \.settings-status/.test(uiFontBlock)
  && !/\.bm-|\.tool-name|privateTools|workTools|\.search-results/.test(uiFontBlock)
  && /\.row select\s*\{[^}]*font-family:\s*var\(--font-system\)/.test(optionsCss)
  && /\.row select#toolSource\s*\{[^}]*font-family:\s*var\(--font-ui\)/.test(optionsCss)
  && /\.settings-row select#setToolSource\s*\{[^}]*font-family:\s*var\(--font-ui\)/.test(css));
check('已移除普惠体时钟子集及其许可风险，改为 OFL 字体并附许可全文',
  !/PuHuiClock|clock\.woff2|普惠体/.test(html + css + code + optionsCss)
  && fs.existsSync(new URL('../fonts/sarasa-ui-sc-400.woff2', import.meta.url))
  && fs.existsSync(new URL('../fonts/sarasa-ui-sc-600.woff2', import.meta.url))
  && !fs.existsSync(new URL('../fonts/clock.woff2', import.meta.url))
  && /SIL Open Font License, Version 1\.1/.test(fs.readFileSync(new URL('../fonts/LICENSE-SarasaGothic.txt', import.meta.url), 'utf8')));
check('首页键盘焦点可见与占位文字可读性',
  /\.tool-item:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--primary\)[^}]*outline-offset:\s*2px/.test(css)
  && /\.search-clear:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--primary\)/.test(css)
  && /\.search::placeholder\s*\{[^}]*color:\s*var\(--text-sub\)[^}]*opacity:\s*1/.test(css));
check('首页轻质感：背景径向高光 / 搜索框静态微阴影 / 面板与工具微动效',
  /radial-gradient\(ellipse 900px 420px at 50% -60px, rgba\(255, 255, 255, 0\.9\)/.test(css)
  && /\.search\s*\{[^}]*box-shadow:\s*0 4px 16px rgba\(30, 50, 80, 0\.06\)/.test(css)
  && /\.search:focus\s*\{[^}]*border-color:\s*var\(--primary\)[^}]*box-shadow:\s*0 4px 16px rgba\(30, 50, 80, 0\.06\), 0 0 0 4px rgba\(24, 95, 165, 0\.15\)/.test(css)
  && /\.search-panel\s*\{[^}]*animation:\s*searchPanelIn \.14s ease-out/.test(css)
  && /@keyframes searchPanelIn\s*\{[^}]*opacity:\s*0[^}]*translateY\(-4px\)/.test(css)
  && /\.tool-item\s*\{[^}]*transition:\s*background \.14s ease, color \.14s ease/.test(css)
  && /\.tool-item:hover \.tool-tile,\s*\.tool-item:focus-visible \.tool-tile\s*\{[^}]*transform:\s*translateY\(-1px\)/.test(css)
  && /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.tool-item:hover \.tool-tile[\s\S]*?transform:\s*none/.test(css));
check('搜索固定必应：多引擎 / 前缀 / 设置选择 / 引擎标签均已移除',
  !/SEARCH_ENGINES|SEARCH_PREFIXES|syncEngineBadge|engineBadgeReady|searchEngineBadge|search-engine-badge|is-empty/.test(html + code + css)
  && !/searchEngine|setSearchEngine|默认搜索引擎/.test(html + optionsHtml + optionsJs + code)
  && !/google\.com|baidu\.com\/s|duckduckgo|SEARCH_PREFIXES/.test(searchSrc + configSrc)
  && /export const SEARCH_URL = 'https:\/\/www\.bing\.com\/search\?q=';/.test(configSrc)
  && /export function searchHref\(keyword\) \{\s*return SEARCH_URL \+ encodeURIComponent/.test(searchSrc)
  && /export function parseSearchQuery\(raw\) \{[\s\S]*?return \{\s*text: text,\s*keyword: text,\s*openUrl: urlLikeHref\(text\)\s*\};/.test(searchSrc));

// —— 工具文件夹：名字优先、位置兜底（TOOL_SOURCE = 'auto'）——
const toolTree = [{ id: '0', title: '', children: [
  { id: '1', title: '书签栏', children: [
    { id: 'e1', title: '空文件夹', index: 0, children: [] },
    { id: 'f2', title: '工具B', index: 3, children: [{ id: 'a2', title: 'Z', url: 'https://z.com/' }] },
    { id: 'f1', title: '前端', index: 1, children: [{ id: 'a1', title: 'X', url: 'https://x.com/' }] },
    { id: 'bm', title: '直接书签', index: 2, url: 'https://y.com/' },
    { id: 'f3', title: '第三个', index: 4, children: [{ id: 'a3', title: 'W', url: 'https://w.com/' }] },
  ] },
  { id: '2', title: '其他书签', children: [] },
] }];
const toolRoot = toolTree[0];
const barFolders = t.barToolFolders(toolRoot);
check('位置兜底跳过空文件夹与书签', barFolders.map(f => f.id).join(',') === 'f1,f2,f3', barFolders.map(f => f.id).join(','));
check('名字优先：命中「工具B」', t.resolveToolFolder('工具B', 0, toolRoot).id === 'f2');
check('名字没命中时按位置取第 1 个', t.resolveToolFolder('桌面上没有', 0, toolRoot).id === 'f1');
check('位置兜底：第 3 个存在', t.resolveToolFolder('工具C', 2, toolRoot).id === 'f3');
check('位置兜底：越界返回 null', t.resolveToolFolder('工具D', 3, toolRoot) === null);
check('空态提示：找到但没书签', t.toolFolderHint('工具B', 1, { title: '空文件夹', children: [] }).includes('还没有书签'));
check('空态提示：没找到时说明第几个', t.toolFolderHint('工具B', 1, null).includes('第 2 个'));
check('设置默认值：在线图标关闭 / 搜索显示收藏开启 / auto，不含 searchEngine 与最近添加天数',
  !('searchEngine' in t.settings) && !('searchEngine' in t.SETTINGS_DEFAULTS)
  && t.settings.faviconCdn === false && t.settings.searchBookmarks === true && t.SETTINGS_DEFAULTS.searchBookmarks === true
  && t.settings.toolSource === 'auto'
  && !('recentDays' in t.settings) && !('recentDays' in t.SETTINGS_DEFAULTS),
  JSON.stringify(t.settings));
{
  const favStart = html.indexOf('id="pageFavs"');
  const fav = html.slice(favStart, html.indexOf('</section>', favStart));
  const priStart = html.indexOf('id="pagePrivate"');
  const pri = html.slice(priStart, html.indexOf('</section>', priStart));
  check('收藏页（第三页）承载收藏夹管理栏',
    /class="col col-main favs-main"[\s\S]*?id="bookmarkList"[\s\S]*?id="emptyHint"/.test(fav)
    && ['btnNew', 'btnView', 'multiBar', 'sortSel'].every(id => fav.includes('id="' + id + '"'))
    && !/id="privateTools"/.test(fav));
  check('收藏页仿 Edge：左侧文件夹总览 + 右侧当前文件夹内容',
    /class="favs-layout"[\s\S]*?class="favs-sidebar"[\s\S]*?id="folderTree"[\s\S]*?class="col col-main favs-main"/.test(fav)
    && /id="favsTitle"/.test(fav));
  check('私人页（第四页）改为表/里模式切换单个文件夹，收藏夹与最近添加栏已不在私人页',
    /id="privateModeToggle"/.test(pri) && !/privateModeSurface|privateModeInner/.test(pri)
    && /id="privateToolsTitle"/.test(pri) && /id="privateTools"[^>]*class="tool-list"/.test(pri)
    && /class="tool-head"[\s\S]*?id="privateToolsTitle"[\s\S]*?id="privateModeToggle"/.test(pri)
    && !/privateToolsC|col-left|col-right|bookmarkList|multiBar|btnNew/.test(pri)
    && !/rightRecent|最近添加/.test(html) && !/renderRightPanel|renderRecent|recentDays/.test(code));
  check('表/里开关不留文字：标题行右侧只有一个很隐蔽的小圆点（空心=表、实心=里）',
    /<button id="privateModeToggle"[^>]*aria-label="切换到里模式"[^>]*><span class="private-mode-dot" aria-hidden="true"><\/span><\/button>/.test(pri)
    && !/>表<|>里<|private-mode-btn|private-mode-switch/.test(pri + css)
    && /\.private-mode-toggle\s*\{[^}]*width:\s*20px[^}]*opacity:\s*0\.22/.test(css)
    && /\.private-mode-dot\s*\{[^}]*width:\s*5px[^}]*height:\s*5px[^}]*border-radius:\s*50%/.test(css)
    && /\.private-mode-toggle\[aria-pressed="true"\] \.private-mode-dot[^}]*background:\s*currentColor/.test(css));
  check('私人页扩为整页卡片网格：1200px 容器、240px 自适应列、名称+域名两行卡片',
    /\.private-shell\s*\{[^}]*width:\s*100%[^}]*max-width:\s*1200px/.test(css)
    && /\.private-block \.tool-list\s*\{[^}]*display:\s*grid[^}]*repeat\(auto-fill,\s*minmax\(min\(240px,\s*100%\),\s*1fr\)\)[^}]*gap:\s*16px/.test(css)
    && /\.private-card\s*\{[^}]*display:\s*flex[^}]*border-radius:\s*14px/.test(css)
    && /\.private-card-name\s*\{[^}]*text-overflow:\s*ellipsis/.test(css)
    && /\.private-card-host\s*\{/.test(css)
    && /function makePrivateCard/.test(code));
  check('私人页当前文件夹面板独立滚动，并纳入滚轮捕获与链式滚动拦截',
    /\.private-block\s*\{[^}]*overflow-y:\s*auto/.test(css)
    && /\.page-private \.private-block, \.page-favs \.bm-list, \.page-favs #folderTree'/.test(code)
    && /scrollable\.closest\('\.page-private \.private-block'\)/.test(code));
  check('收藏页两栏布局：232px 文件夹栏 + 自适应内容区，两侧各自独立滚动',
    /\.favs-layout\s*\{[^}]*display:\s*grid[^}]*grid-template-columns:\s*232px minmax\(0,\s*1fr\)/.test(css)
    && /\.favs-sidebar\s*\{[^}]*overflow:\s*hidden/.test(css)
    && /#folderTree\s*\{[^}]*overflow-y:\s*auto/.test(css)
    && /\.page-favs \.bm-list\s*\{[^}]*flex:\s*1 1 auto[^}]*overflow-y:\s*auto/.test(css));
  check('左侧文件夹总览支持拖放接收（dragover/drop 移入文件夹 + 高亮）',
    /folderTree\.addEventListener\('dragstart'/.test(code)
    && /folderTree\.addEventListener\('dragover'/.test(code)
    && /folderTree\.addEventListener\('drop'/.test(code)
    && /function treeDropTarget/.test(code)
    && /\.ft-row\.drag-over\s*\{/.test(css));
}

// —— 窄屏（≤880px）走原生滚动：不拦滚轮、不吸附页顶、圆点只做锚点滚动 ——
check('窄屏断点与 CSS 一致', /matchMedia\('\(max-width: 880px\)'\)/.test(code));
check('窄屏断点里收藏列表改原生滚动',
  /@media \(max-width: 880px\)[\s\S]*?\.page-favs \.bm-list\s*\{[^}]*overflow-y:\s*visible/.test(css)
  && /@media \(max-width: 880px\)[\s\S]*?\.favs-layout\s*\{[^}]*grid-template-columns:\s*1fr/.test(css));
check('窄屏断点里恢复滚动条',
  /@media \(max-width: 880px\)[\s\S]*?html::-webkit-scrollbar\s*\{[^}]*display:\s*block/.test(css));
const wheelListeners = windowListeners.wheel || [];
const scrollListeners = windowListeners.scroll || [];
const fakeWheelTarget = { closest: () => null };
mqMatches = true;
check('窄屏模式判定为 true', t.isNarrowMode() === true);
const beforeScroll = scrollToCalls;
let prevented = 0;
for (const w of wheelListeners) {
  w.fn({
    target: fakeWheelTarget, deltaY: 500, clientX: 100, clientY: 100,
    preventDefault() { prevented++; }, stopImmediatePropagation() { prevented += 100; }
  });
}
check('窄屏滚轮不被拦截', prevented === 0, String(prevented));
check('窄屏滚轮不触发翻页',
  scrollToCalls === beforeScroll && !windowObj.__isJumping, String(scrollToCalls - beforeScroll));
scrollListeners.forEach(l => l.fn({}));
check('窄屏滚动不吸附页顶', scrollToCalls === beforeScroll, String(scrollToCalls - beforeScroll));
mqMatches = false;
check('宽屏模式判定为 false', t.isNarrowMode() === false);

// —— prefers-reduced-motion：减少动态效果时翻页直接跳转 ——
check('CSS 支持 prefers-reduced-motion 媒体查询', /@media \(prefers-reduced-motion: reduce\)/.test(css));
check('CSS 在减少动态效果下压缩动画与过渡',
  /@media \(prefers-reduced-motion: reduce\)[\s\S]*?animation-duration:\s*0\.01ms/.test(css)
  && /@media \(prefers-reduced-motion: reduce\)[\s\S]*?transition-duration:\s*0\.01ms/.test(css));
check('JS 检测 prefers-reduced-motion', /matchMedia\('\(prefers-reduced-motion: reduce\)'\)/.test(code));
reducedMatches = true;
const beforeReduced = scrollToCalls;
let preventedWide = 0;
for (const w of wheelListeners) {
  w.fn({
    target: fakeWheelTarget, deltaY: 300, clientX: 600, clientY: 300,
    preventDefault() { preventedWide++; }, stopImmediatePropagation() {}
  });
}
check('减少动态效果时宽屏翻页直接跳转（不走 650ms 缓动）',
  preventedWide >= 1 && scrollToCalls === beforeReduced + 1 && !windowObj.__isJumping,
  JSON.stringify({ preventedWide, deltaScrollTo: scrollToCalls - beforeReduced, jumping: !!windowObj.__isJumping }));
reducedMatches = false;

// —— Esc 逐层关闭：右键菜单 → 弹窗 → 多选，关弹窗不连带退出多选 ——
const pressEsc = () => documentListeners.keydown.forEach(l => l.fn({ key: 'Escape' }));
const modalMaskEl = document.getElementById('modalMask');
const ctxEl = document.getElementById('ctxMenu');
check('初始弹窗/菜单隐藏', modalMaskEl.classList.contains('hidden') && ctxEl.classList.contains('hidden'));
// 场景 1：多选 + 弹窗 → Esc 只关弹窗
t.enterMultiMode('11');
modalMaskEl.classList.remove('hidden');
pressEsc();
check('Esc 关闭弹窗', modalMaskEl.classList.contains('hidden'));
check('Esc 关弹窗后仍在多选模式', document.body.classList.contains('multi-mode') && t.multiSel.has('11'));
pressEsc();
check('再按 Esc 才退出多选', !document.body.classList.contains('multi-mode') && t.multiSel.size === 0);
// 场景 2：菜单优先级最高，Esc 只关菜单
t.enterMultiMode('11');
ctxEl.classList.remove('hidden');
modalMaskEl.classList.remove('hidden');
pressEsc();
check('Esc 先关右键菜单', ctxEl.classList.contains('hidden') && !modalMaskEl.classList.contains('hidden'));
check('Esc 关菜单时保留多选', document.body.classList.contains('multi-mode') && t.multiSel.has('11'));
ctxEl.classList.add('hidden');
modalMaskEl.classList.add('hidden');
t.exitMultiMode();

// —— 页内 Toast + 删除撤销，不再调用原生 confirm/alert ——
check('代码不再调用原生 confirm()', !/\bconfirm\s*\(/.test(code));
check('代码不再调用原生 alert()', !/\balert\s*\(/.test(code));
check('页面有 toastStack 容器', /id="toastStack"/.test(html));
const toastStack = document.getElementById('toastStack');
const nodeA = t.allBookmarks().find(b => b.id === '11');
t.deleteNode(nodeA);
await tick(); await tick();
check('单个删除调用 chrome.bookmarks.remove', bookmarkCalls.remove.includes('11'), JSON.stringify(bookmarkCalls.remove));
const delToast = toastStack.children.find(c => /(^| )toast( |$)/.test(c.className) && /已删除收藏/.test(c.children.map(x => x.textContent).join(' ')));
check('删除后出现带撤销的 Toast', !!delToast && delToast.children.some(c => c.className === 'toast-action' && c.textContent === '撤销'));
const undoBtn = delToast && delToast.children.find(c => c.className === 'toast-action');
if (undoBtn) undoBtn.click();
await tick(); await tick();
const created = bookmarkCalls.create.at(-1);
check('撤销按原父级重建书签', !!created && created.parentId === '1' && created.title === 'A' && created.url === 'https://a.com/', JSON.stringify(created));

bookmarkCalls.removeTree.length = 0;
bookmarkCalls.create.length = 0;
t.deleteNode(tree[0].children[0].children[1]);   // 文件夹「目录」
await tick(); await tick();
check('删除文件夹调用 removeTree', bookmarkCalls.removeTree.includes('12'), JSON.stringify(bookmarkCalls.removeTree));
const folderToast = toastStack.children.at(-1);
const folderUndo = folderToast && folderToast.children.find(c => c.className === 'toast-action');
check('文件夹删除后可撤销', !!folderUndo);
if (folderUndo) folderUndo.click();
await tick(); await tick();
const fCreated = bookmarkCalls.create.at(-1);
check('撤销重建文件夹', !!fCreated && fCreated.parentId === '1' && fCreated.title === '目录' && !fCreated.url, JSON.stringify(fCreated));

bookmarkCalls.remove.length = 0;
bookmarkCalls.removeTree.length = 0;
t.enterMultiMode('11');
t.multiSel.add('12');
t.multiDelete();
await tick(); await tick();
check('多选删除逐项调用', bookmarkCalls.remove.includes('11') && bookmarkCalls.removeTree.includes('12'),
  JSON.stringify({ remove: bookmarkCalls.remove, removeTree: bookmarkCalls.removeTree }));
const multiToast = toastStack.children.at(-1);
check('多选删除 Toast 提示数量', !!multiToast && /已删除 2 项/.test(multiToast.children.map(x => x.textContent).join(' ')));
check('多选删除后退出多选', !document.body.classList.contains('multi-mode'));

t.showToast('请填写名称', { type: 'error' });
const errToast = toastStack.children.at(-1);
check('错误提示用页内 Toast', !!errToast && /toast-error/.test(errToast.className) && errToast.getAttribute('role') === 'alert');

// —— 展开状态持久化：localStorage 读写 + 异常回退 ——
storage.set(t.EXPANDED_KEY, JSON.stringify(['1', '9']));
check('loadExpanded 读取存储的文件夹 id', t.loadExpanded().join(',') === '1,9', t.loadExpanded().join(','));
storage.set(t.EXPANDED_KEY, '{坏数据');
check('存储损坏时回退默认展开', t.loadExpanded().join(',') === '1,2', t.loadExpanded().join(','));
storage.set(t.EXPANDED_KEY, JSON.stringify({ a: 1 }));
check('存储非数组时回退默认展开', t.loadExpanded().join(',') === '1,2', t.loadExpanded().join(','));
check('启动时默认展开书签栏/其他书签', t.expanded.has('1') && t.expanded.has('2'));
t.expanded.add('12');
t.saveExpanded();
check('saveExpanded 写出当前展开集合', JSON.parse(storage.get('newtab_expanded')).includes('12'), storage.get('newtab_expanded'));
t.expanded.delete('12');
storage.delete(t.EXPANDED_KEY);

// —— 命令面板：解析 / 检索 / 键盘交互 ——
const p1 = t.parseSearchQuery('hello world');
check('普通文本按必应搜索（无 engine / prefixed 字段）', p1.keyword === 'hello world' && !p1.openUrl && !('engine' in p1) && !('prefixed' in p1), JSON.stringify(p1));
const p2 = t.parseSearchQuery('github.com');
check('网址输入识别为直接打开', p2.openUrl === 'https://github.com/', JSON.stringify(p2));
const p3 = t.parseSearchQuery('g react hooks');
check('不再解析引擎前缀：文本原样作为必应关键词', p3.keyword === 'g react hooks' && p3.openUrl === '' && !('engine' in p3), JSON.stringify(p3));
const p4 = t.parseSearchQuery('g github.com');
check('带空格的 g 前缀不再当网址直开', p4.openUrl === '', JSON.stringify(p4));
check('搜索 URL 固定拼必应且编码正确（忽略多余参数）', t.searchHref('a b') === 'https://www.bing.com/search?q=a%20b' && t.searchHref('x', 'baidu') === 'https://www.bing.com/search?q=x', t.searchHref('a b'));

const cands = t.buildSearchCandidates();
check('候选包含书签与工具', cands.some(c => c.kind === 'bookmark') && cands.some(c => c.kind === 'tool'), String(cands.length));
check('候选按 URL 去重', new Set(cands.map(c => c.url)).size === cands.length, String(cands.length));
const ranked = t.rankCandidates(cands, 'a');
check('标题完全匹配排最前', ranked[0] && ranked[0].title === 'A', ranked[0] && ranked[0].title);
check('多词 AND 匹配', t.rankCandidates(cands, '邮箱 mail').some(c => c.title === '邮箱') && t.rankCandidates(cands, 'zzzz').length === 0,
  JSON.stringify(t.rankCandidates(cands, '邮箱 mail').map(c => c.title)));
check('结果最多 8 条', t.rankCandidates(cands, 'com').length > 0 && t.rankCandidates(cands, 'com').length <= 8,
  String(t.rankCandidates(cands, 'com').length));
check('搜索框/面板无障碍属性齐全',
  /<input id="search"[^>]*role="combobox"/.test(html) && /aria-controls="searchPanel"/.test(html) && /id="searchPanel"[^>]*role="listbox"/.test(html));

// 用假 DOM 搭出 search-wrap > input + 清空按钮，手动绑定 bindSearch
const searchEl = document.getElementById('search');
const wrapEl = new FakeEl('div');
wrapEl.className = 'search-wrap';
const clearEl = new FakeEl('button');
clearEl.className = 'search-clear hidden';
wrapEl.appendChild(searchEl);
wrapEl.appendChild(clearEl);
searchEl.className = 'search';
searchEl.parentElement = wrapEl;
t.bindSearch(searchEl);
const typeSearch = (v) => { searchEl.value = v; searchEl._listeners.input.forEach(fn => fn({ target: searchEl })); };
const keySearch = (key) => {
  const ev = { key, isComposing: false, prevented: 0, stopped: 0, preventDefault() { this.prevented++; }, stopPropagation() { this.stopped++; } };
  searchEl._listeners.keydown.forEach(fn => fn(ev));
  return ev;
};
const panelEl = document.getElementById('searchPanel');

check('清空状态初始：清空按钮隐藏', clearEl.classList.contains('hidden'));
typeSearch('A');
check('输入内容后显示清空按钮', !clearEl.classList.contains('hidden'));
check('输入后打开面板并高亮第一条本地结果', t.searchState.open && t.searchState.rows[0].type === 'item' && t.searchState.active === 0,
  JSON.stringify(t.searchState.rows.map(r => r.type)));
check('面板已显示且 aria-expanded=true', !panelEl.classList.contains('hidden') && searchEl.getAttribute('aria-expanded') === 'true');
check('结果行 role=option', document.getElementById('searchResults').querySelectorAll('.search-row').some(r => r.getAttribute('role') === 'option'));
const firstTitle = document.getElementById('searchResults').querySelectorAll('.search-title')[0];
check('命中片段用 <mark> 高亮', !!firstTitle && firstTitle.children.some(c => c.tagName === 'MARK'), firstTitle && firstTitle.children.map(c => c.tagName).join(','));
const beforeOpen = opened.length;
keySearch('Enter');
check('回车打开本地第一条结果', opened.length === beforeOpen + 1 && opened.at(-1) === 'https://a.com/', JSON.stringify(opened.slice(-1)));
check('回车后收起面板', panelEl.classList.contains('hidden') && searchEl.getAttribute('aria-expanded') === 'false');

typeSearch('github.com');
check('网址输入默认高亮“打开”行', t.searchState.rows[0].type === 'open' && t.searchState.active === 0, JSON.stringify(t.searchState.rows.map(r => r.type)));
const before2 = opened.length;
keySearch('Enter');
check('网址回车直接打开规范化网址', opened.length === before2 + 1 && opened.at(-1) === 'https://github.com/', JSON.stringify(opened.slice(-1)));

typeSearch('g react');
check('前缀 g 不再切引擎：底部搜索行仍为必应、关键词原样保留',
  t.searchState.rows.at(-1).type === 'search' && t.searchState.rows.at(-1).url === 'https://www.bing.com/search?q=g%20react' && !('engine' in t.searchState.rows.at(-1)),
  JSON.stringify(t.searchState.rows.at(-1)));
const before3 = opened.length;
keySearch('Enter');
check('回车走必应搜索', opened.length === before3 + 1 && opened.at(-1) === 'https://www.bing.com/search?q=g%20react', JSON.stringify(opened.slice(-1)));

typeSearch('com');
check('多结果时默认高亮第一条', t.searchState.active === 0 && t.searchState.rows.length > 1, String(t.searchState.rows.length));
keySearch('ArrowDown');
check('↓ 移动高亮', t.searchState.active === 1, String(t.searchState.active));
keySearch('ArrowUp');
check('↑ 移回第一条', t.searchState.active === 0, String(t.searchState.active));

typeSearch('A');
t.enterMultiMode('11');
const escEv = keySearch('Escape');
check('Esc 收起面板且不穿透', panelEl.classList.contains('hidden') && escEv.stopped === 1 && escEv.prevented === 1, JSON.stringify({ stopped: escEv.stopped, prevented: escEv.prevented }));
check('Esc 收面板后仍在多选模式', document.body.classList.contains('multi-mode'));
t.exitMultiMode();
typeSearch('');
check('清空输入后清空按钮隐藏、面板收起', clearEl.classList.contains('hidden') && panelEl.classList.contains('hidden'));

// —— 搜索时是否显示收藏内容（settings.searchBookmarks）——
t.settings.searchBookmarks = false;
typeSearch('A');
check('关闭「搜索时显示收藏内容」后不出现本地收藏候选，只保留必应搜索行',
  t.searchState.rows.length === 1 && t.searchState.rows[0].type === 'search' && t.searchState.rows[0].url === 'https://www.bing.com/search?q=A',
  JSON.stringify(t.searchState.rows.map(r => r.type)));
const beforeOffEnter = opened.length;
keySearch('Enter');
check('关闭后回车直接走必应搜索', opened.length === beforeOffEnter + 1 && opened.at(-1) === 'https://www.bing.com/search?q=A', JSON.stringify(opened.slice(-1)));
typeSearch('github.com');
check('关闭后网址直达仍保留（打开行 + 必应搜索行）',
  t.searchState.rows.length === 2 && t.searchState.rows[0].type === 'open' && t.searchState.rows[1].type === 'search' && t.searchState.active === 0,
  JSON.stringify(t.searchState.rows.map(r => r.type)) + ' active=' + t.searchState.active);
t.settings.searchBookmarks = true;
typeSearch('A');
check('重新开启后本地收藏候选恢复显示', t.searchState.rows.some(r => r.type === 'item') && t.searchState.active === 0, JSON.stringify(t.searchState.rows.map(r => r.type)));
typeSearch('');

// —— 选项页：chrome.storage.sync 设置读写与即时应用 ——
check('manifest 声明 storage 权限与 options_ui',
  Array.isArray(manifest.permissions) && manifest.permissions.includes('storage')
  && manifest.options_ui && manifest.options_ui.page === 'options.html');
check('选项页含全部配置项',
  ['searchBookmarks', 'faviconCdn', 'toolSource', 'workFolder', 'surfaceFolder', 'innerFolder'].every(id => new RegExp('id="' + id + '"').test(optionsHtml))
  && !/searchEngine|默认搜索引擎|前缀/.test(optionsHtml + optionsJs)
  && !/id="recentDays"|最近添加/.test(optionsHtml));
check('选项页工具文件夹也是下拉选择',
  ['workFolder', 'surfaceFolder', 'innerFolder'].every(id => new RegExp('<select id="' + id + '"></select>').test(optionsHtml)));
check('选项页文件夹下拉来自 chrome.bookmarks.getTree 并保留当前值',
  /chrome\.bookmarks\.getTree/.test(optionsJs) && /collectFolders/.test(optionsJs) && /未在书签中找到/.test(optionsJs));
check('选项页把在线图标保存为布尔值', /faviconCdn:\s*\$\('faviconCdn'\)\.checked/.test(optionsJs) && /faviconCdn\s*=\s*s\.faviconCdn === true/.test(optionsJs));
check('选项页把「搜索时显示收藏内容」保存为布尔值', /searchBookmarks:\s*\$\('searchBookmarks'\)\.checked/.test(optionsJs) && /searchBookmarks\s*=\s*s\.searchBookmarks !== false/.test(optionsJs));
check('选项页只加载外部脚本（无内联脚本）',
  /<script src="options\.js"><\/script>/.test(optionsHtml) && !/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/.test(optionsHtml));
check('选项页读写 chrome.storage.sync', /chrome\.storage\.sync\.get/.test(optionsJs) && /chrome\.storage\.sync\.set/.test(optionsJs));
check('选项页有「退出」按钮（普通按钮，带回到新标签页说明）',
  /<button id="closeBtn"[^>]*type="button"[^>]*>退出<\/button>/.test(optionsHtml) && /id="closeBtn"[^>]*title="回到新标签页"/.test(optionsHtml));
check('退出逻辑：直接 location.replace 回到新标签页，不关闭标签页',
  /function exitOptions\(\)\s*\{\s*location\.replace\(chrome\.runtime\.getURL\('newtab\.html'\)\);/.test(optionsJs)
  && !/window\.close\(/.test(optionsJs)
  && /\$\('closeBtn'\)\.addEventListener\('click', exitOptions\)/.test(optionsJs));

// —— 工作页设置弹窗：打开回填 / 校验 / 保存即时应用 / 恢复默认 / 取消 / Esc / 焦点归还 ——
{
  const mask = byId.get('settingsMask');
  const submitSettings = () => byId.get('settingsForm')._listeners.submit.forEach(fn => fn({ preventDefault() {} }));
  const filed = name => byId.get(name);
  check('设置弹窗初始隐藏', mask.classList.contains('hidden'));
  byId.get('workSettings').focus();
  const openedBefore = opened.length;
  byId.get('workSettings').click();
  check('点齿轮打开设置弹窗并聚焦第一个设置项',
    !mask.classList.contains('hidden') && document.activeElement === byId.get('setSearchBookmarks'));
  check('打开时按当前设置回填表单',
    filed('setToolSource').value === t.settings.toolSource
    && filed('setWorkFolder').value === t.settings.workFolder
    && filed('setFaviconCdn').checked === !!t.settings.faviconCdn
    && filed('setSearchBookmarks').checked === true);
  {
    const workOpts = byId.get('setWorkFolder').children.map(c => ({ v: c.value, t: c.textContent }));
    check('文件夹下拉列出书签里的文件夹（带路径、剔除移动设备、当前值兜底）',
      workOpts.some(o => o.v === '书签栏' && o.t === '书签栏')
      && workOpts.some(o => o.v === '目录' && o.t === '书签栏 / 目录')
      && workOpts.some(o => o.v === '其他书签')
      && !workOpts.some(o => o.v === '移动设备书签')
      && workOpts.some(o => o.v === '工具A' && o.t.includes('未在书签中找到'))
      && byId.get('setWorkFolder').value === '工具A', JSON.stringify(workOpts));
    const cs = t.collectFolderChoices({ children: [
      { id: '1', title: '书签栏', children: [{ id: 'f1', title: '重复', children: [] }, { id: 'f2', title: 'A', children: [] }] },
      { id: '2', title: '其他书签', children: [{ id: 'f3', title: '重复', children: [] }] },
      { id: '3', title: '移动设备书签', children: [{ id: 'f4', title: '设备', children: [] }] }
    ] });
    check('collectFolderChoices 按标题去重（与 findFolder 首次命中一致）并剔除移动设备',
      cs.length === 4 && cs.filter(c => c.title === '重复').length === 1
      && cs.find(c => c.title === 'A').path === '书签栏 / A'
      && !cs.some(c => c.title === '设备'), JSON.stringify(cs));
  }
  check('弹窗内无 openOptionsPage 调用、齿轮未打开新标签', !chrome.runtime.openOptionsPage && opened.length === openedBefore);
  check('默认无设置状态文字', byId.get('setStatus').textContent === '');

  // 空文件夹名：留在弹窗、提示错误、不写存储
  const beforeInvalid = JSON.stringify(syncValues);
  filed('setWorkFolder').value = '';
  submitSettings();
  await tick();
  check('空文件夹名被拒绝：留在弹窗、不改存储',
    !mask.classList.contains('hidden')
    && byId.get('setStatus').textContent.includes('工具文件夹名不能为空')
    && document.activeElement === byId.get('setWorkFolder')
    && JSON.stringify(syncValues) === beforeInvalid);

  // 合法保存：写 storage.sync、就地应用、关闭弹窗、归还焦点、Toast 提示
  const toastBefore = byId.get('toastStack').children.length;
  filed('setSearchBookmarks').checked = false;
  filed('setFaviconCdn').checked = true;
  filed('setToolSource').value = 'name';
  filed('setWorkFolder').value = '目录';
filed('setSurfaceFolder').value = '其他书签';
filed('setInnerFolder').value = '书签栏';
  submitSettings();
  await tick(); await tick(); await tick();
  check('保存设置：写入 chrome.storage.sync 且只写一次干净对象',
JSON.stringify(syncValues) === JSON.stringify({ faviconCdn: true, searchBookmarks: false, workFolder: '目录', surfaceFolder: '其他书签', innerFolder: '书签栏', toolSource: 'name' })
    && !('recentDays' in syncValues) && !('searchEngine' in syncValues),
    JSON.stringify(syncValues));
  check('保存设置：就地更新 settings 并即时生效',
    t.settings.faviconCdn === true && t.settings.searchBookmarks === false && !('searchEngine' in t.settings)
    && t.settings.toolSource === 'name' && t.settings.workFolder === '目录'
  && t.settings.surfaceFolder === '其他书签' && t.settings.innerFolder === '书签栏', JSON.stringify(t.settings));
  check('保存设置：弹窗关闭并归还焦点到齿轮',
    mask.classList.contains('hidden') && document.activeElement === byId.get('workSettings'));
  check('保存设置：弹出已保存 Toast',
    byId.get('toastStack').children.length === toastBefore + 1
    && byId.get('toastStack').children[byId.get('toastStack').children.length - 1].children[0].textContent === '设置已保存');

  // 再次打开：回填已保存值；恢复默认只回填表单，不写存储
  byId.get('workSettings').click();
  check('再次打开回填已保存值',
    filed('setSearchBookmarks').checked === false && filed('setFaviconCdn').checked === true && filed('setWorkFolder').value === '目录');
  byId.get('setReset').click();
  check('恢复默认：只回填默认值到表单，不立即写存储',
    filed('setSearchBookmarks').checked === true && filed('setFaviconCdn').checked === false && filed('setToolSource').value === 'auto'
  && filed('setWorkFolder').value === '工具A' && filed('setSurfaceFolder').value === '工具B'
  && filed('setInnerFolder').value === '工具C'
    && t.settings.faviconCdn === true
    && t.settings.searchBookmarks === false
    && syncValues.faviconCdn === true);

  // 保存默认值，恢复测试前置状态
  submitSettings();
  await tick(); await tick(); await tick();
  check('恢复默认后再保存：写回默认值并关闭弹窗',
    mask.classList.contains('hidden') && t.settings.faviconCdn === false
    && JSON.stringify(syncValues) === JSON.stringify(t.SETTINGS_DEFAULTS), JSON.stringify(syncValues));

  // 取消：不保存改动，关闭弹窗并归还焦点
  byId.get('workSettings').click();
  filed('setSearchBookmarks').checked = false;
  filed('setFaviconCdn').checked = true;
  byId.get('setCancel').click();
  check('取消：不写入存储、关闭弹窗、归还焦点',
    mask.classList.contains('hidden') && t.settings.faviconCdn === false && t.settings.searchBookmarks === true
    && syncValues.faviconCdn === false && document.activeElement === byId.get('workSettings'));

  // Esc 关闭弹窗（最上层）
  byId.get('workSettings').click();
  check('Esc 测试前弹窗已打开', !mask.classList.contains('hidden'));
  documentListeners.keydown.forEach(l => l.fn({ key: 'Escape', preventDefault() {}, stopPropagation() {} }));
  check('Esc 关闭设置弹窗并归还焦点', mask.classList.contains('hidden') && document.activeElement === byId.get('workSettings'));

  // 点击遮罩关闭
  byId.get('workSettings').click();
  const maskEl = byId.get('settingsMask');
  maskEl._listeners.click.forEach(fn => fn({ target: maskEl, currentTarget: maskEl }));
  check('点遮罩关闭设置弹窗', mask.classList.contains('hidden'));

  // 弹窗打开时滚轮只滚弹窗自身，绝不翻页（宽屏 / 窄屏都一样）
  byId.get('workSettings').click();
  const modalBox = new FakeEl();
  modalBox.scrollTop = 0; modalBox.scrollHeight = 800; modalBox.clientHeight = 400;
  const insideModalTarget = { closest: sel => sel === '.modal' ? modalBox : null };
  const outsideModalTarget = { closest: () => null };
  const beforeModalWheel = scrollToCalls;
  let modalWheelPrevented = 0;
  const fireWheel = (target, deltaY) => {
    for (const w of (windowListeners.wheel || [])) {
      w.fn({ target, deltaY, clientX: 600, clientY: 300, preventDefault() { modalWheelPrevented++; }, stopImmediatePropagation() {} });
    }
  };
  fireWheel(insideModalTarget, 200);
  check('设置弹窗内可滚动时：交给弹窗自身滚动，不翻页',
    modalWheelPrevented === 0 && scrollToCalls === beforeModalWheel,
    JSON.stringify({ modalWheelPrevented, deltaScroll: scrollToCalls - beforeModalWheel }));
  modalBox.scrollTop = 400;   // 弹窗滚到底
  fireWheel(insideModalTarget, 200);
  check('设置弹窗内滚到底后继续滚：阻止滚动链，不翻页',
    modalWheelPrevented === 1 && scrollToCalls === beforeModalWheel,
    JSON.stringify({ modalWheelPrevented, deltaScroll: scrollToCalls - beforeModalWheel }));
  fireWheel(outsideModalTarget, 300);
  check('滚轮在设置弹窗遮罩空白处：不翻页、不滚背景',
    modalWheelPrevented === 2 && scrollToCalls === beforeModalWheel,
    JSON.stringify({ modalWheelPrevented, deltaScroll: scrollToCalls - beforeModalWheel }));
  mqMatches = true;   // 窄屏：弹窗打开时同样不滚背景
  fireWheel(outsideModalTarget, 300);
  check('窄屏下设置弹窗打开时滚轮也不滚背后页面', modalWheelPrevented === 3 && scrollToCalls === beforeModalWheel);
  mqMatches = false;
  byId.get('setCancel').click();
  check('滚轮测试后关闭设置弹窗', mask.classList.contains('hidden'));
}

const norm = t.normalizeSettings({ searchEngine: 'google', recentDays: '999', faviconCdn: 'yes', toolSource: 'bad', workFolder: '  ', surfaceFolder: '我的B', innerFolder: '  ', privateFolder: '旧B', toolcFolder: '旧C' });
check('非法设置回退默认，旧数据里的 searchEngine / recentDays / privateFolder / toolcFolder 被忽略',
  !('searchEngine' in norm) && norm.toolSource === 'auto' && !('recentDays' in norm)
  && !('privateFolder' in norm) && !('toolcFolder' in norm)
  && norm.workFolder === '工具A' && norm.surfaceFolder === '我的B' && norm.innerFolder === '工具C' && norm.faviconCdn === false && norm.searchBookmarks === true, JSON.stringify(norm));
check('faviconCdn 只认显式 true', t.normalizeSettings({ faviconCdn: true }).faviconCdn === true && t.normalizeSettings({}).faviconCdn === false);
check('searchBookmarks 默认开启、只认显式 false 关闭', t.normalizeSettings({}).searchBookmarks === true && t.normalizeSettings({ searchBookmarks: false }).searchBookmarks === false);

syncValues.searchEngine = 'google';
syncValues.faviconCdn = true;
syncValues.searchBookmarks = false;
syncValues.toolSource = 'name';
syncValues.workFolder = '我的工作';
const treeCallsBeforeChange = treeCalls;
storageChangeListeners.forEach(fn => fn({ faviconCdn: { newValue: true } }, 'sync'));
await tick(); await tick(); await tick();
check('storage.onChanged 后设置即时生效',
  t.settings.faviconCdn === true && t.settings.searchBookmarks === false && !('searchEngine' in t.settings)
  && t.settings.workFolder === '我的工作' && t.settings.toolSource === 'name', JSON.stringify(t.settings));
check('设置变化会重绘书签列表（图标策略即时生效）', treeCalls === treeCallsBeforeChange + 1, String(treeCalls - treeCallsBeforeChange));
check('搜索始终固定必应（不受旧存储 searchEngine 影响）',
  !('engine' in t.parseSearchQuery('hello')) && t.parseSearchQuery('g hello').keyword === 'g hello'
  && t.searchHref('hello') === 'https://www.bing.com/search?q=hello',
  JSON.stringify(t.parseSearchQuery('hello')));
check('loadSettings 原地更新设置对象', (await t.loadSettings()) === t.settings);

// —— 多选交互：Ctrl/⌘ 点击、Shift 连选、触屏常显操作按钮 ——
const freshRows = () => list.querySelectorAll('.bm-row, .bm-folder-row');
const rowOf = id => freshRows().find(r => r.dataset.id === id);
const fireClick = (row, mods) => {
  const ev = Object.assign({
    target: row, currentTarget: row, prevented: 0, button: 0,
    preventDefault() { this.prevented++; }, stopPropagation() {}, stopImmediatePropagation() {}
  }, mods || {});
  (row._listeners.click || []).forEach(fn => fn(ev));
  return ev;
};
t.exitMultiMode();
const openBefore = opened.length;
fireClick(rowOf('11'), { ctrlKey: true });
check('Ctrl+点击直接进入多选并选中该项', document.body.classList.contains('multi-mode') && t.multiSel.has('11'), JSON.stringify([...t.multiSel]));
check('Ctrl+点击不会打开书签', opened.length === openBefore, String(opened.length - openBefore));
fireClick(rowOf('21'), { shiftKey: true });
check('Shift+点击从锚点连续选中到当前行', ['11', '12', '21'].every(id => t.multiSel.has(id)), JSON.stringify([...t.multiSel]));
fireClick(rowOf('12'), {});
check('多选模式下单击切换选中并更新锚点', !t.multiSel.has('12') && t.multiSel.has('11'), JSON.stringify([...t.multiSel]));
fireClick(rowOf('21'), { shiftKey: true });
check('Shift 连选基于新锚点（12→21）', t.multiSel.has('12') && t.multiSel.has('21'), JSON.stringify([...t.multiSel]));
t.exitMultiMode();
fireClick(rowOf('11'), { metaKey: true });
check('⌘+点击同样直接进入多选', document.body.classList.contains('multi-mode') && t.multiSel.has('11'), JSON.stringify([...t.multiSel]));
t.exitMultiMode();
fireClick(rowOf('21'), { shiftKey: true });
check('非多选状态 Shift+点击进入多选并选中该项', document.body.classList.contains('multi-mode') && t.multiSel.size === 1 && t.multiSel.has('21'), JSON.stringify([...t.multiSel]));
t.exitMultiMode();
const openBefore2 = opened.length;
fireClick(rowOf('11'), {});
check('普通单击仍打开书签', opened.length === openBefore2 + 1 && opened.at(-1) === 'https://a.com/', JSON.stringify(opened.slice(-1)));
check('触屏设备常显操作按钮',
  /@media \(hover: none\)[\s\S]*?\.bm-actions\s*\{[^}]*opacity:\s*1/.test(css));

// —— roving tabindex：整张列表只留一个 Tab 停靠点 ——
t.exitMultiMode();
await t.renderTree(false); await tick(); await tick();
const allItems = () => list.querySelectorAll('.bm-row, .bm-folder-row, .bm-section-head');
const tabStops = () => allItems().filter(r => r.tabIndex === 0).map(r => r.dataset.id);
const itemOf = id => allItems().find(r => r.dataset.id === id);
check('渲染后整张列表只有一个 tabIndex=0', JSON.stringify(tabStops()) === '["1"]', JSON.stringify(tabStops()));
t.focusRovingItem(itemOf('11'));
check('聚焦到书签行后停靠点跟着走', JSON.stringify(tabStops()) === '["11"]', JSON.stringify(tabStops()));
const editBtns = itemOf('11').querySelectorAll('.icon-btn');
check('当前行的编辑/删除按钮可 Tab 到', editBtns.length === 2 && editBtns.every(b => b.tabIndex === 0), String(editBtns.map(b => b.tabIndex)));
const otherBtns = itemOf('21').querySelectorAll('.icon-btn');
check('非当前行的按钮不在 Tab 序列里', otherBtns.length === 2 && otherBtns.every(b => b.tabIndex === -1), String(otherBtns.map(b => b.tabIndex)));
const listKey = (key) => (list._listeners.keydown || []).forEach(fn => fn({ key, preventDefault() {}, target: document.activeElement }));
listKey('ArrowDown');
check('方向键 ↓ 移到下一可见行并同步停靠点', document.activeElement && document.activeElement.dataset.id === '12' && JSON.stringify(tabStops()) === '["12"]', (document.activeElement && document.activeElement.dataset.id) + ' / ' + JSON.stringify(tabStops()));
check('旧行的按钮随焦点移走变为 -1', editBtns.every(b => b.tabIndex === -1), String(editBtns.map(b => b.tabIndex)));
listKey('End');
check('End 跳到最后一个可见行', document.activeElement && document.activeElement.dataset.id === '21' && JSON.stringify(tabStops()) === '["21"]', (document.activeElement && document.activeElement.dataset.id) + ' / ' + JSON.stringify(tabStops()));
listKey('Home');
check('Home 跳到第一行', document.activeElement && document.activeElement.dataset.id === '1' && JSON.stringify(tabStops()) === '["1"]', (document.activeElement && document.activeElement.dataset.id) + ' / ' + JSON.stringify(tabStops()));
t.focusRovingItem(itemOf('21'));
await t.renderTree(false); await tick(); await tick();
check('重绘后仍回到上次聚焦的行', JSON.stringify(tabStops()) === '["21"]' && t.roving.id === '21', JSON.stringify(tabStops()) + ' / ' + t.roving.id);
const folderNow = itemOf('12');
folderNow.click();
check('展开文件夹后仍只有一个停靠点', tabStops().length === 1 && tabStops()[0] === '21', JSON.stringify(tabStops()));
folderNow.click();
check('收起文件夹后仍只有一个停靠点', tabStops().length === 1, JSON.stringify(tabStops()));

// —— 弹窗/菜单无障碍：角色语义、焦点陷阱、焦点归还、圆点热区 ——
check('弹窗声明为模态对话框', /<div class="modal"[^>]*role="dialog"[^>]*aria-modal="true"[^>]*aria-labelledby="modalTitle"/.test(html));
check('右键菜单声明 menu 语义', /id="ctxMenu"[^>]*role="menu"/.test(html));
check('四页翻页圆点带 aria-label 与 aria-current（首页默认高亮）',
  /data-target="pageHome"[^>]*class="active"[^>]*aria-label="首页"[^>]*aria-current="page"/.test(html)
  && /data-target="pageWork"[^>]*aria-label="工作页"/.test(html)
  && /data-target="pageFavs"[^>]*aria-label="收藏页"/.test(html)
  && /data-target="pagePrivate"[^>]*aria-label="私人页"/.test(html));
check('右键新建文件夹只在收藏页生效', /closest\('#pageFavs'\)\) return;/.test(code));
check('纯图标/图标下拉补齐 aria-label', /id="searchClear"[^>]*aria-label="清空搜索"/.test(html) && /id="sortSel"[^>]*aria-label="排序方式"/.test(html));
check('圆点热区 24px、视觉圆点仍 7px',
  /\.page-dots button\s*\{[^}]*width:\s*24px[^}]*height:\s*24px/.test(css)
  && /\.page-dots button::before\s*\{[^}]*width:\s*7px[^}]*height:\s*7px/.test(css));
check('菜单项有 focus-visible 可见焦点', /\.ctx-item:focus-visible\s*\{[^}]*outline:/.test(css));
check('弹窗 Tab 焦点陷阱代码存在', /if \(e\.key === 'Tab'\) \{[\s\S]*?focusables[\s\S]*?modal\.contains\(active\)/.test(code));
check('aria-current 随当前页同步', /setAttribute\('aria-current', 'page'\)/.test(code) && /removeAttribute\('aria-current'\)/.test(code));

// 弹窗焦点归还
t.exitMultiMode();
await t.renderTree(false); await tick(); await tick();
const openerEl = itemOf('11');
openerEl.focus();
t.openModal();
document.getElementById('fldTitle').focus();
t.closeModal();
check('关闭弹窗后焦点回到打开它的元素', document.activeElement === openerEl, document.activeElement && (document.activeElement.dataset.id || document.activeElement.id));
t.focusRovingItem(itemOf('21'));
const hiddenOpener = itemOf('11');
hiddenOpener.focus();
hiddenOpener.offsetParent = null;
t.openModal();
t.closeModal();
check('打开者已隐藏时焦点回落到列表 roving 行', document.activeElement === itemOf('21'), document.activeElement && document.activeElement.dataset.id);
hiddenOpener.offsetParent = {};

// 右键菜单：打开即聚焦第一项、方向键循环、选中/Esc/Tab 关闭并归还焦点
const openerRow = itemOf('11');
openerRow.focus();
let menuActionResult = 0;
t.showMenu(10, 10, [
  { label: '打开', action: () => { menuActionResult++; } },
  '-',
  { label: '删除', action: () => { menuActionResult += 10; } }
], openerRow);
const ctxMenuEl = byId.get('ctxMenu');
let ctxItems = ctxMenuEl.querySelectorAll('.ctx-item');
check('菜单打开后焦点落在第一项', ctxItems.length === 2 && document.activeElement === ctxItems[0] && ctxItems[0].getAttribute('role') === 'menuitem' && ctxMenuEl.querySelectorAll('.ctx-sep')[0].getAttribute('role') === 'separator', String(ctxItems.length));
const menuKey = (key, extra) => (ctxMenuEl._listeners.keydown || []).forEach(fn => fn(Object.assign({ key, preventDefault() {} }, extra || {})));
menuKey('ArrowDown');
check('菜单 ↓ 移到下一项', document.activeElement === ctxItems[1]);
menuKey('ArrowDown');
check('菜单 ↓ 在末项循环回第一项', document.activeElement === ctxItems[0]);
menuKey('ArrowUp');
check('菜单 ↑ 从首项循环到末项', document.activeElement === ctxItems[1]);
menuKey('Home');
check('菜单 Home 到第一项', document.activeElement === ctxItems[0]);
menuKey('End');
check('菜单 End 到末项', document.activeElement === ctxItems[1]);
menuKey('Tab');
check('菜单 Tab 关闭并把焦点还给打开它的行', ctxMenuEl.classList.contains('hidden') && document.activeElement === openerRow, 'hidden=' + ctxMenuEl.classList.contains('hidden'));
openerRow.focus();
t.showMenu(10, 10, [{ label: '打开', action: () => { menuActionResult++; } }], openerRow);
ctxItems = ctxMenuEl.querySelectorAll('.ctx-item');
ctxItems[0].click();
check('选中菜单项执行动作、关闭菜单并归还焦点', menuActionResult === 1 && ctxMenuEl.classList.contains('hidden') && document.activeElement === openerRow, 'action=' + menuActionResult);
openerRow.focus();
t.showMenu(10, 10, [{ label: '打开', action: () => {} }], openerRow);
pressEsc();
check('Esc 关闭菜单并把焦点还给打开它的行', ctxMenuEl.classList.contains('hidden') && document.activeElement === openerRow);

// —— P2 小项：noopener、countBookmarks 记忆化、保存后不重复重绘、scroll-snap 兜底 ——
const openCallsInCode = code.match(/window\.open\(/g) || [];
const openWithNoopener = code.match(/window\.open\([^\n]*'noopener'\)/g) || [];
check('代码中所有 window.open 都带 noopener', openCallsInCode.length >= 5 && openWithNoopener.length === openCallsInCode.length, openCallsInCode.length + '/' + openWithNoopener.length);
check('实际打开链接的调用都传了 noopener 特性', openArgs.length > 0 && openArgs.every(a => a[2] === 'noopener'), JSON.stringify(openArgs.slice(-2)));
const memoTree = { id: 'm1', children: [
  { id: 'm2', url: 'https://x.example' },
  { id: 'm3', children: [
    { id: 'm4', url: 'https://y.example' },
    { id: 'm5', children: [{ id: 'm6', url: 'https://z.example' }] }
  ] }
] };
check('countBookmarks 统计正确', t.countBookmarks(memoTree) === 3, String(t.countBookmarks(memoTree)));
memoTree.children[1].children.push({ id: 'm7', url: 'https://w.example' });
check('countBookmarks 记忆化：同一节点对象只统计一次', t.countBookmarks(memoTree) === 3, String(t.countBookmarks(memoTree)));
check('保存后忽略自身触发的自动刷新（防重复重绘）',
  /selfRefreshUntil = Date\.now\(\) \+ 1000/.test(code)
  && /if \(selfRefreshUntil\) \{[\s\S]*?if \(skip\) return;/.test(code));
check('CSS scroll-snap 兜底只在宽屏启用，动画期间关闭',
  /@media \(min-width: 881px\) \{[\s\S]*?html \{ scroll-snap-type: y proximity; \}[\s\S]*?html\.js-jump \{ scroll-snap-type: none; \}[\s\S]*?\.page \{ scroll-snap-align: start; \}/.test(css));
check('动画翻页期间加 js-jump、结束移除', /classList\.add\('js-jump'\)/.test(code) && /classList\.remove\('js-jump'\)/.test(code));

// —— 本地同步文件夹：纯合并核心 + 内容/布局分离 + 接入断言 ——
{
  const mk = (over) => Object.assign({ version: 1, nextZ: 1, notes: [], links: [] }, over);
  const note = (id, text, updatedAt = 100, z = 1, extra = {}) => Object.assign(
    { id, text, color: 'blue', x: 0.4, y: 0.4, z, w: 240, h: 140, pinned: false, createdAt: 1, updatedAt }, extra);
  const link = (id, from, to, createdAt = 1) => ({ id, from, to, createdAt });
  const base = mk({ notes: [note('a', 'A', 100, 1), note('b', 'B', 100, 2)], links: [link('l1', 'a', 'b')] });
  // 远端未改，本地删除 b → 跟随删除（依赖 b 的连线同时清掉）
  const localDel = mk({ notes: [note('a', 'A', 100, 1)], links: [link('l1', 'a', 'b')] });
  let m = syncCore.mergeWorkBoards(localDel, base, base);
  check('同步合并：基线存在且另一方未改动时删除生效，悬空连线一并去掉', m.notes.length === 1 && m.notes[0].id === 'a' && m.links.length === 0, JSON.stringify(m));
  // 本地删除 b，但远端改了 b → 保留远端编辑
  const remoteEdit = mk({ notes: [note('a', 'A', 100, 1), note('b', 'B-new', 200, 2)], links: [link('l1', 'a', 'b')] });
  m = syncCore.mergeWorkBoards(localDel, remoteEdit, base);
  check('同步合并：删除与编辑冲突时保留较新的编辑', m.notes.some(n => n.id === 'b' && n.text === 'B-new') && m.links.some(l => l.id === 'l1'), JSON.stringify(m.notes));
  // 两端都改同一张 → updatedAt 新者胜
  const localEdit = mk({ notes: [note('a', 'A-local', 300), note('b', 'B', 100)] });
  const remoteEdit2 = mk({ notes: [note('a', 'A-remote', 200), note('b', 'B', 100)] });
  m = syncCore.mergeWorkBoards(localEdit, remoteEdit2, base);
  check('同步合并：两端都编辑同一张便签时取 updatedAt 更新者', m.notes.find(n => n.id === 'a').text === 'A-local' && m.notes.find(n => n.id === 'a').updatedAt === 300);
  // 首次绑定 base 为空：两边取并集，不丢任何一边
  const left = mk({ notes: [note('x', 'X', 50, 3)] });
  const right = mk({ notes: [note('y', 'Y', 60, 4)], links: [] });
  m = syncCore.mergeWorkBoards(left, right, null);
  check('同步合并：首次绑定无基线时两边新增都保留', m.notes.map(n => n.id).sort().join(',') === 'x,y', JSON.stringify(m.notes));
  // 新增/删除连线按基线判断（两端需同时存在，否则按悬空处理）
  const localNoL = mk({ notes: [note('a', 'A', 100), note('b', 'B', 100)] });
  m = syncCore.mergeWorkBoards(localNoL, base, base);
  const unionL = syncCore.mergeWorkBoards(
    mk({ notes: [note('a', 'A', 100), note('b', 'B', 100)], links: [link('ln1', 'a', 'b')] }),
    mk({ notes: [note('a', 'A', 100), note('b', 'B', 100)], links: [link('ln2', 'a', 'b')] }), null);
  check('同步合并：连线删除在基线未改动时生效、两端新增连线并集', m.links.length === 0 && unionL.links.length === 2, JSON.stringify({ m: m.links, u: unionL.links }));
  check('同步合并：boardsEqual 忽略引用，只比内容', syncCore.boardsEqual(base, JSON.parse(JSON.stringify(base))) && !syncCore.boardsEqual(base, remoteEdit));

  // —— 内容与布局分离 ——
  const layoutA = mk({ nextZ: 3, notes: [
    note('a', 'A', 100, 1, { x: 0.1, y: 0.2, w: 300, h: 200, pinned: true }),
    note('b', 'B', 100, 2, { x: 0.8, y: 0.7 })
  ] });
  const layoutB = mk({ notes: [
    note('a', 'A EDIT', 300, 1, { x: 0.9, y: 0.9, w: 240, h: 140, pinned: false }),
    note('b', 'B', 100, 2, { x: 0.1, y: 0.1 })
  ] });
  m = syncCore.mergeWorkBoards(layoutA, layoutB, null);
  const plain = syncCore.boardContent(layoutA);
  check('同步合并只输出内容字段：合并结果与 boardContent 都不带位置/尺寸/层级/图钉',
    m.notes.every(n => !('x' in n) && !('y' in n) && !('w' in n) && !('h' in n) && !('z' in n) && !('pinned' in n))
    && m.notes.find(n => n.id === 'a').text === 'A EDIT'
    && plain.notes.every(n => !('x' in n) && !('y' in n) && !('w' in n) && !('h' in n)), JSON.stringify(m.notes));
  const syncText = syncCore.serializeSyncBoard(m, Date.UTC(2027, 0, 3));
  const syncObj = JSON.parse(syncText);
  check('同步文件为新格式 work-board-content：便签只有 id/text/color/createdAt/updatedAt',
    syncObj.kind === 'work-board-content' && syncObj.app === 'OMOnewtab'
    && syncObj.board.notes.every(n => Object.keys(n).sort().join(',') === 'color,createdAt,id,text,updatedAt'),
    JSON.stringify(syncObj.board.notes[0]));
  const reParsed = syncCore.parseSyncBoard(syncText, 500);
  check('新格式同步文件可解析回同一份内容，且不带布局提示',
    reParsed.ok && syncCore.contentEqual(reParsed.board, m) && reParsed.layoutHints === null);
  const legacyText = JSON.stringify({ app: 'OMOnewtab', kind: 'work-board', exportedAt: 'x', board: layoutA });
  const legacyParsed = syncCore.parseSyncBoard(legacyText, 500);
  check('旧格式同步文件仍可读取：只取内容，布局仅作为新便签的初始摆放提示',
    legacyParsed.ok && legacyParsed.board.notes.every(n => !('x' in n) && !('w' in n))
    && legacyParsed.layoutHints && legacyParsed.layoutHints.get('a').x === 0.1 && legacyParsed.layoutHints.get('a').w === 300);
  check('同步文件解析：拒绝空内容 / 非 JSON / 错误 app / 未来版本',
    !syncCore.parseSyncBoard('').ok && !syncCore.parseSyncBoard('not json').ok
    && !syncCore.parseSyncBoard(JSON.stringify({ app: 'X', board: layoutA })).ok
    && !syncCore.parseSyncBoard(JSON.stringify({ app: 'OMOnewtab', kind: 'work-board-content', board: { version: 99, notes: [] } })).ok);

  // —— 内容套回本机布局 ——
  const canvas = { width: 1160, height: 700 };
  const localC = syncCore.composeLocalBoard(syncCore.boardContent(layoutA), layoutA, null, canvas);
  check('套回本机布局：内容未变时整板完全不变（不会因同步重排本机）', syncCore.boardsEqual(localC, layoutA), JSON.stringify(localC.notes.map(n => [n.id, n.x, n.y, n.w, n.h, n.pinned])));
  const remoteNewer = mk({ notes: [
    note('a', 'A NEW', 300, 1, { x: 0.95, y: 0.95, w: 400, h: 260, pinned: false }),
    note('b', 'B', 100, 2, { x: 0.2, y: 0.6 })
  ] });
  const merged2 = syncCore.mergeWorkBoards(layoutA, remoteNewer, null);
  const comp2 = syncCore.composeLocalBoard(merged2, layoutA, null, canvas);
  const a2 = comp2.notes.find(n => n.id === 'a');
  check('其他设备改正文并挪动位置后：本机只更新正文，位置/尺寸/图钉仍用本机的',
    a2.text === 'A NEW' && a2.updatedAt === 300 && a2.x === 0.1 && a2.y === 0.2 && a2.w === 300 && a2.h === 200 && a2.pinned === true
    && comp2.notes.find(n => n.id === 'b').x === 0.8 && comp2.notes.find(n => n.id === 'b').y === 0.7, JSON.stringify(a2));
  const remoteAdd = mk({ notes: [
    note('a', 'A', 100, 1, { x: 0.1, y: 0.2, w: 300, h: 200, pinned: true }),
    note('b', 'B', 100, 2, { x: 0.8, y: 0.7 }),
    note('c', '新来的', 400, 3, { x: 0.1, y: 0.2, w: 240, h: 140 })
  ] });
  const merged3 = syncCore.mergeWorkBoards(layoutA, remoteAdd, null);
  const comp3 = syncCore.composeLocalBoard(merged3, layoutA, null, canvas);
  const c3 = comp3.notes.find(n => n.id === 'c');
  check('其他设备新增的便签：本机按当前画布自动找空位，不套用远端布局也不压住已有便签',
    !!c3 && c3.text === '新来的' && c3.x >= 0 && c3.x <= 1 && c3.y >= 0 && c3.y <= 1
    && !(c3.x === 0.1 && c3.y === 0.2) && comp3.notes.length === 3 && comp3.nextZ === 4, JSON.stringify(c3));
  const fresh = syncCore.composeLocalBoard(legacyParsed.board, mk({ notes: [], nextZ: 1 }), legacyParsed.layoutHints, canvas);
  check('旧格式文件在全新设备上绑定：按旧文件的布局作为本机初始摆放',
    fresh.notes.length === 2 && fresh.notes.find(n => n.id === 'a').x === 0.1 && fresh.notes.find(n => n.id === 'a').w === 300
    && fresh.notes.every(n => n.pinned === false), JSON.stringify(fresh.notes.map(n => [n.id, n.x, n.y, n.w])));
  // 挪动 / 缩放 / 图钉不应刷新内容时间戳（否则一台挪位置会整张盖掉另一台改的正文）
  const boardCode = read('../src/work-board.js');
  check('挪动/缩放/图钉不再刷新 updatedAt：只在编辑正文/颜色时写入（一处 = now）',
    (boardCode.match(/updatedAt\s*=/g) || []).length === 1 && /n\.updatedAt = now;/.test(boardCode),
    String((boardCode.match(/updatedAt\s*=/g) || []).length));
}
check('本地同步文件夹模块：File System Access + IndexedDB 句柄，不发网络请求',
  /showSaveFilePicker/.test(read('../src/work-file-sync.js'))
  && /showOpenFilePicker/.test(read('../src/work-file-sync.js'))
  && /选择已有同步文件/.test(read('../src/work-file-sync.js'))
  && /新建同步文件/.test(read('../src/work-file-sync.js'))
  && /requestPermission\(\{ mode: 'readwrite' \}\)/.test(read('../src/work-file-sync.js'))
  && /indexedDB/.test(read('../src/work-file-sync.js'))
  && /createWritable/.test(read('../src/work-file-sync.js'))
  && !/fetch\(|XMLHttpRequest|sendBeacon/.test(read('../src/work-file-sync.js'))
  && /WORK_BOARD_IMPORT_MAX_BYTES/.test(read('../src/work-file-sync.js')));
check('工作便签接入本地同步：按钮/状态/自动防抖回写与合并写回 API',
  /id="btnWorkFileSync"/.test(html) && /id="workSyncStatus"/.test(html)
  && /createWorkFileSync\(\{ workBoard, showToast, showMenu \}\)/.test(code)
  && /onBoardChange/.test(read('../src/work-board.js'))
  && /function getBoardForSync/.test(read('../src/work-board.js'))
  && /function applySyncedBoard/.test(read('../src/work-board.js'))
  && /workFileSync\.handleLocalChange\(\)/.test(code)
  && /getBoardForSync/.test(read('../src/work-file-sync.js'))
  && /applySyncedBoard/.test(read('../src/work-file-sync.js'))
  && /\.work-sync-status/.test(css));

console.log(fail.length ? '\n失败: ' + fail.join(', ') : '\n全部通过');
process.exit(fail.length ? 1 : 0);
