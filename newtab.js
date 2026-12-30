/* ============================================================
 * OMOnewtab — 核心逻辑
 * 管理浏览器原生收藏夹（chrome.bookmarks），Manifest V3
 * ============================================================ */

/* 构建标记：显示在页面右下角，用于确认浏览器跑的是最新代码 */
const BUILD = '20261230-13';

/* ---------- 小工具 ---------- */
function el(id) { return document.getElementById(id); }

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function hostname(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); }
  catch (e) { return ''; }
}

function colorFor(seed) {
  const palette = ['#185FA5', '#0F6E56', '#993C1D', '#854F0B', '#7F77DD', '#D4537E', '#3B6D11', '#993556'];
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return palette[h % palette.length];
}

/* ---------- 页内 Toast（提示 / 错误 / 删除撤销） ---------- */
const TOAST_MS = 4000;
const TOAST_UNDO_MS = 6000;

function showToast(message, opts) {
  opts = opts || {};
  const stack = el('toastStack');
  const box = document.createElement('div');
  box.className = 'toast' + (opts.type ? ' toast-' + opts.type : '');
  box.setAttribute('role', opts.type === 'error' ? 'alert' : 'status');
  const text = document.createElement('span');
  text.className = 'toast-text';
  text.textContent = message;
  box.appendChild(text);
  let timer = null;
  const close = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (box.parentElement) box.parentElement.removeChild(box);
  };
  if (opts.actionLabel && typeof opts.onAction === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.textContent = opts.actionLabel;
    btn.addEventListener('click', () => { close(); opts.onAction(); });
    box.appendChild(btn);
  }
  stack.appendChild(box);
  timer = setTimeout(close, opts.duration || TOAST_MS);
  return close;
}

/* ---------- 工作页固定工具 ----------
 * 想换成你们的工作工具，改这个数组即可：
 * { name: 显示名称, url: 网址, color: 图标底色（可省略，自动取色） }
 */
const WORK_TOOLS = [
  { name: '邮箱',     url: 'https://mail.qq.com',          color: '#185FA5' },
  { name: '日历',     url: 'https://calendar.tencent.com', color: '#0F6E56' },
  { name: '会议',     url: 'https://meeting.tencent.com',  color: '#7F77DD' },
  { name: '文档',     url: 'https://docs.qq.com',          color: '#3B6D11' },
  { name: '企业微信', url: 'https://work.weixin.qq.com',   color: '#993C1D' },
  { name: '翻译',     url: 'https://fanyi.baidu.com',      color: '#854F0B' }
];

/* ---------- 可配置项（由选项页写入 chrome.storage.sync，这里保留默认值） ----------
 * searchEngine   默认搜索引擎：bing / google / baidu / duckduckgo（搜索框前缀仍可临时切换）
 * recentDays     右侧「最近添加」时间窗（天）
 * faviconCdn     在线图标补全：本地缓存取不到图标时，是否允许向 cravatar.cn / icon.horse
 *                发送书签域名来补全图标；默认 false（只显示首字母占位，不外发域名）
 * workFolder     工作页自动同步的收藏夹名称（在浏览器收藏夹里建同名文件夹放常用工具；
 *                找不到时回退到上面的 WORK_TOOLS 固定列表）
 * privateFolder  私人页左侧栏第一块同步的收藏夹名称（找不到时显示提示）
 * toolcFolder    私人页左侧栏第二块（工具B 下方）同步的收藏夹名称
 * toolSource     工具来源策略：
 *                'auto'     —— 先按名字找，找不到再取书签栏里第 1/2/3 个「有书签」的文件夹
 *                'name'     —— 只按名字找（找不到就回退：工作页用内置列表，私人页显示提示）
 *                'position' —— 只按位置取前三个文件夹，忽略名字
 *                位置兜底只看「书签栏」（书签栏 id '1'）的直接子文件夹，并按显示顺序。 */
const SETTINGS_DEFAULTS = {
  searchEngine: 'bing',
  recentDays: 14,
  faviconCdn: false,
  workFolder: '工具A',
  privateFolder: '工具B',
  toolcFolder: '工具C',
  toolSource: 'auto'
};
const settings = Object.assign({}, SETTINGS_DEFAULTS);

/* 清洗设置：非法值回退默认、天数钳制到 1–365、文件夹名去空白且不能为空 */
function normalizeSettings(raw) {
  const s = Object.assign({}, SETTINGS_DEFAULTS, raw || {});
  const out = {};
  out.searchEngine = SEARCH_ENGINES[s.searchEngine] ? s.searchEngine : SETTINGS_DEFAULTS.searchEngine;
  let days = parseInt(s.recentDays, 10);
  if (!isFinite(days) || days < 1) days = SETTINGS_DEFAULTS.recentDays;
  out.recentDays = Math.min(365, days);
  out.faviconCdn = s.faviconCdn === true;   // 只认显式 true；缺省/非法一律关闭（隐私优先）
  out.workFolder = String(s.workFolder || '').trim() || SETTINGS_DEFAULTS.workFolder;
  out.privateFolder = String(s.privateFolder || '').trim() || SETTINGS_DEFAULTS.privateFolder;
  out.toolcFolder = String(s.toolcFolder || '').trim() || SETTINGS_DEFAULTS.toolcFolder;
  out.toolSource = ['auto', 'name', 'position'].indexOf(s.toolSource) >= 0 ? s.toolSource : SETTINGS_DEFAULTS.toolSource;
  return out;
}

async function loadSettings() {
  try {
    if (!chrome.storage || !chrome.storage.sync) return settings;
    const got = await chrome.storage.sync.get(SETTINGS_DEFAULTS);
    Object.assign(settings, normalizeSettings(got));   // 原地更新，保持对象引用不变
  } catch (e) { /* 读取失败：保持默认/当前值 */ }
  return settings;
}

/* ---------- SVG 图标（静态标记，无内联脚本） ---------- */
const SVG = {
  chevron: '<svg viewBox="0 0 16 16"><path d="M6 4l4 4-4 4" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  folder: '<svg viewBox="0 0 16 16"><path d="M2 3.5h4.2l1.6 2H14v7.2H2z" fill="currentColor" opacity="0.85"/></svg>',
  edit: '<svg viewBox="0 0 16 16"><path d="M11.3 2.3a1.1 1.1 0 0 1 1.6 0l.8.8a1.1 1.1 0 0 1 0 1.6L6 12.4 3 13l.6-3z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
  trash: '<svg viewBox="0 0 16 16"><path d="M3 4h10M6.5 4V2.9c0-.5.4-.9.9-.9h1.2c.5 0 .9.4.9.9V4M4.5 4l.6 8.9c0 .6.5 1.1 1.1 1.1h3.6c.6 0 1.1-.5 1.1-1.1L11.5 4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
  search: '<svg viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10.5 10.5L14 14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  open: '<svg viewBox="0 0 16 16"><path d="M6 3h7v7M13 3L5 11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
};

/* ---------- 时钟 / 日期 ---------- */
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];

let lastDateText = '';   // 日期只在跨天时重绘，不必每秒重建 DOM

function updateClock() {
  if (document.hidden) return;   // 新标签页不在前台时不做无谓更新
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  el('clock').textContent = p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  const dateText = d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日 星期' + WEEK[d.getDay()];
  if (dateText !== lastDateText) {
    lastDateText = dateText;
    el('date').textContent = dateText;
  }
}

/* ---------- 搜索栏 / 命令面板 ---------- */
/* 搜索引擎：默认必应；可用前缀临时切换（前缀后必须跟空格） */
const SEARCH_ENGINES = {
  bing:       { name: '必应',       url: q => 'https://www.bing.com/search?q=' + encodeURIComponent(q) },
  google:     { name: 'Google',     url: q => 'https://www.google.com/search?q=' + encodeURIComponent(q) },
  baidu:      { name: '百度',       url: q => 'https://www.baidu.com/s?wd=' + encodeURIComponent(q) },
  duckduckgo: { name: 'DuckDuckGo', url: q => 'https://duckduckgo.com/?q=' + encodeURIComponent(q) }
};
const SEARCH_PREFIXES = {
  g: 'google', google: 'google',
  bd: 'baidu', baidu: 'baidu',
  bing: 'bing',
  ddg: 'duckduckgo', duckduckgo: 'duckduckgo'
};
const SEARCH_LIMIT = 8;   // 本地结果最多展示条数（底部网页搜索行固定保留）

/* 输入像网址时返回规范化 href，否则返回空串 */
function urlLikeHref(input) {
  try {
    const u = new URL(input);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
  } catch (e) { /* 不是合法 URL，继续判断 */ }
  if (/^[^\s]+\.[^\s]{2,}$/.test(input) && input.indexOf('://') === -1) {
    try { return new URL('https://' + input).href; } catch (e) { return 'https://' + input; }
  }
  return '';
}

function searchHref(keyword, engine) {
  const e = SEARCH_ENGINES[engine] || SEARCH_ENGINES.bing;
  return e.url(String(keyword || '').trim());
}

/* 解析输入：前缀切换引擎；带前缀时不把后半段当网址直接打开 */
function parseSearchQuery(raw) {
  const text = String(raw == null ? '' : raw).trim();
  let engine = settings.searchEngine;
  let keyword = text;
  let prefixed = false;
  const m = text.match(/^(g|google|bd|baidu|bing|ddg|duckduckgo)\s+([\s\S]+)$/i);
  if (m) {
    engine = SEARCH_PREFIXES[m[1].toLowerCase()];
    keyword = m[2].trim();
    prefixed = true;
  }
  return {
    text: text,
    engine: engine,
    keyword: keyword,
    prefixed: prefixed,
    openUrl: prefixed ? '' : urlLikeHref(text)
  };
}

/* 候选数据：书签（含文件夹路径）+ 工具 A/B/C（与各面板同一套解析规则），按 URL 去重（书签优先） */
let searchIndexCache = null;   // { tree, items }：按书签树引用缓存，force 刷新后树对象变化会自动重建

function toolPagesForSearch() {
  if (!bookmarksTree) return [];
  const out = [];
  const add = (name, slot, fallback) => {
    const folder = resolveToolFolder(name, slot);
    const items = folder && folder.children ? folder.children.filter(c => c.url) : [];
    if (items.length) {
      items.forEach(c => out.push({ title: c.title || hostname(c.url) || c.url, url: c.url }));
    } else if (fallback) {
      fallback.forEach(t => out.push({ title: t.name, url: t.url }));
    }
  };
  add(settings.workFolder, 0, WORK_TOOLS);
  add(settings.privateFolder, 1, null);
  add(settings.toolcFolder, 2, null);
  return out;
}

function buildSearchCandidates() {
  if (!bookmarksTree) return [];
  if (searchIndexCache && searchIndexCache.tree === bookmarksTree) return searchIndexCache.items;
  const items = [];
  const seen = new Set();
  const walk = (folder, path) => {
    const here = path ? path + ' / ' + (folder.title || '未命名文件夹') : (folder.title || '未命名文件夹');
    for (const c of (folder.children || [])) {
      if (c.url) {
        if (seen.has(c.url)) continue;
        seen.add(c.url);
        items.push({
          kind: 'bookmark', title: c.title || hostname(c.url) || c.url, url: c.url,
          host: hostname(c.url), folder: here
        });
      } else {
        walk(c, here);
      }
    }
  };
  for (const root of rootChildren()) walk(root, '');
  for (const t of toolPagesForSearch()) {
    if (seen.has(t.url)) continue;
    seen.add(t.url);
    items.push({ kind: 'tool', title: t.title, url: t.url, host: hostname(t.url), folder: '工具' });
  }
  searchIndexCache = { tree: bookmarksTree, items: items };
  return items;
}

/* 评分：多词 AND（每个词都要命中 标题/域名/URL）；标题完全相等 > 前缀 > 包含 > 仅域名/URL 命中 */
function scoreCandidate(item, terms) {
  const title = (item.title || '').toLowerCase();
  const host = (item.host || '').toLowerCase();
  const url = (item.url || '').toLowerCase();
  for (const t of terms) {
    if (title.indexOf(t) === -1 && host.indexOf(t) === -1 && url.indexOf(t) === -1) return 0;
  }
  const full = terms.join(' ');
  if (title === full) return 4;
  if (title.indexOf(full) === 0) return 3;
  if (title.indexOf(full) !== -1) return 2;
  return 1;
}

function rankCandidates(items, keyword) {
  const terms = String(keyword || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const scored = [];
  for (let i = 0; i < items.length; i++) {
    const s = scoreCandidate(items[i], terms);
    if (s > 0) scored.push({ score: s, i: i, item: items[i] });
  }
  scored.sort((a, b) => (b.score - a.score) || (a.i - b.i));
  return scored.slice(0, SEARCH_LIMIT).map(x => x.item);
}

/* 标题命中高亮：只生成文本节点和 <mark>，不拼 innerHTML */
function appendHighlighted(parent, text, terms) {
  const src = String(text == null ? '' : text);
  const lower = src.toLowerCase();
  const hit = new Array(src.length).fill(false);
  for (const t of terms) {
    if (!t) continue;
    let from = 0;
    while (from <= lower.length - t.length) {
      const at = lower.indexOf(t, from);
      if (at === -1) break;
      for (let k = at; k < at + t.length; k++) hit[k] = true;
      from = at + t.length;
    }
  }
  let i = 0;
  while (i < src.length) {
    const on = hit[i];
    let j = i + 1;
    while (j < src.length && hit[j] === on) j++;
    const seg = src.slice(i, j);
    if (on) {
      const mark = document.createElement('mark');
      mark.className = 'search-hit';
      mark.textContent = seg;
      parent.appendChild(mark);
    } else {
      const plain = document.createElement('span');
      plain.textContent = seg;
      parent.appendChild(plain);
    }
    i = j;
  }
}

const searchState = { open: false, rows: [], active: -1, parsed: null };

function hideSearchPanel() {
  const panel = el('searchPanel');
  if (!panel || panel.classList.contains('hidden')) return;
  panel.classList.add('hidden');
  el('searchResults').innerHTML = '';
  el('searchFooter').innerHTML = '';
  const input = el('search');
  input.setAttribute('aria-expanded', 'false');
  if (input.removeAttribute) input.removeAttribute('aria-activedescendant');
  searchState.open = false;
  searchState.rows = [];
  searchState.active = -1;
}

function updateSearchActive() {
  const panel = el('searchPanel');
  const rows = panel.querySelectorAll('.search-row');
  rows.forEach((r, i) => {
    r.classList.toggle('active', i === searchState.active);
    r.setAttribute('aria-selected', String(i === searchState.active));
  });
  el('search').setAttribute('aria-activedescendant', 'search-row-' + searchState.active);
}

function makeSearchRow(row, idx, terms) {
  const item = row.item;
  const rowEl = document.createElement('div');
  rowEl.className = 'search-row' + (idx === searchState.active ? ' active' : '')
    + (row.type === 'open' ? ' search-row-action' : '')
    + (row.type === 'search' ? ' search-row-search' : '');
  rowEl.id = 'search-row-' + idx;
  rowEl.setAttribute('role', 'option');
  rowEl.setAttribute('aria-selected', String(idx === searchState.active));

  const ico = document.createElement('span');
  ico.className = 'search-ico';
  const main = document.createElement('span');
  main.className = 'search-main';
  const title = document.createElement('span');
  title.className = 'search-title';
  const sub = document.createElement('span');
  sub.className = 'search-sub';

  if (row.type === 'open') {
    ico.innerHTML = SVG.open;
    title.textContent = '打开 ' + row.url;
    sub.textContent = '直接访问';
  } else if (row.type === 'search') {
    ico.innerHTML = SVG.search;
    title.textContent = '用 ' + SEARCH_ENGINES[row.engine].name + ' 搜索 “' + row.keyword + '”';
  } else {
    const img = document.createElement('img');
    img.className = 'search-ico-img';
    img.alt = '';
    img.loading = 'lazy';
    img.src = faviconSrc(item.url);
    img.addEventListener('error', () => fallbackToCdn(img, item.url), { once: true });
    ico.appendChild(img);
    appendHighlighted(title, item.title, terms);
    sub.textContent = item.host + (item.folder ? ' · ' + item.folder : '');
  }
  main.appendChild(title);
  if (sub.textContent) main.appendChild(sub);
  rowEl.appendChild(ico);
  rowEl.appendChild(main);
  if (row.type === 'item' && item.kind === 'tool') {
    const tag = document.createElement('span');
    tag.className = 'search-tag';
    tag.textContent = '工具';
    rowEl.appendChild(tag);
  }
  rowEl.addEventListener('mousedown', e => e.preventDefault());   // 点结果时不让输入框先失焦
  rowEl.addEventListener('mousemove', () => {
    if (searchState.active !== idx) { searchState.active = idx; updateSearchActive(); }
  });
  rowEl.addEventListener('click', () => activateSearchRow(idx));
  return rowEl;
}

function paintSearchPanel(terms) {
  const results = el('searchResults');
  const footer = el('searchFooter');
  results.innerHTML = '';
  footer.innerHTML = '';
  searchState.rows.forEach((row, idx) => {
    const rowEl = makeSearchRow(row, idx, terms);
    if (row.type === 'search') footer.appendChild(rowEl);
    else results.appendChild(rowEl);
  });
  updateSearchActive();
}

function renderSearchPanel() {
  const input = el('search');
  const parsed = parseSearchQuery(input.value);
  const rows = [];
  if (parsed.text) {
    if (parsed.openUrl) rows.push({ type: 'open', url: parsed.openUrl });
    const key = parsed.keyword;
    if (key) {
      rankCandidates(buildSearchCandidates(), key).forEach(item => rows.push({ type: 'item', item: item }));
    }
    const kw = key || parsed.text;
    rows.push({ type: 'search', engine: parsed.engine, keyword: kw, url: searchHref(kw, parsed.engine) });
  }
  searchState.parsed = parsed;
  if (!rows.length) { hideSearchPanel(); return; }
  // 默认高亮：打开网址行 > （显式前缀：底部搜索行） > 第一条本地结果 > 底部搜索行
  let active = rows.findIndex(r => r.type === 'open');
  if (active < 0) {
    if (parsed.prefixed) {
      active = rows.length - 1;   // 用户明确输入了 g/bd/bing/ddg 前缀：默认走对应引擎搜索
    } else {
      active = rows.findIndex(r => r.type === 'item');
      if (active < 0) active = rows.length - 1;
    }
  }
  searchState.rows = rows;
  searchState.active = active;
  searchState.open = true;
  const terms = (parsed.keyword || '').toLowerCase().split(/\s+/).filter(Boolean);
  paintSearchPanel(terms);
  el('searchPanel').classList.remove('hidden');
  input.setAttribute('aria-expanded', 'true');
}

function activateSearchRow(idx) {
  const row = searchState.rows[idx];
  if (!row) return;
  const url = row.type === 'item' ? row.item.url : row.url;
  if (!url) return;
  window.open(url, '_blank', 'noopener');
  hideSearchPanel();
}

/* ---------- Favicon 降级链路 ----------
 * 1) 浏览器缓存图标 chrome-extension://<id>/_favicon/（本地，始终启用）
 * 2) 仅当设置 faviconCdn=true（选项页「在线图标补全」，默认关闭）时：
 *    国内 CDN cravatar.cn → 海外 CDN icon.horse，请求只带书签域名
 * 3) 域名首字母彩色占位（本地，永远可用） */
function faviconSrc(url) {
  const u = new URL(chrome.runtime.getURL('/_favicon/'));
  u.searchParams.set('pageUrl', url);
  u.searchParams.set('size', '32');
  return u.href;
}

/* 依次尝试的 CDN：国内优先，再海外 */
const ICON_CDNS = [
  d => 'https://cravatar.cn/favicon/api/index.php?url=' + encodeURIComponent(d),
  d => 'https://icon.horse/icon/' + encodeURIComponent(d)
];

/* 本地与 CDN 都失败（或用户未开启在线图标）时，换成域名首字母彩色占位 */
function showLetterPlaceholder(img, domain) {
  const wrap = img.parentElement;
  if (!wrap) return;
  const fb = document.createElement('span');
  fb.className = 'bm-ico-fallback';
  fb.style.background = colorFor(domain || '?');
  fb.textContent = (domain[0] || '?').toUpperCase();
  wrap.replaceChild(fb, img);
}

function fallbackToCdn(img, url) {
  const domain = hostname(url);
  // 隐私默认：未开启「在线图标补全」时不向任何第三方 CDN 发请求，直接用本地占位
  if (!settings.faviconCdn) {
    showLetterPlaceholder(img, domain);
    return;
  }
  const stage = Number(img.dataset.stage || 0);   // 已经失败的 CDN 个数
  if (stage >= ICON_CDNS.length) {
    showLetterPlaceholder(img, domain);
    return;
  }
  img.dataset.stage = String(stage + 1);
  img.src = ICON_CDNS[stage](domain);
  img.addEventListener('error', () => fallbackToCdn(img, url), { once: true });
}

/* ---------- 收藏夹：状态与渲染 ---------- */
let bookmarksTree = null;
let treePromise = null;
/* saveModal 保存后会自己重绘列表：短时间内忽略这次保存触发的书签事件防抖刷新，避免重复重绘 */
let selfRefreshUntil = 0;

/* 收藏树共用一次 getTree：多个面板同时初始化时只发一个请求；
 * force=true 用于数据已经变过、必须拿最新树的场景。 */
function loadTree(force) {
  if (!treePromise || force) {
    treePromise = chrome.bookmarks.getTree().then(t => (bookmarksTree = t[0]));
  }
  return treePromise;
}
/* 已展开的文件夹 id：持久化到 localStorage，新开标签页保持上次的展开/收起状态。
 * 没有存过或数据损坏时回退默认：展开书签栏（1）和其他书签（2）。 */
const EXPANDED_KEY = 'newtab_expanded';

function loadExpanded() {
  try {
    const raw = localStorage.getItem(EXPANDED_KEY);
    if (raw != null) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return arr.map(String);
    }
  } catch (e) { /* 读不到或 JSON 损坏：回退默认 */ }
  return ['1', '2'];
}

function saveExpanded() {
  try { localStorage.setItem(EXPANDED_KEY, JSON.stringify([...expanded])); } catch (e) { /* 忽略 */ }
}

const expanded = new Set(loadExpanded());

/* 书签计数记忆化：按节点对象缓存，同一棵树里每个分组/文件夹只递归统计一次 */
const countCache = new WeakMap();
function countBookmarks(node) {
  if (!node) return 0;
  const cached = countCache.get(node);
  if (cached !== undefined) return cached;
  let n = 0;
  for (const c of (node.children || [])) {
    if (c.url) n++;
    else n += countBookmarks(c);
  }
  countCache.set(node, n);
  return n;
}

/* 浏览器根节点：书签栏 / 其他书签 / 移动设备书签（不可删除、不可改名） */
const ROOT_IDS = ['1', '2', '3'];
function isRootId(id) { return ROOT_IDS.includes(String(id)); }

/* 行内键盘：回车/空格=主操作，Delete=删除，F2=重命名，Shift+F10/菜单键=右键菜单 */
function rowKey(e, primary, node) {
  if (e.target !== e.currentTarget) return;   // 行内按钮自己处理，不重复触发
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    primary();
    return;
  }
  if (isRootId(node.id)) return;              // 根节点只能展开/收起
  if (e.key === 'Delete') {
    e.preventDefault();
    deleteNode(node);
    return;
  }
  if (e.key === 'F2') {
    e.preventDefault();
    openEdit(node);
    return;
  }
  if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    e.currentTarget.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + r.height / 2
    }));
  }
}

/* ---------- 列表键盘导航：roving tabindex ----------
 * 整张收藏列表（分组头 + 书签行 + 文件夹行）只保留一个 Tab 停靠点：
 * 当前行 tabindex=0、其余 -1，用 ↑/↓ 移动时焦点跟着走，重绘后回到上次的行。
 * 每行右侧的编辑/删除按钮也只有当前行能 Tab 到，避免 N 行 × 2 个按钮大量停靠。 */
const ROVING_SEL = '.bm-section-head, .bm-row, .bm-folder-row';
const roving = { id: null };   // 上次聚焦的行（下次 Tab 进列表落在这里）

function rovingItems() {
  const list = el('bookmarkList');
  if (!list) return [];
  return [...list.querySelectorAll(ROVING_SEL)].filter(r => r.offsetParent !== null);
}

function rovingAllItems() {
  const list = el('bookmarkList');
  return list ? [...list.querySelectorAll(ROVING_SEL)] : [];
}

function rovingItemFrom(target) {
  if (!target || typeof target.closest !== 'function') return null;
  return target.closest(ROVING_SEL);
}

/* 把一项设为唯一 Tab 停靠点：其余行（含折叠隐藏的行）与行内按钮全部退出 Tab 序列 */
function setRovingActive(active) {
  rovingAllItems().forEach(item => {
    const isActive = item === active;
    item.tabIndex = isActive ? 0 : -1;
    item.querySelectorAll('.icon-btn').forEach(btn => { btn.tabIndex = isActive ? 0 : -1; });
  });
}

/* 渲染或展开/收起后重新分配：优先回到 roving.id；不在可见列表里就取第一项 */
function applyRovingTabindex() {
  const items = rovingItems();
  if (!items.length) return null;
  let active = roving.id ? items.find(i => i.dataset.id === roving.id) : null;
  if (!active) active = items[0];
  roving.id = active.dataset.id;
  setRovingActive(active);
  return active;
}

/* 把焦点移到某行并让它成为唯一 Tab 停靠点 */
function focusRovingItem(item) {
  if (!item) return;
  roving.id = item.dataset.id;
  setRovingActive(item);
  if (typeof item.focus === 'function') item.focus();
}

function renderBookmarkRow(node, depth) {
  const row = document.createElement('div');
  row.className = 'bm-row';
  row.style.paddingLeft = (8 + depth * 16) + 'px';
  row.dataset.id = node.id;
  row.dataset.url = node.url || '';
  row.dataset.parentId = node.parentId || '';
  row.draggable = true;      // 支持拖到其他文件夹
  row.tabIndex = -1;         // 由 roving tabindex 统一分配（渲染收尾决定唯一停靠点）
  row.setAttribute('role', 'link');

  const icoWrap = document.createElement('span');
  icoWrap.className = 'bm-ico-wrap';
  const img = document.createElement('img');
  img.className = 'bm-ico';
  img.alt = '';
  img.loading = 'lazy';
  img.src = faviconSrc(node.url);
  img.addEventListener('error', () => fallbackToCdn(img, node.url), { once: true });
  icoWrap.appendChild(img);

  const check = document.createElement('span');
  check.className = 'bm-check';
  check.textContent = '✓';

  const title = document.createElement('span');
  title.className = 'bm-title';
  title.textContent = node.title || hostname(node.url) || node.url;
  title.title = node.title || node.url;

  const domain = document.createElement('span');
  domain.className = 'bm-domain';
  domain.textContent = hostname(node.url);
  row.setAttribute('aria-label', title.textContent + (domain.textContent ? '，' + domain.textContent : ''));

  const actions = document.createElement('span');
  actions.className = 'bm-actions';
  const editBtn = document.createElement('button');
  editBtn.className = 'icon-btn edit';
  editBtn.title = '编辑';
  editBtn.setAttribute('aria-label', '编辑');
  editBtn.tabIndex = -1;
  editBtn.innerHTML = SVG.edit;
  const delBtn = document.createElement('button');
  delBtn.className = 'icon-btn danger del';
  delBtn.title = '删除';
  delBtn.setAttribute('aria-label', '删除');
  delBtn.tabIndex = -1;
  delBtn.innerHTML = SVG.trash;
  editBtn.addEventListener('click', e => { e.stopPropagation(); openEdit(node); });
  delBtn.addEventListener('click', e => { e.stopPropagation(); deleteNode(node); });
  actions.append(editBtn, delBtn);

  row.append(check, icoWrap, title, domain, actions);
  row.addEventListener('click', e => {
    if (handleRowSelect(e, node.id)) return;   // 多选 / Ctrl(⌘)+点击 / Shift 连选
    openNode(node, e);
  });
  row.addEventListener('auxclick', e => { if (e.button === 1) { e.preventDefault(); openNode(node, e); } });
  row.addEventListener('keydown', e => rowKey(e, () => (multiMode ? toggleSel(node.id) : openNode(node)), node));
  row.addEventListener('contextmenu', e => {
    e.preventDefault();
    e.stopPropagation();
    if (multiMode) { toggleSel(node.id); return; }   // 多选模式：右键也切换选中
    showMenu(e.clientX, e.clientY, [
      { label: '打开', action: () => { window.location.href = node.url; } },
      { label: '在新标签页打开', action: () => { window.open(node.url, '_blank', 'noopener'); } },
      '-',
      { label: '多选', action: () => enterMultiMode(node.id) },
      '-',
      { label: '编辑', action: () => openEdit(node) },
      { label: '删除', action: () => deleteNode(node), danger: true }
    ], e.currentTarget);
  });
  return row;
}

function renderFolderRow(folder, depth) {
  const wrap = document.createElement('div');
  wrap.className = 'bm-folder';

  const row = document.createElement('div');
  row.className = 'bm-folder-row';
  row.style.paddingLeft = (8 + depth * 16) + 'px';
  row.dataset.id = folder.id;
  row.dataset.parentId = folder.parentId || '';
  row.draggable = true;      // 支持拖到其他文件夹
  row.tabIndex = -1;         // 由 roving tabindex 统一分配
  row.setAttribute('role', 'button');
  const chev = document.createElement('span');
  chev.className = 'chevron';
  chev.innerHTML = SVG.chevron;
  const check = document.createElement('span');
  check.className = 'bm-check';
  check.textContent = '✓';
  const ico = document.createElement('span');
  ico.className = 'bm-folder-ico';
  ico.innerHTML = SVG.folder;
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = folder.title || '未命名文件夹';
  name.title = name.textContent;
  const count = document.createElement('span');
  count.className = 'count';
  count.textContent = countBookmarks(folder);
  row.setAttribute('aria-label', name.textContent + '，共 ' + count.textContent + ' 项');

  const body = document.createElement('div');
  body.className = 'bm-folder-body';
  body.appendChild(renderChildren(folder.children || [], depth + 1));

  row.addEventListener('click', e => {
    if (handleRowSelect(e, folder.id)) return;   // 多选 / Ctrl(⌘)+点击 / Shift 连选
    const willOpen = body.hidden;        // 当前收起 → 点击展开
    body.hidden = !willOpen;
    row.classList.toggle('arrow-down', willOpen);   // 展开 → 箭头向下；收起 → 横向
    row.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) expanded.add(folder.id); else expanded.delete(folder.id);
    saveExpanded();
    applyRovingTabindex();   // 子项可见性变了：重新确认唯一 Tab 停靠点在可见行上
  });
  row.addEventListener('keydown', e => rowKey(e, () => row.click(), folder));
  row.addEventListener('contextmenu', e => {
    e.preventDefault();
    e.stopPropagation();
    if (multiMode) { toggleSel(folder.id); return; }   // 多选模式：右键也切换选中
    showMenu(e.clientX, e.clientY, [
      { label: '在此新建文件夹', action: () => openNew(folder.id) },
      '-',
      { label: '多选', action: () => enterMultiMode(folder.id) },
      '-',
      { label: '重命名', action: () => openEdit(folder) },
      { label: '删除文件夹', action: () => deleteNode(folder), danger: true }
    ], e.currentTarget);
  });

  // 按记忆的展开状态渲染（与顶层分组一致，刷新后保持）
  const defaultOpen = expanded.has(folder.id);
  body.hidden = !defaultOpen;
  row.classList.toggle('arrow-down', defaultOpen);
  row.setAttribute('aria-expanded', String(defaultOpen));

  row.append(check, chev, ico, name, count);
  wrap.append(row, body);
  return wrap;
}

function renderChildren(children, depth) {
  const frag = document.createDocumentFragment();
  for (const c of children) {
    if (c.url) frag.appendChild(renderBookmarkRow(c, depth));
    else frag.appendChild(renderFolderRow(c, depth));
  }
  return frag;
}

function renderSection(rootChild) {
  const section = document.createElement('div');
  section.className = 'bm-section';
  section.dataset.id = rootChild.id;

  const head = document.createElement('div');
  head.className = 'bm-section-head';
  head.dataset.id = rootChild.id;
  head.draggable = true;     // 支持拖到另一个顶级分组
  head.tabIndex = -1;        // 由 roving tabindex 统一分配
  head.setAttribute('role', 'button');
  const chev = document.createElement('span');
  chev.className = 'chevron';
  chev.innerHTML = SVG.chevron;
  const ico = document.createElement('span');
  ico.className = 'bm-folder-ico';
  ico.innerHTML = SVG.folder;
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = rootChild.title || '未命名文件夹';
  const count = document.createElement('span');
  count.className = 'count';
  count.textContent = countBookmarks(rootChild);
  head.setAttribute('aria-label', name.textContent + '，共 ' + count.textContent + ' 项');

  const body = document.createElement('div');
  body.className = 'bm-section-body';
  body.appendChild(renderChildren(rootChild.children || [], 0));

  head.append(chev, ico, name, count);
  head.addEventListener('click', () => {
    if (multiMode) { toggleSection(rootChild.id); return; }   // 多选模式：整组选中/取消
    const willOpen = body.hidden;        // 当前收起 → 点击展开
    body.hidden = !willOpen;
    head.classList.toggle('arrow-down', willOpen);   // 展开 → 箭头向下；收起 → 横向
    head.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) expanded.add(rootChild.id); else expanded.delete(rootChild.id);
    saveExpanded();
    applyRovingTabindex();   // 子项可见性变了：重新确认唯一 Tab 停靠点在可见行上
  });
  head.addEventListener('keydown', e => rowKey(e, () => head.click(), rootChild));
  head.addEventListener('contextmenu', e => {
    e.preventDefault();
    e.stopPropagation();
    showMenu(e.clientX, e.clientY, [
      { label: '在此新建文件夹', action: () => openNew(rootChild.id) }
    ], e.currentTarget);
  });

  // 按记忆的展开状态渲染
  const defaultOpen = expanded.has(rootChild.id);
  body.hidden = !defaultOpen;
  head.classList.toggle('arrow-down', defaultOpen);   // 展开 → 箭头向下；收起 → 横向
  head.setAttribute('aria-expanded', String(defaultOpen));

  section.append(head, body);
  return section;
}

/* 显示模式：group=分组（文件夹结构）/ flat=平铺（所有书签扁平列出） */
let viewMode = localStorage.getItem('newtab_view_mode') === 'flat' ? 'flat' : 'group';
/* 平铺排序：default=树顺序 / name=名称 / time=时间（最新在前） */
let sortMode = localStorage.getItem('newtab_sort_mode') || 'default';

function updateViewBtn() {
  el('btnView').textContent = viewMode === 'flat' ? '平铺' : '分组';   // 显示当前模式
  el('sortSel').classList.toggle('hidden', viewMode !== 'flat');   // 排序仅平铺模式可用
  el('sortSel').value = sortMode;
}

function toggleViewMode() {
  viewMode = viewMode === 'flat' ? 'group' : 'flat';
  try { localStorage.setItem('newtab_view_mode', viewMode); } catch (e) { /* 忽略 */ }
  updateViewBtn();
  renderTree();
}

function setSortMode(mode) {
  sortMode = mode;
  try { localStorage.setItem('newtab_sort_mode', sortMode); } catch (e) { /* 忽略 */ }
  renderTree();
}

/* 递归收集所有书签（按树顺序，跨文件夹） */
function collectAllBookmarks(node, out) {
  for (const c of (node.children || [])) {
    if (c.url) out.push(c);
    else collectAllBookmarks(c, out);
  }
  return out;
}

/* 参与展示的根分组：跳过「移动设备书签」(id 3)，它只在单台设备上有效 */
function rootChildren() {
  const kids = (bookmarksTree && bookmarksTree.children) || [];
  return kids.filter(c => c.id !== '3');
}

/* 全部可见书签（按树顺序，跨文件夹） */
function allBookmarks() {
  return collectAllBookmarks({ children: rootChildren() }, []);
}

/* 平铺排序：默认（树顺序）/ 名称 / 时间（最新在前） */
function sortFlatItems(items) {
  if (sortMode === 'name') {
    return items.slice().sort((a, b) => (a.title || a.url || '').localeCompare(b.title || b.url || '', 'zh'));
  }
  if (sortMode === 'time') {
    // 极少数书签没有 dateAdded（同步/API 创建），用 id 当序，保证顺序确定而不是全并列
    const stamp = n => Number(n.dateAdded) || Number(n.id) || 0;
    return items.slice().sort((a, b) => stamp(b) - stamp(a));
  }
  return items;   // default：保持树顺序
}

function renderTree(force) {
  // 首次加载复用共用请求；之后每次重绘都强制取最新数据（调用方已刷新过时可传 false）
  return loadTree(force === undefined ? !!bookmarksTree : force).then(() => {
    const list = el('bookmarkList');
    const keepScroll = list.scrollTop;   // 列表就是滚动容器，重建前先记住位置
    list.innerHTML = '';
    const frag = document.createDocumentFragment();
    let total = 0;
    if (viewMode === 'flat') {
      // 平铺视图：所有书签扁平列出，无文件夹结构
      const items = sortFlatItems(allBookmarks());
      total = items.length;
      for (const n of items) frag.appendChild(renderBookmarkRow(n, 0));
    } else {
      for (const child of rootChildren()) {
        if (child.children && child.children.length) {
          frag.appendChild(renderSection(child));
          total += countBookmarks(child);
        }
      }
    }
    list.appendChild(frag);
    list.scrollTop = keepScroll;         // 重建后还原，避免列表跳回顶部
    applyRovingTabindex();               // 整张列表只留一个 Tab 停靠点（优先回到上次聚焦的行）
    el('emptyHint').classList.toggle('hidden', total > 0);
  }).catch(err => {
    el('bookmarkList').innerHTML = '<div class="empty-hint">读取收藏失败：' + esc(err.message) + '</div>';
  });
}

function openNode(node) {
  if (!node.url) return;
  window.open(node.url, '_blank', 'noopener');   // 点击收藏始终在新标签页打开，当前页保持不动
}

/* ---------- 增删改 ---------- */
/* 找到某节点的父文件夹（返回树节点；顶层根节点的父级为 null） */
function findParent(node, id) {
  for (const c of (node.children || [])) {
    if (c.id === id) return node;
    if (!c.url) {
      const r = findParent(c, id);
      if (r) return r;
    }
  }
  return null;
}

/* 删除前快照：只保留重建需要的字段（标题/网址/子节点递归），不依赖后续被改动的树对象 */
function snapshotNode(node) {
  return {
    title: node.title || '',
    url: node.url || '',
    children: node.children ? node.children.map(snapshotNode) : undefined
  };
}

/* 把快照节点按原位置重建（返回新建的节点） */
async function restoreNode(snap, parentId, index) {
  const info = { parentId: parentId, title: snap.title };
  if (snap.url) info.url = snap.url;
  if (typeof index === 'number' && index >= 0) info.index = index;
  const created = await chrome.bookmarks.create(info);
  if (!snap.url) {
    let i = 0;
    for (const child of snap.children || []) {
      await restoreNode(child, created.id, i++);
    }
  }
  return created;
}

/* 立即删除若干项（已整理为顶层项，避免父子同时被选时重复删除），并给出可撤销 Toast */
async function deleteEntries(entries, message) {
  if (!entries.length) return;
  const records = entries.map(e => ({
    parentId: e.parentId,
    index: e.index,
    node: snapshotNode(e.node)
  }));
  try {
    for (const e of entries) {
      if (e.node.url) await chrome.bookmarks.remove(e.node.id);
      else await chrome.bookmarks.removeTree(e.node.id);
    }
  } catch (err) {
    showToast('删除失败：' + ((err && err.message) || err), { type: 'error' });
    return;
  }
  showToast(message, {
    actionLabel: '撤销',
    duration: TOAST_UNDO_MS,
    onAction: async () => {
      try {
        for (const r of records) await restoreNode(r.node, r.parentId, r.index);
        showToast('已恢复', { type: 'success' });
      } catch (err) {
        showToast('撤销失败：' + ((err && err.message) || err), { type: 'error' });
      }
    }
  });
}

function deleteNode(node) {
  const label = node.title || hostname(node.url) || node.url || '此项';
  const parent = findParent(bookmarksTree, node.id);
  const entry = {
    node: node,
    parentId: parent ? parent.id : (node.parentId || '1'),
    index: parent ? parent.children.indexOf(node) : -1
  };
  return deleteEntries([entry], node.url
    ? '已删除收藏「' + label + '」'
    : '已删除文件夹「' + label + '」');
}

/* ---------- 多选模式（批量勾选 + 批量删除） ---------- */
let multiMode = false;
const multiSel = new Set();
let multiAnchorId = null;   // Shift 连选的起点（上一次点选的行）

function enterMultiMode(id) {
  multiMode = true;
  multiSel.clear();
  if (id) multiSel.add(id);
  multiAnchorId = id || null;
  document.body.classList.add('multi-mode');
  el('multiBar').classList.remove('hidden');
  el('btnNew').classList.add('hidden');      // 多选模式替代「新建文件夹」按钮
  updateMultiUI();
}

function exitMultiMode() {
  multiMode = false;
  multiSel.clear();
  multiAnchorId = null;
  document.body.classList.remove('multi-mode');
  el('multiBar').classList.add('hidden');
  el('btnNew').classList.remove('hidden');
  updateMultiUI();
}

function toggleSel(id) {
  if (multiSel.has(id)) multiSel.delete(id);
  else multiSel.add(id);
  multiAnchorId = id;
  updateMultiUI();
}

/* 行点击统一入口：
 * - 多选模式下单击 = 切换选中
 * - 任意时刻 Ctrl/⌘+单击 = 直接进入多选并选中该项
 * - Shift+单击 = 进入多选 / 多选模式下从锚点连续选到当前行
 * 返回 true 表示已按多选处理（调用方不再执行打开/展开） */
function handleRowSelect(e, id) {
  const mod = !!(e && (e.ctrlKey || e.metaKey));
  const shift = !!(e && e.shiftKey);
  if (shift) {
    if (e.preventDefault) e.preventDefault();
    if (!multiMode) enterMultiMode(id);
    else selectRangeTo(id);
    return true;
  }
  if (multiMode || mod) {
    if (e && e.preventDefault) e.preventDefault();
    if (multiMode) toggleSel(id);
    else enterMultiMode(id);
    return true;
  }
  return false;
}

/* 多选：当前可见（没被折叠隐藏）的所有行 id */
function selectableIds() {
  const list = el('bookmarkList');
  if (!list) return [];
  return [...list.querySelectorAll('.bm-row, .bm-folder-row')]
    .filter(r => r.offsetParent !== null)
    .map(r => r.dataset.id);
}

/* 多选：Shift+点击 从锚点连续选到目标（加入已有选择，不清空其他已选项） */
function selectRangeTo(id) {
  const ids = selectableIds();
  const a = multiAnchorId ? ids.indexOf(multiAnchorId) : -1;
  const b = ids.indexOf(id);
  if (a < 0 || b < 0) { toggleSel(id); return; }
  const from = Math.min(a, b), to = Math.max(a, b);
  for (let i = from; i <= to; i++) multiSel.add(ids[i]);
  updateMultiUI();
}

/* 多选：点分组头 = 整组选中/取消 */
function toggleSection(sectionId) {
  const list = el('bookmarkList');
  const head = list && list.querySelector('.bm-section-head[data-id="' + sectionId + '"]');
  const sec = head ? head.closest('.bm-section') : null;
  if (!sec) return;
  const ids = [...sec.querySelectorAll('.bm-row, .bm-folder-row')].map(r => r.dataset.id);
  const all = ids.length > 0 && ids.every(id => multiSel.has(id));
  ids.forEach(id => { if (all) multiSel.delete(id); else multiSel.add(id); });
  multiAnchorId = null;
  updateMultiUI();
}

/* 多选：全选 / 全不选 */
function toggleSelectAll() {
  const ids = selectableIds();
  const all = ids.length > 0 && ids.every(id => multiSel.has(id));
  ids.forEach(id => { if (all) multiSel.delete(id); else multiSel.add(id); });
  multiAnchorId = null;
  updateMultiUI();
}

function updateMultiUI() {
  el('multiCount').textContent = '已选 ' + multiSel.size + ' 项';
  const list = el('bookmarkList');
  list.querySelectorAll('.bm-row, .bm-folder-row').forEach(r => {
    r.classList.toggle('multi-selected', multiSel.has(r.dataset.id));
  });
  // 分组头：整组都选中时一起高亮，一眼看出范围
  list.querySelectorAll('.bm-section').forEach(sec => {
    const rows = [...sec.querySelectorAll('.bm-row, .bm-folder-row')];
    const all = rows.length > 0 && rows.every(r => multiSel.has(r.dataset.id));
    const head = sec.querySelector('.bm-section-head');
    if (head) head.classList.toggle('multi-selected', all);
  });
}

/* 多选整理成「顶层项」：祖先也被选中的子项跳过，避免重复删除/恢复 */
function selectedEntries() {
  const entries = [];
  for (const id of multiSel) {
    const n = findNodeById(bookmarksTree, id);
    if (!n) continue;
    const parent = findParent(bookmarksTree, id);
    let covered = false;
    let p = parent;
    while (p) {
      if (multiSel.has(p.id)) { covered = true; break; }
      p = findParent(bookmarksTree, p.id);
    }
    if (covered) continue;
    entries.push({
      node: n,
      parentId: parent ? parent.id : (n.parentId || '1'),
      index: parent ? parent.children.indexOf(n) : -1
    });
  }
  return entries;
}

function multiDelete() {
  if (!multiSel.size) return;
  const entries = selectedEntries();
  exitMultiMode();
  return deleteEntries(entries, '已删除 ' + entries.length + ' 项');
}

const modalState = { mode: 'new', id: null, parentId: '2', isFolder: false };

function collectFolders(node, depth, out) {
  for (const c of (node.children || [])) {
    if (!c.url) {
      out.push({ id: c.id, name: (depth > 0 ? '　'.repeat(depth) : '') + (c.title || '未命名文件夹') });
      collectFolders(c, depth + 1, out);
    }
  }
}

function fillParentOptions() {
  const sel = el('fldParent');
  sel.innerHTML = '';
  if (!bookmarksTree) return;   // 收藏树还没加载好，先不填
  const folders = [];
  const rootNames = { '1': '书签栏', '2': '其他书签' };
  for (const c of rootChildren()) {
    folders.push({ id: c.id, name: rootNames[c.id] || c.title || '未命名文件夹' });
    collectFolders(c, 1, folders);
  }
  for (const f of folders) {
    const o = document.createElement('option');
    o.value = f.id;
    o.textContent = f.name;
    sel.appendChild(o);
  }
  if (folders.some(f => String(f.id) === String(modalState.parentId))) {
    sel.value = modalState.parentId;
  } else {
    sel.value = '2';
    modalState.parentId = '2';
  }
}

function syncModal() {
  const isNew = modalState.mode === 'new';
  const isMove = modalState.mode === 'move';
  el('parentRow').classList.toggle('hidden', !isNew && !isMove);   // 新建/移动：显示位置选择
  el('titleRow').classList.toggle('hidden', isMove);               // 移动：隐藏名称行
  el('urlRow').classList.toggle('hidden', modalState.isFolder || isMove);   // 文件夹/移动：隐藏网址
  if (isNew || isMove) fillParentOptions();
}

let modalOpener = null;   // 打开弹窗前的焦点元素（关闭时归还）

function openModal() {
  // 只在「确实从关闭变为打开」时记录打开者，避免嵌套打开把原始来源覆盖掉
  if (el('modalMask').classList.contains('hidden')) modalOpener = document.activeElement || null;
  el('modalMask').classList.remove('hidden');
}

function closeModal() {
  if (el('modalMask').classList.contains('hidden')) return;
  el('modalMask').classList.add('hidden');
  restoreModalFocus();
}

/* 把焦点还给打开弹窗的元素；它已被删除/隐藏（例如保存后列表重绘）时，
 * 落到列表里当前的 roving 行，避免焦点掉到 body */
function restoreModalFocus() {
  const opener = modalOpener;
  modalOpener = null;
  if (opener && opener.isConnected !== false && typeof opener.focus === 'function' && opener.offsetParent !== null) {
    opener.focus();
    return;
  }
  const active = applyRovingTabindex();
  if (active && typeof active.focus === 'function') active.focus();
}

/* 新建：仅支持新建文件夹 */
function openNew(parentId) {
  modalState.mode = 'new';
  modalState.id = null;
  modalState.parentId = parentId || '2';
  modalState.isFolder = true;
  el('modalTitle').textContent = '新建文件夹';
  el('fldTitle').value = '';
  el('fldUrl').value = '';
  syncModal();
  openModal();
  el('fldTitle').focus();
}

/* 批量移动：把多选中的 N 项移到目标文件夹 */
function openMoveModal() {
  modalState.mode = 'move';
  modalState.id = null;
  modalState.parentId = '2';
  modalState.isFolder = true;
  el('modalTitle').textContent = '移动 ' + multiSel.size + ' 项到';
  el('fldUrl').value = '';
  syncModal();
  openModal();
  el('fldParent').focus();
}

function openEdit(node) {
  modalState.mode = 'edit';
  modalState.id = node.id;
  modalState.isFolder = !node.url;
  el('modalTitle').textContent = modalState.isFolder ? '重命名文件夹' : '编辑收藏';
  el('fldTitle').value = node.title || '';
  el('fldUrl').value = node.url || '';
  syncModal();
  openModal();
  el('fldTitle').focus();
}

function normalizeUrl(raw) {
  let url = (raw || '').trim();
  if (!url) return '';
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(url)) url = 'https://' + url;
  return url;
}

async function saveModal() {
  const title = el('fldTitle').value.trim();
  try {
    if (modalState.mode === 'new') {
      // 新建：仅文件夹
      if (!title) { showToast('请填写名称', { type: 'error' }); el('fldTitle').focus(); return; }
      const parentId = el('fldParent').value;
      selfRefreshUntil = Date.now() + 1000;
      await chrome.bookmarks.create({ parentId: parentId, title: title });
    } else if (modalState.mode === 'move') {
      // 批量移动：选中的 N 项移到目标文件夹
      const parentId = el('fldParent').value;
      for (const id of multiSel) {
        const n = findNodeById(bookmarksTree, id);
        if (n && !n.url && (n.id === parentId || nodeContainsId(n, parentId))) {
          showToast('不能移动到选中的文件夹内部', { type: 'error' });
          return;
        }
      }
      selfRefreshUntil = Date.now() + 1000;
      await Promise.all([...multiSel].map(id => chrome.bookmarks.move(id, { parentId: parentId })));
      exitMultiMode();
    } else {
      const patch = { title: title };
      if (!modalState.isFolder) {
        const url = normalizeUrl(el('fldUrl').value);
        if (!url) { showToast('请填写网址', { type: 'error' }); el('fldUrl').focus(); return; }
        patch.url = url;
      }
      selfRefreshUntil = Date.now() + 1000;
      await chrome.bookmarks.update(modalState.id, patch);
    }
  } catch (err) {
    selfRefreshUntil = 0;
    // 写入失败（例如权限被拒、目标已被删掉）：留在弹窗里，给出提示而不是静默
    showToast('保存失败：' + ((err && err.message) || err), { type: 'error' });
    return;
  }
  // 先等列表按最新数据重绘完，再关弹窗：这样关闭时的焦点归还能落在重建后的那一行
  await renderTree();
  closeModal();
}

/* ---------- 自定义右键菜单 ---------- */
const ctxMenu = el('ctxMenu');
let ctxOpener = null;   // 打开菜单前的焦点元素（Esc/选中后归还）

function showMenu(x, y, items, opener) {
  ctxMenu.innerHTML = '';
  ctxOpener = opener || document.activeElement || null;
  for (const it of items) {
    if (it === '-') {
      const s = document.createElement('div');
      s.className = 'ctx-sep';
      s.setAttribute('role', 'separator');
      ctxMenu.appendChild(s);
      continue;
    }
    const b = document.createElement('button');
    b.className = 'ctx-item' + (it.danger ? ' danger' : '');
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.textContent = it.label;
    b.addEventListener('click', () => { hideMenu({ restoreFocus: true }); it.action(); });
    ctxMenu.appendChild(b);
  }
  ctxMenu.classList.remove('hidden');
  const r = ctxMenu.getBoundingClientRect();
  ctxMenu.style.left = Math.max(4, Math.min(x, window.innerWidth - r.width - 8)) + 'px';
  ctxMenu.style.top = Math.max(4, Math.min(y, window.innerHeight - r.height - 8)) + 'px';
  // 菜单打开后焦点进入第一项：键盘呼出后 ↑/↓/Enter 直接可用
  const first = ctxMenu.querySelector('.ctx-item');
  if (first && typeof first.focus === 'function') first.focus();
}

/* opts.restoreFocus：Esc/选中菜单项/Tab 关闭时把焦点还给打开菜单的行；
 * 点击别处/滚动关闭时不抢焦点（焦点应留在用户刚点的元素上） */
function hideMenu(opts) {
  const wasOpen = !ctxMenu.classList.contains('hidden');
  ctxMenu.classList.add('hidden');
  const opener = ctxOpener;
  ctxOpener = null;
  if (wasOpen && opts && opts.restoreFocus && opener && opener.isConnected !== false && typeof opener.focus === 'function') {
    opener.focus();
  }
}

/* ---------- 工作页：固定工具 + 上下翻页导航 ---------- */
function makeToolItem(url, name) {
  const card = document.createElement('a');
  card.className = 'tool-item';
  card.href = url;
  card.title = url;
  // favicon 图标（加载失败自动回退字母块）
  const tile = document.createElement('span');
  tile.className = 'tool-tile tile-img';
  const img = document.createElement('img');
  img.className = 'bm-ico';
  img.alt = '';
  img.loading = 'lazy';
  img.src = faviconSrc(url);
  img.addEventListener('error', () => fallbackToCdn(img, url), { once: true });
  tile.appendChild(img);
  const label = document.createElement('span');
  label.className = 'tool-name';
  label.textContent = name;
  card.append(tile, label);
  card.addEventListener('click', e => { e.preventDefault(); window.open(url, '_blank', 'noopener'); });
  return card;
}

function renderWorkTools() {
  const grid = el('workTools');
  grid.innerHTML = '';
  for (const t of WORK_TOOLS) {
    grid.appendChild(makeToolItem(t.url, t.name));
  }
}

/* 同步收藏夹「工具A」：以收藏夹内容为准，自动刷新 */
function makeSyncCard(node) {
  return makeToolItem(node.url, node.title || hostname(node.url) || node.url);
}

function findFolder(node, name) {
  for (const c of (node.children || [])) {
    if (!c.url && (c.title || '').trim() === name) return c;
    const r = findFolder(c, name);
    if (r) return r;
  }
  return null;
}

/* 书签栏（id '1'）的直接子文件夹，按显示顺序，只保留至少含一个书签的 */
function barToolFolders(root) {
  const bar = findNodeById(root || bookmarksTree, '1');
  if (!bar || !bar.children) return [];
  return bar.children
    .filter(c => !c.url && (c.children || []).some(x => x.url))
    .sort((a, b) => (Number(a.index) || 0) - (Number(b.index) || 0));
}

/* 取第 slot 个工具文件夹：名字优先、位置兜底 */
function resolveToolFolder(name, slot, root) {
  const tree = root || bookmarksTree;
  if (settings.toolSource !== 'position') {
    const byName = findFolder(tree, name);
    if (byName) return byName;
  }
  if (settings.toolSource !== 'name') return barToolFolders(tree)[slot] || null;
  return null;
}

/* 面板空态提示：区分「没找到文件夹」和「文件夹里没有书签」 */
function toolFolderHint(name, slot, folder) {
  if (folder) return '「' + (folder.title || name) + '」里还没有书签';
  return settings.toolSource === 'name'
    ? '未找到「' + name + '」文件夹'
    : '书签栏里还没有第 ' + (slot + 1) + ' 个带书签的文件夹';
}

function renderWorkFolder() {
  const grid = el('workTools');
  if (!bookmarksTree) {
    loadTree().then(renderWorkFolder);
    return;
  }
  const folder = resolveToolFolder(settings.workFolder, 0);
  const items = folder && folder.children ? folder.children.filter(c => c.url) : [];
  if (!items.length) { renderWorkTools(); return; }   // 文件夹不存在/为空 → 回退固定列表
  grid.innerHTML = '';
  items.forEach(c => grid.appendChild(makeSyncCard(c)));
}

/* 私人页左侧栏：同步第一个工具文件夹，找不到时显示提示 */
function renderPrivateFolder() {
  const box = el('privateTools');
  if (!bookmarksTree) {
    loadTree().then(renderPrivateFolder);
    return;
  }
  const folder = resolveToolFolder(settings.privateFolder, 1);
  const items = folder && folder.children ? folder.children.filter(c => c.url) : [];
  el('privateToolsTitle').textContent = folder ? (folder.title || settings.privateFolder) : settings.privateFolder;
  box.innerHTML = '';
  if (!items.length) {
    const hint = document.createElement('div');
    hint.className = 'empty-hint side';
    hint.textContent = toolFolderHint(settings.privateFolder, 1, folder);
    box.appendChild(hint);
    return;
  }
  items.forEach(c => box.appendChild(makeSyncCard(c)));
}

/* 私人页左侧栏：第二块，同步第二个工具文件夹 */
function renderPrivateFolderC() {
  const box = el('privateToolsC');
  if (!bookmarksTree) {
    loadTree().then(renderPrivateFolderC);
    return;
  }
  const folder = resolveToolFolder(settings.toolcFolder, 2);
  const items = folder && folder.children ? folder.children.filter(c => c.url) : [];
  el('privateToolsCTitle').textContent = folder ? (folder.title || settings.toolcFolder) : settings.toolcFolder;
  box.innerHTML = '';
  if (!items.length) {
    const hint = document.createElement('div');
    hint.className = 'empty-hint side';
    hint.textContent = toolFolderHint(settings.toolcFolder, 2, folder);
    box.appendChild(hint);
    return;
  }
  items.forEach(c => box.appendChild(makeSyncCard(c)));
}

/* ---------- 右侧栏：最近添加（时间窗由设置 recentDays 决定，默认 14 天） ---------- */
function renderRecent() {
  const box = el('rightRecent');
  box.innerHTML = '<div class="tool-head"><span class="list-title">最近添加</span></div>';
  const since = Date.now() - settings.recentDays * 24 * 3600 * 1000;
  const items = allBookmarks()
    .filter(b => b.url && (b.dateAdded || 0) >= since)
    .sort((a, b) => (b.dateAdded || 0) - (a.dateAdded || 0));   // 最新在前
  const list = document.createElement('div');
  list.className = 'tool-list';   // 与左侧工具B 列表同款
  if (!items.length) {
    list.innerHTML = '<div class="empty-hint side">近 ' + settings.recentDays + ' 天暂无收藏</div>';
    box.appendChild(list);
    return;
  }
  for (const n of items) {
    // 与左侧工具B 完全同款的行组件（40px 大图标 + 同间距同悬停）
    list.appendChild(makeToolItem(n.url, n.title || hostname(n.url) || n.url));
  }
  box.appendChild(list);
}

function renderRightPanel() {
  if (!bookmarksTree) {   // 收藏数据未就绪：加载完成后自动重调（与工具A/B模块一致）
    loadTree().then(renderRightPanel);
    return;
  }
  renderRecent();
}

/* ---------- 两页结构：工作页 / 私人页 ---------- */
const PAGES = ['pageWork', 'pagePrivate'];

/* 布局模式：宽屏（>880px）= 纯翻页模式，两页都能装进视口、只有页内容器自己滚；
 * 窄屏（≤880px）= 原生文档滚动（style.css 里三栏堆叠、收藏列表不再限高）。
 * 窄屏下绝不能再拦截滚轮或把滚动吸回页顶，否则长页面的下半部分根本滚不到。
 * 断点必须与 style.css 的 @media (max-width: 880px) 保持一致。 */
const narrowMq = matchMedia('(max-width: 880px)');
function isNarrowMode() { return narrowMq.matches; }

/* 无障碍偏好：用户在系统里开启「减少动态效果」时，翻页不做缓动、直接跳转 */
const reducedMq = matchMedia('(prefers-reduced-motion: reduce)');
function prefersReducedMotion() { return reducedMq.matches; }

/* 当前所在页（离哪个页顶最近） */
function currentPage() {
  let best = PAGES[0];
  let bestD = Infinity;
  for (const id of PAGES) {
    const d = Math.abs(window.scrollY - el(id).offsetTop);
    if (d < bestD) { bestD = d; best = id; }
  }
  return best;
}

// 页面滚动导致所在页变化时（非翻页逻辑的滚动，如恢复位置/键盘滚动），
// 兜底：任何非翻页滚动若停在页之间，自动吸回最近的页顶（纯翻页模式不允许多余位置）
let snapTimer = null;
window.addEventListener('scroll', () => {
  if (window.__isJumping) return;              // 翻页动画中不干预
  if (isNarrowMode()) return;                  // 窄屏走原生滚动，不吸附页顶
  clearTimeout(snapTimer);
  snapTimer = setTimeout(() => {
    const tops = PAGES.map(id => el(id).offsetTop);
    let target = 0, best = Infinity;
    for (const t of tops) {
      const d = Math.abs(window.scrollY - t);
      if (d < best) { best = d; target = t; }
    }
    if (Math.abs(window.scrollY - target) > 2) window.scrollTo(0, target);
  }, 120);
}, { passive: true });

function setupPageNav() {
  const pageWork = el('pageWork');
  const pagePrivate = el('pagePrivate');

  // 底部指示点：点击跳页，滚动时高亮当前页
  const nav = el('pageNav');
  const setActiveDot = targetId => {
    nav.querySelectorAll('button').forEach(b => {
      const on = b.dataset.target === targetId;
      b.classList.toggle('active', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
  };
  nav.querySelectorAll('button').forEach(btn => {
    btn.addEventListener('click', () => {
      setActiveDot(btn.dataset.target);
      jump(el(btn.dataset.target));
    });
  });
  const obs = new IntersectionObserver(entries => {
    entries.forEach(en => {
      if (en.isIntersecting) setActiveDot(en.target.id);
    });
  }, { threshold: 0.4 });
  obs.observe(pageWork);
  obs.observe(pagePrivate);

  // 侧边栏/收藏夹列表/右侧栏滚轮统一处理（捕获阶段）：源头截断 + 滚到头时取消默认行为
  // （关键：不 preventDefault 时浏览器会把滚动「链式传导」到页面，绕过所有 JS 逻辑）
  window.addEventListener('wheel', e => {
    if (isNarrowMode()) return;   // 窄屏：不拦截，交给浏览器原生滚动
    const side = e.target.closest('.page-private .col-left .side-block, .page-private .bm-list, .page-private .col-right');
    if (!side) return;
    e.stopImmediatePropagation();
    if (lock) { e.preventDefault(); return; }   // 翻页动画中：内部容器也不滚（否则落地时列表已被误滚）
    const canUp = side.scrollTop > 0 && e.deltaY < 0;
    const canDown = side.scrollTop < side.scrollHeight - side.clientHeight - 1 && e.deltaY > 0;
    if (!canUp && !canDown) e.preventDefault();   // 滚到头：禁止滚动链，页面不跟着动
  }, { capture: true, passive: false });

  // 侧边栏水平带 rect：缓存一份，与调试可视化共用（避免视觉与逻辑不一致），resize 时刷新
  let sideRect = null;
  const refreshSideRect = () => {
    const c = pagePrivate.querySelector('.col-left');
    sideRect = c ? c.getBoundingClientRect() : null;
  };
  refreshSideRect();
  window.addEventListener('resize', refreshSideRect);

  // 查找事件目标所在的最近可滚动容器
  function firstScrollable(node) {
    while (node && node !== document.body) {
      const st = getComputedStyle(node);
      if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
        return node;
      }
      node = node.parentElement;
    }
    return null;
  }

  // 纯翻页模式：滚轮只做整页翻转（页面永远停在两页之一）
  let lock = false;
  // 窄屏 ↔ 宽屏切换：切回宽屏时把停在页中间的滚动吸回最近页顶（窄屏下不做吸附）
  const onNarrowChange = () => {
    if (isNarrowMode()) return;
    lock = false;
    window.__isJumping = false;
    let target = 0, best = Infinity;
    for (const id of PAGES) {
      const t = el(id).offsetTop;
      const d = Math.abs(window.scrollY - t);
      if (d < best) { best = d; target = t; }
    }
    if (Math.abs(window.scrollY - target) > 2) window.scrollTo(0, target);
  };
  if (narrowMq.addEventListener) narrowMq.addEventListener('change', onNarrowChange);
  else if (narrowMq.addListener) narrowMq.addListener(onNarrowChange);
  window.addEventListener('wheel', e => {
    if (isNarrowMode()) return;   // 窄屏：纯翻页关闭，浏览器原生滚动
    if (lock) {
      // 锁定期（翻页动画中）：全部取消默认行为——页面不滚、内部容器也不滚，
      // 否则翻页落地时列表已被误滚（分组头被遮住）
      e.preventDefault();
      return;
    }

    const onPriv = currentPage() === 'pagePrivate';   // 当前是否在私人页（用于侧边栏水平带判定）

    // 可滚动容器（侧边栏/收藏列表/工作工具列表）该方向还能滚 → 交给容器自己滚，不翻页
    const scrollable = firstScrollable(e.target);
    if (scrollable) {
      const canUp = scrollable.scrollTop > 0 && e.deltaY < 0;
      const canDown = scrollable.scrollTop < scrollable.scrollHeight - scrollable.clientHeight - 1 && e.deltaY > 0;
      if (canUp || canDown) { return; }
      // 滚到头就停住：列表内部的滚动不该顺带把整页翻走（工作页工具列表同理）
      if (scrollable.closest('.page-private .col-left') ||
          scrollable.closest('.page-private .bm-list') ||
          scrollable.closest('.page-private .col-right') ||
          scrollable.closest('#workTools')) {
        e.preventDefault();   // 禁止滚动链
        return;
      }
      // 其他容器滚到头 → 继续走翻页
    } else if (e.target.closest('.page-private .col-left') ||
               (onPriv && sideRect &&
                e.clientX >= sideRect.left - 8 && e.clientX <= sideRect.right + 8)) {
      e.preventDefault();   // 禁止滚动链：空白区域也不能带动页面
      return;                                  // 左侧栏水平带（含空白）不翻页
    }

    // 当前所在页 → 决定翻页方向（先锁定页面：任何方向都不允许原生滚动）
    e.preventDefault();
    const curIdx = PAGES.indexOf(currentPage());
    if (e.deltaY > 0 && curIdx < PAGES.length - 1) {          // 向下滚 → 翻到下一页
      jump(el(PAGES[curIdx + 1]));
    } else if (e.deltaY < 0 && curIdx > 0) {                  // 向上滚 → 翻到上一页
      jump(el(PAGES[curIdx - 1]));
    }
  }, { passive: false });

  // 翻页：手动缓动滚动 650ms
  const JUMP_MS = 650;
  function jump(target) {
    if (isNarrowMode()) {   // 窄屏：圆点只做锚点滚动，不锁滚动、不翻页
      target.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
      return;
    }
    if (prefersReducedMotion()) {   // 用户要求减少动态效果：翻页直接跳，不做 650ms 缓动
      window.scrollTo(0, target.offsetTop);
      return;
    }
    lock = true;
    window.__isJumping = true;
    const htmlEl = document.documentElement;
    htmlEl.classList.add('js-jump');   // 动画期间临时关闭 CSS scroll-snap，避免抢滚动位置
    const startY = window.scrollY;
    const endY = target.offsetTop;
    const t0 = performance.now();
    htmlEl.style.overflowAnchor = 'none';      // 禁用滚动锚定，防止布局变化被浏览器微调
    function step(now) {
      const p = Math.min(1, (now - t0) / JUMP_MS);
      const e = 1 - Math.pow(1 - p, 3);        // easeOutCubic，与搜索框一致
      window.scrollTo(0, startY + (endY - startY) * e);
      if (p < 1) {
        requestAnimationFrame(step);
      } else {
        window.scrollTo(0, target.offsetTop);  // 最终帧用最新测量值，落点绝对精确
        htmlEl.classList.remove('js-jump');
        htmlEl.style.overflowAnchor = '';
        lock = false;
        window.__isJumping = false;
      }
    }
    requestAnimationFrame(step);
  }
}

/* ---------- 事件绑定 ---------- */
/* 搜索框：输入即时出命令面板（↑↓ 选择、Enter 打开、Esc 收起）+ 清空按钮 */
function bindSearch(input) {
  const wrap = input.closest('.search-wrap');
  const clearBtn = wrap.querySelector('.search-clear');
  const updateClear = () => clearBtn.classList.toggle('hidden', input.value.length === 0);
  input.addEventListener('keydown', e => {
    if (e.isComposing) return;   // 输入法合成中不处理按键
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!searchState.open || !searchState.rows.length) return;
      e.preventDefault();
      const n = searchState.rows.length;
      searchState.active = e.key === 'ArrowDown'
        ? (searchState.active + 1) % n
        : (searchState.active - 1 + n) % n;
      updateSearchActive();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (searchState.open && searchState.rows.length) {
        activateSearchRow(searchState.active);
        return;
      }
      const q = input.value.trim();
      if (!q) return;
      const parsed = parseSearchQuery(q);
      window.open(parsed.openUrl || searchHref(parsed.keyword || parsed.text, parsed.engine), '_blank', 'noopener');
      return;
    }
    if (e.key === 'Escape') {
      // 只收起面板，不把 Esc 传给全局（避免顺带退出多选/关菜单）
      if (searchState.open) { e.preventDefault(); e.stopPropagation(); hideSearchPanel(); }
      return;
    }
    if (e.key === 'Tab') hideSearchPanel();
  });
  input.addEventListener('input', () => { updateClear(); renderSearchPanel(); });
  input.addEventListener('focus', renderSearchPanel);   // 重新聚焦时按当前内容恢复面板
  clearBtn.addEventListener('click', () => {
    input.value = '';
    updateClear();
    hideSearchPanel();
    input.focus();
  });
  updateClear();
  // 点击搜索区域以外的地方收起面板（点结果行/清空按钮不算）
  document.addEventListener('mousedown', e => {
    const t = e.target;
    if (t && typeof t.closest === 'function' && t.closest('.search-wrap')) return;
    hideSearchPanel();
  });
}

function bindEvents() {
  document.querySelectorAll('.search').forEach(bindSearch);

  el('btnNew').addEventListener('click', () => openNew(null));   // 新建文件夹
  el('btnView').addEventListener('click', toggleViewMode);       // 分组/平铺切换
  el('sortSel').addEventListener('change', e => setSortMode(e.target.value));   // 平铺排序

  el('btnSave').addEventListener('click', saveModal);
  el('btnCancel').addEventListener('click', closeModal);
  el('modalMask').addEventListener('click', e => { if (e.target === e.currentTarget) closeModal(); });
  // 弹窗无障碍：Tab / Shift+Tab 焦点陷阱（只在弹窗内可见控件间循环）；
  // 弹窗里任意输入框回车即保存（下拉框/按钮保留自己的行为）
  el('modalMask').addEventListener('keydown', e => {
    if (e.key === 'Tab') {
      const modal = el('modalMask').querySelector('.modal');
      if (!modal) return;
      const focusables = [...modal.querySelectorAll('input, select, button')]
        .filter(el => !el.disabled && el.offsetParent !== null);
      if (!focusables.length) { e.preventDefault(); return; }
      const first = focusables[0], last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (e.shiftKey) {
        if (active === first || !modal.contains(active)) { e.preventDefault(); last.focus(); }
      } else if (active === last || !modal.contains(active)) {
        e.preventDefault(); first.focus();
      }
      return;
    }
    if (e.key !== 'Enter' || e.isComposing) return;
    const tag = e.target.tagName;
    if (tag === 'SELECT' || tag === 'BUTTON' || tag === 'TEXTAREA') return;
    e.preventDefault();
    saveModal();
  });

  // 右键菜单键盘操作：↑/↓ 在菜单项间循环，Home/End 跳首尾，Tab 关闭并归还焦点
  ctxMenu.addEventListener('keydown', e => {
    const items = [...ctxMenu.querySelectorAll('.ctx-item')];
    if (!items.length) return;
    if (e.key === 'Tab') { e.preventDefault(); hideMenu({ restoreFocus: true }); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const i = items.indexOf(document.activeElement);
    let next = 0;
    if (e.key === 'ArrowDown') next = i < 0 ? 0 : (i + 1) % items.length;
    else if (e.key === 'ArrowUp') next = i < 0 ? items.length - 1 : (i - 1 + items.length) % items.length;
    else if (e.key === 'End') next = items.length - 1;
    items[next].focus();
  });

  // 空白处右键 → 新建文件夹（仅第二页收藏区；第一页不拦截右键，保持浏览器默认菜单）
  document.addEventListener('contextmenu', e => {
    if (e.target.closest('#pageWork')) return;   // 第一页：无自定义右键
    // 输入控件保留浏览器原生菜单，否则搜索框里右键出不来「粘贴」
    if (e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
    e.preventDefault();
    if (e.target.closest('.bm-row') || e.target.closest('.bm-folder-row') || e.target.closest('.bm-section-head')) return;
    showMenu(e.clientX, e.clientY, [
      { label: '新建文件夹', action: () => openNew(null) }
    ], document.activeElement);
  });

  document.addEventListener('click', hideMenu);
  document.addEventListener('scroll', hideMenu, true);
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    // Esc 逐层关闭：只处理当前最上层，不同时关掉下面几层
    if (!ctxMenu.classList.contains('hidden')) { hideMenu({ restoreFocus: true }); return; }
    if (!el('modalMask').classList.contains('hidden')) { closeModal(); return; }
    if (multiMode) exitMultiMode();
  });

  // 多选批量操作条
  el('multiAll').addEventListener('click', toggleSelectAll);
  el('multiMove').addEventListener('click', openMoveModal);
  el('multiDelete').addEventListener('click', multiDelete);
  el('multiExit').addEventListener('click', exitMultiMode);

  // 收藏夹变化 → 自动刷新（防抖）
  let timer = null;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (selfRefreshUntil) {
        const skip = Date.now() <= selfRefreshUntil;
        selfRefreshUntil = 0;
        if (skip) return;   // 本次保存已由 saveModal 自行重绘过，不再重复刷新
      }
      // 先取一次最新树，再让各面板基于同一份数据重绘，避免面板拿到旧树
      loadTree(true).then(() => {
        renderTree(false);
        renderWorkFolder();
        renderPrivateFolder();
        renderPrivateFolderC();
        renderRightPanel();
      });
    }, 250);
  };
  chrome.bookmarks.onCreated.addListener(schedule);
  chrome.bookmarks.onRemoved.addListener(schedule);
  chrome.bookmarks.onChanged.addListener(schedule);
  chrome.bookmarks.onMoved.addListener(schedule);

  // 收藏夹拖放：拖动书签/文件夹 → 拖到行边缘=插入排序，拖到文件夹中间=移入
  const bmList = el('bookmarkList');
  let dragId = null;

  /* 列表键盘导航：↑/↓ 在可见行之间移动焦点（同步 roving tabindex），←/→ 收起/展开，Home/End 跳首尾 */
  bmList.addEventListener('keydown', e => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const rows = rovingItems();
    if (!rows.length) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const cur = document.activeElement;
      const expandable = cur && cur.classList &&
        (cur.classList.contains('bm-folder-row') || cur.classList.contains('bm-section-head'));
      if (!expandable) return;
      const open = cur.getAttribute('aria-expanded') === 'true';
      if ((e.key === 'ArrowRight' && !open) || (e.key === 'ArrowLeft' && open)) {
        e.preventDefault();
        cur.click();
      }
      return;
    }
    e.preventDefault();
    const at = rows.indexOf(rovingItemFrom(document.activeElement));
    let next = 0;
    if (e.key === 'ArrowDown') next = at < 0 ? 0 : Math.min(rows.length - 1, at + 1);
    else if (e.key === 'ArrowUp') next = at < 0 ? 0 : Math.max(0, at - 1);
    else if (e.key === 'End') next = rows.length - 1;
    focusRovingItem(rows[next]);
  });

  // 鼠标点击/程序聚焦到某行时，把唯一 Tab 停靠点同步到该行
  bmList.addEventListener('focusin', e => {
    const item = rovingItemFrom(e.target);
    if (!item || item.dataset.id === roving.id) return;
    roving.id = item.dataset.id;
    setRovingActive(item);
  });

  bmList.addEventListener('dragstart', e => {
    const row = e.target.closest('.bm-row, .bm-folder-row, .bm-section-head');
    if (!row) return;
    dragId = row.dataset.id;
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', dragId); } catch (err) { /* 某些环境限制 */ }
    row.classList.add('dragging');
  });

  bmList.addEventListener('dragend', () => {
    dragId = null;
    bmList.querySelectorAll('.dragging, .drag-over, .drag-before, .drag-after')
      .forEach(n => n.classList.remove('dragging', 'drag-over', 'drag-before', 'drag-after'));
  });

  bmList.addEventListener('dragover', e => {
    if (!dragId) return;
    const t = dragDropTarget(e.target, e.clientY);
    if (!t) return;
    e.preventDefault();                       // 允许放置
    e.dataTransfer.dropEffect = 'move';
    bmList.querySelectorAll('.drag-over, .drag-before, .drag-after')
      .forEach(n => n.classList.remove('drag-over', 'drag-before', 'drag-after'));
    if (dragValid(dragId, t)) {
      t.el.classList.add(t.mode === 'into' ? 'drag-over' : (t.mode === 'before' ? 'drag-before' : 'drag-after'));
    }
  });

  bmList.addEventListener('drop', e => {
    if (!dragId) return;
    const t = dragDropTarget(e.target, e.clientY);
    if (!t || !dragValid(dragId, t)) return;
    e.preventDefault();
    e.stopPropagation();
    if (t.mode === 'into') {
      // 移入文件夹
      chrome.bookmarks.move(dragId, { parentId: t.folderId });
    } else {
      // 插入排序（同父排序或跨父定位）
      const dragNode = findNodeById(bookmarksTree, dragId);
      const dragParent = dragNode ? dragNode.parentId : null;
      const targetParent = findNodeById(bookmarksTree, t.parentId);
      let idx = siblingIndex(targetParent, t.rowId);
      if (t.mode === 'after') idx += 1;
      if (dragParent === t.parentId) {         // 同父：移除自身后目标位置前移
        const di = siblingIndex(targetParent, dragId);
        if (di >= 0 && di < idx) idx -= 1;
      }
      chrome.bookmarks.move(dragId, { parentId: t.parentId, index: Math.max(0, idx) });
    }
  });
}

/* 拖放目标解析：
 * 书签行 → 插入其前/后（同父排序）
 * 文件夹行 → 上/下边缘=插入其前/后，中间=移入该文件夹
 * 分组头 → 仅移入该分组 */
function dragDropTarget(node, clientY) {
  const head = node.closest('.bm-section-head');
  if (head) return { el: head, folderId: head.dataset.id, parentId: head.dataset.id, rowId: head.dataset.id, mode: 'into' };

  const folderRow = node.closest('.bm-folder-row');
  if (folderRow) {
    const r = folderRow.getBoundingClientRect();
    const zone = (clientY - r.top) / r.height;   // 0~1
    if (zone < 0.3) return { el: folderRow, folderId: folderRow.dataset.parentId, parentId: folderRow.dataset.parentId, rowId: folderRow.dataset.id, mode: 'before' };
    if (zone > 0.7) return { el: folderRow, folderId: folderRow.dataset.parentId, parentId: folderRow.dataset.parentId, rowId: folderRow.dataset.id, mode: 'after' };
    return { el: folderRow, folderId: folderRow.dataset.id, parentId: folderRow.dataset.id, rowId: folderRow.dataset.id, mode: 'into' };
  }

  const bm = node.closest('.bm-row');
  if (bm) {
    const r = bm.getBoundingClientRect();
    const zone = (clientY - r.top) / r.height;
    return {
      el: bm, folderId: bm.dataset.parentId, parentId: bm.dataset.parentId, rowId: bm.dataset.id,
      mode: zone < 0.5 ? 'before' : 'after'
    };
  }
  return null;
}

/* 校验：不能拖到自身；文件夹不能拖进自己的子孙 */
function dragValid(dragId, t) {
  if (!t || dragId === t.rowId) return false;
  if (isRootId(dragId)) return false;          // 根分组浏览器不允许移动
  if (t.mode === 'into') {
    if (!t.folderId || dragId === t.folderId) return false;
    const node = findNodeById(bookmarksTree, dragId);
    if (node && !node.url && nodeContainsId(node, t.folderId)) return false;
  }
  return true;
}

/* 节点在其父 children 中的下标 */
function siblingIndex(parentNode, childId) {
  if (!parentNode) return 0;
  const i = (parentNode.children || []).findIndex(c => c.id === childId);
  return i < 0 ? 0 : i;
}

function findNodeById(node, id) {
  if (!node) return null;
  if (node.id === id) return node;
  for (const c of (node.children || [])) {
    const r = findNodeById(c, id);
    if (r) return r;
  }
  return null;
}

function nodeContainsId(node, id) {
  for (const c of (node.children || [])) {
    if (c.id === id) return true;
    if (nodeContainsId(c, id)) return true;
  }
  return false;
}

/* ---------- 启动 ---------- */
updateClock();
setInterval(updateClock, 1000);
// 从后台切回前台立刻对齐一次，避免看到停住的旧时间
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) updateClock();
});
bindEvents();
el('search').focus();          // 新标签页打开即可直接输入，不用先点搜索框
updateViewBtn();              // 启动时按记忆的模式更新切换按钮文字
setupPageNav();
// 先读取设置（chrome.storage.sync），再按设置渲染各面板，避免先按默认值闪一下
loadSettings().then(() => {
  renderWorkFolder();
  renderPrivateFolder();
  renderPrivateFolderC();       // 左侧栏第二块：工具C
  renderRightPanel();           // 右侧栏：最近添加
  renderTree();
});
// 选项页改了设置：已打开的新标签页即时应用
if (chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    loadSettings().then(() => {
      searchIndexCache = null;
      renderWorkFolder();
      renderPrivateFolder();
      renderPrivateFolderC();
      renderRightPanel();
      renderTree();   // 图标策略（faviconCdn）变化时让书签列表重新取图标
      if (searchState.open) renderSearchPanel();
    });
  });
}

/* 页面右下角构建标记（验证是否为最新代码） */
const foot = document.createElement('div');
foot.className = 'foot-build';
foot.textContent = 'OMOnewtab ' + BUILD;
document.body.appendChild(foot);
console.log('[OMOnewtab] build', BUILD);
