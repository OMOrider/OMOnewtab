// 冒烟测试：用假 DOM / 假 chrome 在 Node 里跑真实 newtab.js，验证没有运行时错误。
// 用法：node tools/smoke.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const code = fs.readFileSync(new URL('../newtab.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../style.css', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../newtab.html', import.meta.url), 'utf8');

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
}

const byId = new Map();
const document = {
  hidden: false,
  activeElement: null,
  getElementById(id) { if (!byId.has(id)) { const e = new FakeEl(); e.id = id; byId.set(id, e); } return byId.get(id); },
  createElement(tag) { return new FakeEl(tag); },
  createDocumentFragment() { return new FakeEl('fragment'); },
  querySelectorAll() { return []; },
  addEventListener() {},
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
let treeCalls = 0;
const chrome = {
  runtime: { getURL: p => 'chrome-extension://fake' + p },
  bookmarks: {
    getTree: () => { treeCalls++; return Promise.resolve(tree); },
    create: () => Promise.resolve({}),
    move: () => Promise.resolve({}),
    update: () => Promise.resolve({}),
    remove: () => Promise.resolve(),
    removeTree: () => Promise.resolve(),
    onCreated: { addListener: noop }, onChanged: { addListener: noop },
    onRemoved: { addListener: noop }, onMoved: { addListener: noop },
  },
};

const sandbox = {
  document, chrome, MouseEvent,
  window: { open: (u) => { opened.push(u); }, addEventListener: noop, scrollTo: noop, innerWidth: 1400, innerHeight: 900, location: { href: '' } },
  localStorage: { getItem: () => null, setItem: noop },
  console, confirm: () => true, alert: m => console.log('  [alert]', m),
  setInterval: () => 0, setTimeout: (f) => { f(); return 0; },
  IntersectionObserver: class { constructor(cb) { this.cb = cb; } observe() {} unobserve() {} disconnect() {} },
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  requestAnimationFrame: f => { f(); return 0; },
  matchMedia: () => ({ matches: false, addEventListener: noop, addListener: noop }),
  URL, Date, Math, JSON, Number, String, Object, Array, Set, Map, Promise, encodeURIComponent, decodeURIComponent,
};

vm.createContext(sandbox);
vm.runInContext(code + `
;globalThis.__t = {
  BUILD, viewMode, allBookmarks, rootChildren, fallbackToCdn, dragValid,
  enterMultiMode, exitMultiMode, toggleSelectAll, toggleSection, selectableIds, multiSel,
  renderTree, isRootId, sortFlatItems, setSortMode, updateClock,
  barToolFolders, resolveToolFolder, toolFolderHint
};`, sandbox);

const tick = () => new Promise(r => setImmediate(r));
await tick();
await tick();

const t = sandbox.__t;
const fail = [];
const check = (name, cond, extra = '') => { console.log((cond ? '  OK   ' : '  FAIL ') + name + (extra ? ' — ' + extra : '')); if (!cond) fail.push(name); };

console.log('build =', t.BUILD, '| viewMode =', t.viewMode);
const all = t.allBookmarks().map(b => b.title);
check('移动设备书签被排除', !all.includes('M'), JSON.stringify(all));
check('可见书签数 = 2', all.length === 2, String(all.length));
check('rootChildren 排除 id 3', t.rootChildren().every(c => c.id !== '3'));

// —— 启动只发一次 getTree（4 个面板 + 书签列表共用） ——
check('启动 getTree 次数 = 1', treeCalls === 1, String(treeCalls));
check('工具A 面板已渲染', byId.get('workTools').children.length > 0, String(byId.get('workTools').children.length));
check('工具B 面板已渲染', byId.get('privateTools').children.length > 0, String(byId.get('privateTools').children.length));

// —— renderTree 的 force 语义 ——
const before = treeCalls;
t.renderTree(false);
await tick();
check('renderTree(false) 复用已有树', treeCalls === before, String(treeCalls - before));
t.renderTree(true);
await tick();
check('renderTree(true) 重新取树', treeCalls === before + 1, String(treeCalls - before));

// favicon 降级链路：cravatar.cn → icon.horse → 首字母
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
check('书签行可聚焦', bmA && bmA.tabIndex === 0 && bmA.getAttribute('role') === 'link', bmA && (bmA.tabIndex + '/' + bmA.getAttribute('role')));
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
folder12.click();
check('再点收起 aria-expanded=false', folder12.getAttribute('aria-expanded') === 'false', folder12.getAttribute('aria-expanded'));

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
check('三栏宽度用 --side-w', /\.page-work \.cols\s*\{[^}]*var\(--side-w\)/.test(css));
check('有窄屏断点 1200px', hasMq('max-width: 1200px'));
check('有窄屏断点 880px', hasMq('max-width: 880px'));
check('有矮屏断点 820px', hasMq('max-height: 820px'));
check('窄屏断点里工作页收成一栏',
  /@media \(max-width: 1200px\)[\s\S]*?\.page-work \.cols\s*\{[^}]*minmax\(0, 1fr\)/.test(css));

// —— 工作页工具列表：列高受限、列表自己滚动（小窗口里靠后的工具要能滚到）——
check('工作页列高按视口计算',
  /\.page-work \.col-main\s*\{[^}]*max-height:\s*calc\(100vh/.test(css));
check('#workTools 是滚动容器',
  /\.page-work #workTools\s*\{[^}]*overflow-y:\s*auto/.test(css));
check('#workTools 在 flex 列里可收缩',
  /\.page-work #workTools\s*\{[^}]*flex:\s*1 1 auto[\s\S]{0,120}?min-height:\s*0/.test(css));
check('#workTools 有可见滚动条样式', /#workTools::-webkit-scrollbar\s*\{\s*width:\s*6px/.test(css));
check('工具列表滚到头不翻页', /scrollable\.closest\('#workTools'\)/.test(code));

// —— 搜索栏只在工作页（1.0.9 起私人页没有）——
check('私人页没有搜索框占位', !/id="anchorPrivate"/.test(html));
check('工作页仍有搜索框', /id="searchWrap"/.test(html));
check('代码不再搬运搜索框', !/syncSearchAnchor|syncSearchToCurrentPage/.test(code));
check('私人页标题栏顶对齐（12px 上内边距）',
  /\.page-private \.list-head\s*\{[^}]*padding-top:\s*12px/.test(css));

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
check('TOOL_SOURCE 默认 auto', /const TOOL_SOURCE = 'auto'/.test(code));
check('私人页两块标题可写入真实文件夹名', /id="privateToolsCTitle"/.test(html) && /privateToolsTitle/.test(html));

console.log(fail.length ? '\n失败: ' + fail.join(', ') : '\n全部通过');
process.exit(fail.length ? 1 : 0);
