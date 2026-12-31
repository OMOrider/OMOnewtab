/* ============================================================
 * OMOnewtab — 核心逻辑
 * 管理浏览器原生收藏夹（chrome.bookmarks），Manifest V3
 * ============================================================ */

/* 构建标记：显示在页面右下角，用于确认浏览器跑的是最新代码 */
const BUILD = '20261231-19';

import { TOAST_UNDO_MS, WORK_TOOLS, SEARCH_ENGINE_NAME, SEARCH_LIMIT } from './src/config.js';
import { el, esc, hostname, colorFor, normalizeUrl } from './src/utils.js';
import { showToast } from './src/toast.js';
import { settings, SETTINGS_DEFAULTS, normalizeSettings, loadSettings } from './src/settings.js';
import { urlLikeHref, searchHref, parseSearchQuery, scoreCandidate, rankCandidates, appendHighlighted } from './src/search-core.js';
import { faviconSrc, showLetterPlaceholder, fallbackToCdn } from './src/favicon.js';
import { countBookmarks, isRootId, collectAllBookmarks, collectFolderChoices, findParent, snapshotNode, restoreNode, findNodeById, nodeContainsId } from './src/bookmark-utils.js';
import { ROVING_SEL, roving, rovingItems, rovingAllItems, rovingItemFrom, setRovingActive, applyRovingTabindex, focusRovingItem } from './src/roving.js';
import { createWorkBoard } from './src/work-board.js';
import { parseNgaBookmarkUrl, isGenericBookmarkTitle, ngaOfflineLabel, cleanNgaTitle } from './src/nga.js';

/* ---------- 小工具 ---------- */

/* ---------- 页内 Toast（提示 / 错误 / 删除撤销） ---------- */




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


/* 候选数据：书签（含文件夹路径）+ 工具 A/B/C（与各面板同一套解析规则），按 URL 去重（书签优先） */
let searchIndexCache = null;   // { tree, items }：按书签树引用缓存，force 刷新后树对象变化会自动重建

/* ---------- NGA 书签标题补全：离线 tid 区分 + 在线取真实标题并缓存在本机 ---------- */
const NGA_TITLES_KEY = 'omo_nga_titles';
let ngaTitles = {};            // { [tid]: { title, fetchedAt } }
let ngaFetching = false;
let ngaProgress = { done: 0, total: 0 };

function normalizeNgaTitles(raw) {
  const out = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const tid of Object.keys(raw)) {
      if (!/^\d+$/.test(tid)) continue;
      const item = raw[tid];
      const title = item && typeof item.title === 'string' ? cleanNgaTitle(item.title) : '';
      if (title && !isGenericBookmarkTitle(title)) out[tid] = { title: title, fetchedAt: Number(item.fetchedAt) || 0 };
    }
  }
  return out;
}

async function loadNgaTitles() {
  try {
    if (chrome.storage && chrome.storage.local) {
      const got = await chrome.storage.local.get(NGA_TITLES_KEY);
      ngaTitles = normalizeNgaTitles(got && got[NGA_TITLES_KEY]);
    }
  } catch (e) { /* 读取失败：保持空缓存，离线 tid 仍可用 */ }
  return ngaTitles;
}

async function saveNgaTitles() {
  try {
    if (chrome.storage && chrome.storage.local) await chrome.storage.local.set({ [NGA_TITLES_KEY]: ngaTitles });
  } catch (e) { /* 写入失败：本次页面内仍显示已取到的标题 */ }
}

function ngaCachedTitle(url) {
  const info = parseNgaBookmarkUrl(url);
  if (!info) return '';
  const item = ngaTitles[info.tid];
  return item && item.title ? item.title : '';
}

function bookmarkDisplayTitle(node) {
  const cached = ngaCachedTitle(node.url);
  if (cached && isGenericBookmarkTitle(node.title)) return cached;
  return node.title || hostname(node.url) || node.url;
}

function bookmarkDomainLabel(node) {
  const nga = ngaOfflineLabel(node.url);
  return nga || hostname(node.url);
}

function ngaBookmarksNeedingTitle() {
  return allBookmarks().filter(n => parseNgaBookmarkUrl(n.url) && isGenericBookmarkTitle(n.title));
}

function updateNgaButton() {
  const btn = el('btnNgaTitles');
  if (!btn) return;
  const list = ngaBookmarksNeedingTitle();
  if (!list.length) { btn.classList.add('hidden'); return; }
  btn.classList.remove('hidden');
  if (ngaFetching) {
    btn.disabled = true;
    btn.textContent = ngaProgress.total ? '补全中 ' + ngaProgress.done + '/' + ngaProgress.total : '补全中…';
  } else {
    btn.disabled = false;
    btn.textContent = '补全 NGA 标题';
  }
}

async function fetchNgaThreadTitle(tid) {
  if (typeof fetch !== 'function') throw new Error('fetch 不可用');
  const res = await fetch('https://bbs.nga.cn/read.php?tid=' + encodeURIComponent(tid), {
    method: 'GET',
    credentials: 'include',   // 复用浏览器里已登录的 NGA 会话；游客会被 NGA 拒绝
    redirect: 'follow',
    headers: { 'Accept': 'text/html,application/xhtml+xml' }
  });
  if (!res || res.ok === false) throw new Error('HTTP ' + ((res && res.status) || '错误'));
  const buf = await res.arrayBuffer();
  let html = '';
  try { html = new TextDecoder('gbk').decode(buf); } catch (e) { html = new TextDecoder('utf-8').decode(buf); }
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = cleanNgaTitle(m ? m[1] : '');
  if (!title || isGenericBookmarkTitle(title) || /游客不能直接访问|不能直接访问|Just a moment|Forbidden|安全验证/i.test(title)) {
    throw new Error('未取到可用标题');
  }
  return title;
}

async function completeNgaTitles() {
  if (ngaFetching) return;
  const list = ngaBookmarksNeedingTitle();
  if (!list.length) { showToast('没有需要补全标题的 NGA 书签'); return; }
  const writeBack = settings.ngaTitleWriteBack === true;
  const targets = list.filter(b => !ngaCachedTitle(b.url) || writeBack);
  if (!targets.length) { showToast('NGA 标题已补全'); return; }
  ngaFetching = true;
  ngaProgress = { done: 0, total: targets.length };
  updateNgaButton();
  let ok = 0, fail = 0, wrote = 0;
  for (let i = 0; i < targets.length; i++) {
    const b = targets[i];
    const info = parseNgaBookmarkUrl(b.url);
    try {
      if (!info) throw new Error('无法识别 NGA 帖子链接');
      let title = ngaCachedTitle(b.url);
      if (!title) {
        title = await fetchNgaThreadTitle(info.tid);
        if (!title) throw new Error('标题为空');
        ngaTitles[info.tid] = { title: title, fetchedAt: Date.now() };
        ok++;
        await saveNgaTitles();
      }
      if (writeBack && chrome.bookmarks && typeof chrome.bookmarks.update === 'function') {
        try { await chrome.bookmarks.update(String(b.id), { title: title }); wrote++; } catch (e) { /* 写回失败不影响缓存显示 */ }
      }
    } catch (err) {
      fail++;
    }
    ngaProgress.done = i + 1;
    updateNgaButton();
    if (i < targets.length - 1) await new Promise(r => setTimeout(r, 300));   // 放慢节奏，避免连续请求
  }
  ngaFetching = false;
  ngaProgress = { done: 0, total: 0 };
  updateNgaButton();
  searchIndexCache = null;
  renderTree();
  renderPrivateFolder();
  if (searchState.open) renderSearchPanel();
  if (fail) showToast('NGA 标题补全：成功 ' + ok + ' 个，失败 ' + fail + ' 个（可能未登录 NGA 或站点限制）', { type: 'error' });
  else if (ok === 0 && wrote > 0) showToast('已把 ' + wrote + ' 个 NGA 标题写回书签');
  else showToast('已补全 ' + ok + ' 个 NGA 标题' + (wrote ? '，并写回 ' + wrote + ' 个书签' : ''));
}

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
  add(settings.surfaceFolder, 1, null);
  add(settings.innerFolder, 2, null);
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
          kind: 'bookmark', title: bookmarkDisplayTitle(c), url: c.url,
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
    title.textContent = '用 ' + SEARCH_ENGINE_NAME + ' 搜索 “' + row.keyword + '”';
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
    if (key && settings.searchBookmarks !== false) {
      rankCandidates(buildSearchCandidates(), key).forEach(item => rows.push({ type: 'item', item: item }));
    }
    const kw = key || parsed.text;
    rows.push({ type: 'search', keyword: kw, url: searchHref(kw) });
  }
  searchState.parsed = parsed;
  if (!rows.length) { hideSearchPanel(); return; }
  // 默认高亮：打开网址行 > 第一条本地结果 > 底部必应搜索行
  let active = rows.findIndex(r => r.type === 'open');
  if (active < 0) {
    active = rows.findIndex(r => r.type === 'item');
    if (active < 0) active = rows.length - 1;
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
  const displayTitle = bookmarkDisplayTitle(node);
  title.textContent = displayTitle;
  title.title = displayTitle === node.title
    ? (node.title || node.url)
    : displayTitle + '\n原书签标题：' + node.title + '\n' + node.url;

  const domain = document.createElement('span');
  domain.className = 'bm-domain';
  domain.textContent = bookmarkDomainLabel(node);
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
  openNode(node);
  });
  row.addEventListener('auxclick', e => { if (e.button === 1) { e.preventDefault(); openNode(node); } });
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
  count.textContent = String(countBookmarks(folder));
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

function renderSection(rootChild, forceOpen) {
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
  count.textContent = String(countBookmarks(rootChild));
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
  const defaultOpen = forceOpen === true ? true : expanded.has(rootChild.id);
  body.hidden = !defaultOpen;
  head.classList.toggle('arrow-down', defaultOpen);   // 展开 → 箭头向下；收起 → 横向
  head.setAttribute('aria-expanded', String(defaultOpen));

  section.append(head, body);
  return section;
}

/* ---------- 收藏页：左侧文件夹总览（仿 Edge 收藏夹管理页） ---------- */
const ALL_FOLDERS = '__all__';
let favSelectedFolderId = ALL_FOLDERS;

/* 某个文件夹下的全部书签（递归） */
function bookmarksUnder(node) {
  const out = [];
  const walk = n => {
    for (const c of (n.children || [])) {
      if (c.url) out.push(c); else walk(c);
    }
  };
  if (node) walk(node);
  return out;
}

function selectFolderView(id) {
  const next = id || ALL_FOLDERS;
  if (next === favSelectedFolderId) return;
  if (multiMode) exitMultiMode();
  favSelectedFolderId = next;
  roving.id = null;
  const list = el('bookmarkList');
  if (list) list.scrollTop = 0;
  renderTree(false);
}

function selectedFavParentId() {
  return favSelectedFolderId !== ALL_FOLDERS ? favSelectedFolderId : '2';
}

function appendFolderTreeRows(container, nodes, depth) {
  for (const child of (nodes || [])) {
    if (child.url) continue;
    const kids = (child.children || []).filter(c => !c.url);
    const row = document.createElement('div');
    row.className = 'ft-row' + (favSelectedFolderId === child.id ? ' is-active' : '');
    row.dataset.id = child.id;
    row.setAttribute('role', 'treeitem');
    row.setAttribute('aria-selected', favSelectedFolderId === child.id ? 'true' : 'false');
    if (kids.length) row.setAttribute('aria-expanded', expanded.has(child.id) ? 'true' : 'false');
    row.style.paddingLeft = (depth * 4) + 'px';
    let toggle;
    if (kids.length) {
      toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'ft-toggle';
      toggle.setAttribute('aria-label', (expanded.has(child.id) ? '收起 ' : '展开 ') + (child.title || '未命名文件夹'));
      toggle.setAttribute('aria-expanded', expanded.has(child.id) ? 'true' : 'false');
      toggle.innerHTML = SVG.chevron;
      toggle.addEventListener('click', e => {
        e.stopPropagation();
        if (expanded.has(child.id)) expanded.delete(child.id); else expanded.add(child.id);
        saveExpanded();
        renderTree(false);
      });
    } else {
      toggle = document.createElement('span');
      toggle.className = 'ft-spacer';
    }
    const label = document.createElement('button');
    label.type = 'button';
    label.className = 'ft-label';
    label.title = child.title || '未命名文件夹';
    const ico = document.createElement('span');
    ico.className = 'ft-ico';
    ico.innerHTML = SVG.folder;
    const name = document.createElement('span');
    name.className = 'ft-name';
    name.textContent = child.title || '未命名文件夹';
    const count = document.createElement('span');
    count.className = 'ft-count';
    count.textContent = String(countBookmarks(child));
    label.append(ico, name, count);
    label.addEventListener('click', () => selectFolderView(child.id));
    row.append(toggle, label);
    container.appendChild(row);
    if (kids.length) {
      const childrenBox = document.createElement('div');
      childrenBox.className = 'ft-children';
      childrenBox.setAttribute('role', 'group');
      childrenBox.hidden = !expanded.has(child.id);
      appendFolderTreeRows(childrenBox, child.children || [], depth + 1);
      container.appendChild(childrenBox);
    }
  }
}

function renderFolderTree() {
  const box = el('folderTree');
  if (!box) return;
  const selected = favSelectedFolderId === ALL_FOLDERS ? null : findNodeById(bookmarksTree, favSelectedFolderId);
  if (el('favsTitle')) el('favsTitle').textContent = selected ? (selected.title || '未命名文件夹') : '全部收藏';
  box.innerHTML = '';
  if (!bookmarksTree) return;
  const allRow = document.createElement('div');
  allRow.className = 'ft-row ft-all' + (!selected ? ' is-active' : '');
  allRow.dataset.id = ALL_FOLDERS;
  allRow.setAttribute('role', 'treeitem');
  allRow.setAttribute('aria-selected', !selected ? 'true' : 'false');
  const spacer = document.createElement('span');
  spacer.className = 'ft-spacer';
  const label = document.createElement('button');
  label.type = 'button';
  label.className = 'ft-label';
  label.title = '全部收藏';
  const ico = document.createElement('span');
  ico.className = 'ft-ico';
  ico.innerHTML = SVG.folder;
  const name = document.createElement('span');
  name.className = 'ft-name';
  name.textContent = '全部收藏';
  const count = document.createElement('span');
  count.className = 'ft-count';
  count.textContent = String(allBookmarks().length);
  label.append(ico, name, count);
  label.addEventListener('click', () => selectFolderView(ALL_FOLDERS));
  allRow.append(spacer, label);
  box.appendChild(allRow);
  appendFolderTreeRows(box, rootChildren(), 0);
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
    if (!list) return;
    let selected = null;
    if (favSelectedFolderId !== ALL_FOLDERS) {
      selected = findNodeById(bookmarksTree, favSelectedFolderId);
      if (!selected || selected.url) { favSelectedFolderId = ALL_FOLDERS; selected = null; }
    }
    renderFolderTree();
    const keepScroll = list.scrollTop;   // 列表就是滚动容器，重建前先记住位置
    list.innerHTML = '';
    const frag = document.createDocumentFragment();
    let total = 0;
    if (viewMode === 'flat') {
      // 平铺视图：当前范围（全部或选中文件夹）的书签扁平列出，无文件夹结构
      const items = sortFlatItems(selected ? bookmarksUnder(selected) : allBookmarks());
      total = items.length;
      for (const n of items) frag.appendChild(renderBookmarkRow(n, 0));
    } else if (selected) {
      // 左侧选中某个文件夹：右侧只展示该文件夹的子树（强制展开）
      frag.appendChild(renderSection(selected, true));
      total = countBookmarks(selected);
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
  updateNgaButton();
  }).catch(err => {
    el('bookmarkList').innerHTML = '<div class="empty-hint">读取收藏失败：' + esc(err.message) + '</div>';
  });
}

function openNode(node) {
  if (!node.url) return;
  window.open(node.url, '_blank', 'noopener');   // 点击收藏始终在新标签页打开，当前页保持不动
}

/* ---------- 增删改 ---------- */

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
  modalState.parentId = parentId || selectedFavParentId();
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
  modalState.parentId = selectedFavParentId();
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

/* ---------- 设置弹窗（页内修改 chrome.storage.sync，保存后立即应用） ---------- */
let settingsOpener = null;

/** @param {any} s */
function fillSettingsForm(s) {
  el('setFaviconCdn').checked = !!s.faviconCdn;
  el('setSearchBookmarks').checked = s.searchBookmarks !== false;
  el('setNgaTitleWriteBack').checked = s.ngaTitleWriteBack === true;
  el('setToolSource').value = s.toolSource;
  fillFolderSelect('setWorkFolder', s.workFolder);
  fillFolderSelect('setSurfaceFolder', s.surfaceFolder);
  fillFolderSelect('setInnerFolder', s.innerFolder);
}

/* 工具文件夹下拉：列出书签里的全部文件夹（含路径）；当前值不在书签里时也保留为选项 */
function fillFolderSelect(id, value) {
  const sel = el(id);
  const current = String(value || '');
  sel.innerHTML = '';
  const add = (val, label) => {
    const o = document.createElement('option');
    o.value = val;
    o.textContent = label;
    sel.appendChild(o);
  };
  const choices = collectFolderChoices(bookmarksTree);
  if (current && !choices.some(c => c.title === current)) add(current, current + '（未在书签中找到）');
  choices.forEach(c => add(c.title, c.path === c.title ? c.title : c.path));
  sel.value = current;
}

/* 书签树可能刚更新：刷新下拉选项但保留表单里当前选中的值 */
function refreshFolderSelects() {
  fillFolderSelect('setWorkFolder', el('setWorkFolder').value || settings.workFolder);
  fillFolderSelect('setSurfaceFolder', el('setSurfaceFolder').value || settings.surfaceFolder);
  fillFolderSelect('setInnerFolder', el('setInnerFolder').value || settings.innerFolder);
}

function setSettingsError(text) {
  el('setStatus').textContent = text || '';
}

function openSettings() {
  if (el('settingsMask').classList.contains('hidden')) settingsOpener = document.activeElement || null;
  fillSettingsForm(normalizeSettings(settings));
  setSettingsError('');
  el('settingsMask').classList.remove('hidden');
  el('setSearchBookmarks').focus();
  loadTree().then(() => {
    if (!el('settingsMask').classList.contains('hidden')) refreshFolderSelects();
  });
}

function closeSettings() {
  if (el('settingsMask').classList.contains('hidden')) return;
  el('settingsMask').classList.add('hidden');
  setSettingsError('');
  const opener = settingsOpener;
  settingsOpener = null;
  if (opener && opener.isConnected !== false && typeof opener.focus === 'function') {
    // 齿轮是 position: fixed，offsetParent 恒为 null，不能用它判断可见性
    const hidden = opener.offsetParent === null && getComputedStyle(opener).position !== 'fixed';
    if (!hidden) opener.focus();
  }
}

/* 把新设置原地应用到当前页面：设置对象、搜索缓存、各工具面板与书签列表 */
function applySettings(next) {
  Object.assign(settings, normalizeSettings(next));
  searchIndexCache = null;
  renderWorkFolder();
  renderPrivateFolder();
  renderTree();
  if (searchState.open) renderSearchPanel();
}

async function saveSettings() {
  const workFolder = el('setWorkFolder').value.trim();
  const surfaceFolder = el('setSurfaceFolder').value.trim();
  const innerFolder = el('setInnerFolder').value.trim();
  if (!workFolder || !surfaceFolder || !innerFolder) {
    setSettingsError('工具文件夹名不能为空');
    (!workFolder ? el('setWorkFolder') : !surfaceFolder ? el('setSurfaceFolder') : el('setInnerFolder')).focus();
    return false;
  }
  const next = normalizeSettings({
    faviconCdn: el('setFaviconCdn').checked === true,
    searchBookmarks: el('setSearchBookmarks').checked === true,
    ngaTitleWriteBack: el('setNgaTitleWriteBack').checked === true,
    toolSource: el('setToolSource').value,
    workFolder: workFolder,
    surfaceFolder: surfaceFolder,
    innerFolder: innerFolder
  });
  setSettingsError('');
  try {
    if (!chrome.storage || !chrome.storage.sync) throw new Error('存储不可用');
    await chrome.storage.sync.set(Object.assign({}, next));
  } catch (err) {
    setSettingsError('保存失败：' + ((err && err.message) || err));
    return false;
  }
  fillSettingsForm(next);
  applySettings(next);
  closeSettings();
  showToast('设置已保存');
  return true;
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

/* 私人页整页网格卡片：左侧图标，右侧名称 + 域名两行（名称过长省略，悬停 title 显示完整网址） */
function makePrivateCard(node) {
  const url = node.url;
  const name = bookmarkDisplayTitle(node);
  const host = bookmarkDomainLabel(node);
  const card = document.createElement('a');
  card.className = 'private-card';
  card.href = url;
  card.title = url;
  const tile = document.createElement('span');
  tile.className = 'tool-tile tile-img';
  const img = document.createElement('img');
  img.className = 'bm-ico';
  img.alt = '';
  img.loading = 'lazy';
  img.src = faviconSrc(url);
  img.addEventListener('error', () => fallbackToCdn(img, url), { once: true });
  tile.appendChild(img);
  const body = document.createElement('span');
  body.className = 'private-card-body';
  const label = document.createElement('span');
  label.className = 'private-card-name';
  label.textContent = name;
  const sub = document.createElement('span');
  sub.className = 'private-card-host';
  sub.textContent = host;
  body.append(label, sub);
  card.append(tile, body);
  card.addEventListener('click', e => { e.preventDefault(); window.open(url, '_blank', 'noopener'); });
  return card;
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

/* ---------- 私人页「表 / 里模式」：一次只显示一个文件夹，模式用 chrome.storage.local 记住 ---------- */
const PRIVATE_MODE_KEY = 'omo_private_mode';
const PRIVATE_MODE_DEFAULT = 'surface';
let privateMode = PRIVATE_MODE_DEFAULT;

function normalizePrivateMode(value) {
  return value === 'inner' ? 'inner' : 'surface';
}

function privateFolderForMode(mode) {
  return mode === 'inner' ? settings.innerFolder : settings.surfaceFolder;
}

function privateFolderSlot(mode) {
  return mode === 'inner' ? 2 : 1;
}

function syncPrivateModeUi() {
  const toggle = el('privateModeToggle');
  if (!toggle) return;
  const onInner = privateMode === 'inner';
  toggle.classList.toggle('is-inner', onInner);
  toggle.setAttribute('aria-pressed', onInner ? 'true' : 'false');   // 实心=里模式，空心=表模式
  toggle.setAttribute('aria-label', onInner ? '切换到表模式' : '切换到里模式');
  const page = el('pagePrivate');
  if (page) page.dataset.mode = privateMode;
}

/* 私人页：按当前表/里模式同步对应收藏夹；找不到时显示提示 */
function renderPrivateFolder() {
  const box = el('privateTools');
  if (!box) return;
  if (!bookmarksTree) {
    loadTree().then(renderPrivateFolder);
    return;
  }
  const mode = privateMode;
  const modeName = privateFolderForMode(mode);
  const slot = privateFolderSlot(mode);
  const folder = resolveToolFolder(modeName, slot);
  const items = folder && folder.children ? folder.children.filter(c => c.url) : [];
  syncPrivateModeUi();
  el('privateToolsTitle').textContent = folder ? (folder.title || modeName) : modeName;
  box.innerHTML = '';
  if (!items.length) {
    const hint = document.createElement('div');
    hint.className = 'empty-hint side';
    hint.textContent = toolFolderHint(modeName, slot, folder);
    box.appendChild(hint);
    return;
  }
  items.forEach(c => box.appendChild(makePrivateCard(c)));
}

async function loadPrivateMode() {
  try {
    if (chrome.storage && chrome.storage.local) {
      const got = await chrome.storage.local.get(PRIVATE_MODE_KEY);
      privateMode = normalizePrivateMode(got && got[PRIVATE_MODE_KEY]);
    }
  } catch (e) { /* 读取失败：保持当前/默认表模式 */ }
  syncPrivateModeUi();
  return privateMode;
}

async function setPrivateMode(mode) {
  const next = normalizePrivateMode(mode);
  const changed = next !== privateMode;
  privateMode = next;
  syncPrivateModeUi();
  if (changed) renderPrivateFolder();
  try {
    if (chrome.storage && chrome.storage.local) await chrome.storage.local.set({ [PRIVATE_MODE_KEY]: next });
  } catch (e) { /* 存储失败：本次页面内切换仍然生效 */ }
  return next;
}

/* ---------- 四页结构：首页 / 工作页 / 收藏页 / 私人页 ---------- */
const PAGES = ['pageHome', 'pageWork', 'pageFavs', 'pagePrivate'];
const workBoard = createWorkBoard({ showToast });

/* 布局模式：宽屏（>880px）= 纯翻页模式，四页都能装进视口、只有页内容器自己滚；
 * 窄屏（≤880px）= 原生文档滚动（style.css 里单栏堆叠、收藏列表不再限高）。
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
  PAGES.forEach(id => {
    const node = el(id);
    if (node && typeof obs.observe === 'function') obs.observe(node);
  });

  // 侧边栏/收藏夹列表滚轮统一处理（捕获阶段）：源头截断 + 滚到头时取消默认行为
  // （关键：不 preventDefault 时浏览器会把滚动「链式传导」到页面，绕过所有 JS 逻辑）
  window.addEventListener('wheel', e => {
    if (isNarrowMode()) return;   // 窄屏：不拦截，交给浏览器原生滚动
  const side = /** @type {Element} */ (e.target).closest('.page-private .private-block, .page-favs .bm-list, .page-favs #folderTree');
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
    const c = pagePrivate.querySelector('.private-shell');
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

  // 纯翻页模式：滚轮只做整页翻转（页面永远停在四页之一）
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
    // 拖动便签时滚轮不翻页
    if (workBoard.isDragging()) { e.preventDefault(); return; }
    // 弹窗（设置弹窗 / 编辑弹窗）打开时：滚轮只作用于弹窗自身，绝不翻页，也不把滚动链传给背后页面
    if (!el('settingsMask').classList.contains('hidden') || !el('modalMask').classList.contains('hidden') || workBoard.isEditorOpen()) {
      const t = /** @type {Element} */ (e.target);
      const ta = t && typeof t.closest === 'function' ? /** @type {HTMLTextAreaElement} */ (t.closest('textarea')) : null;
      if (ta) {
        // 编辑便签的多行文本区优先自身滚动；滚到头也不翻页、不滚动背后页面
        const canUp = ta.scrollTop > 0 && e.deltaY < 0;
        const canDown = ta.scrollTop < ta.scrollHeight - ta.clientHeight - 1 && e.deltaY > 0;
        if (!canUp && !canDown) e.preventDefault();
        return;
      }
      const box = t && typeof t.closest === 'function' ? t.closest('.modal') : null;
      if (!box) { e.preventDefault(); return; }             // 滚在遮罩空白处：不翻页、不滚背景
      const canUp = box.scrollTop > 0 && e.deltaY < 0;
      const canDown = box.scrollTop < box.scrollHeight - box.clientHeight - 1 && e.deltaY > 0;
      if (!canUp && !canDown) e.preventDefault();            // 弹窗自身滚到头：禁止滚动链
      return;
    }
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
      if (scrollable.closest('.page-private .private-block') ||
        scrollable.closest('.page-favs .bm-list') ||
        scrollable.closest('.page-favs .favs-sidebar') ||
        scrollable.closest('#workTools') ||
        scrollable.closest('.work-note-body')) {
        e.preventDefault();   // 禁止滚动链
        return;
      }
      // 其他容器滚到头 → 继续走翻页
    } else if (/** @type {Element} */ (e.target).closest('.page-private .private-shell') ||
               /** @type {Element} */ (e.target).closest('.page-favs .favs-sidebar') ||
               (onPriv && sideRect &&
                e.clientX >= sideRect.left - 8 && e.clientX <= sideRect.right + 8)) {
      e.preventDefault();   // 禁止滚动链：空白区域也不能带动页面
      return;                                  // 私人页面板水平带（含空白）不翻页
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
  const updateClear = () => {
    const empty = input.value.length === 0;
    clearBtn.classList.toggle('hidden', empty);
  };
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
      window.open(parsed.openUrl || searchHref(parsed.keyword || parsed.text), '_blank', 'noopener');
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
    const t = /** @type {any} */ (e.target);
    if (t && typeof t.closest === 'function' && t.closest('.search-wrap')) return;
    hideSearchPanel();
  });
}

function bindEvents() {
  document.querySelectorAll('.search').forEach(bindSearch);

  // 全局右上角设置入口：固定可见，任意一页点击都打开页内设置弹窗（不跳转、不关闭标签页）
  el('workSettings').addEventListener('click', openSettings);
  // 私人页表/里模式切换（记忆通过 storage.local 持久化）
  el('privateModeToggle').addEventListener('click', () => setPrivateMode(privateMode === 'inner' ? 'surface' : 'inner'));

  el('btnNew').addEventListener('click', () => openNew(null));   // 新建文件夹
  el('btnView').addEventListener('click', toggleViewMode);       // 分组/平铺切换
  el('btnNgaTitles').addEventListener('click', completeNgaTitles);   // 批量补全标题为「工作簿」的 NGA 书签标题
  el('sortSel').addEventListener('change', e => setSortMode(/** @type {HTMLSelectElement} */ (e.target).value));   // 平铺排序

  el('btnSave').addEventListener('click', saveModal);
  el('btnCancel').addEventListener('click', closeModal);
  el('modalMask').addEventListener('click', e => { if (e.target === e.currentTarget) closeModal(); });
  // 设置弹窗：点遮罩/取消关闭，表单提交即保存；Tab 焦点陷阱
  el('settingsMask').addEventListener('click', e => { if (e.target === e.currentTarget) closeSettings(); });
  el('setCancel').addEventListener('click', closeSettings);
  el('setReset').addEventListener('click', () => { fillSettingsForm(SETTINGS_DEFAULTS); setSettingsError(''); });
  el('settingsForm').addEventListener('submit', e => { e.preventDefault(); saveSettings(); });
  el('settingsMask').addEventListener('keydown', e => {
    if (e.key !== 'Tab') return;
    const modal = el('settingsMask').querySelector('.modal');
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
  });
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
    const tag = /** @type {Element} */ (e.target).tagName;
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

  // 空白处右键 → 新建文件夹（仅收藏页；其他页不拦截右键，保持浏览器默认菜单）
  document.addEventListener('contextmenu', e => {
    const ctxTarget = /** @type {Element} */ (e.target);
    if (!ctxTarget.closest('#pageFavs')) return;   // 只有收藏页有自定义右键
    // 输入控件保留浏览器原生菜单，否则搜索框里右键出不来「粘贴」
    if (/** @type {Element} */ (e.target).closest('input, textarea, select, [contenteditable="true"]')) return;
    e.preventDefault();
    if (/** @type {Element} */ (e.target).closest('.bm-row') || /** @type {Element} */ (e.target).closest('.bm-folder-row') || /** @type {Element} */ (e.target).closest('.bm-section-head')) return;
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
    if (workBoard.isPinning()) { workBoard.cancelPinMode(); return; }
    if (workBoard.isLinkDragging()) { workBoard.cancelLinkDrag(); return; }
    if (workBoard.isResizing()) { workBoard.cancelResize(); return; }
    if (workBoard.isEditorOpen()) { workBoard.closeEditor(true); return; }
    if (workBoard.isDragging()) { workBoard.cancelDrag(); return; }
    if (!el('settingsMask').classList.contains('hidden')) { closeSettings(); return; }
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
      const cur = /** @type {HTMLElement} */ (document.activeElement);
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
    const row = /** @type {any} */ (e.target).closest('.bm-row, .bm-folder-row, .bm-section-head');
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


/* ---------- 启动 ---------- */
updateClock();
setInterval(updateClock, 1000);
// 从后台切回前台立刻对齐一次，避免看到停住的旧时间
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) updateClock();
});
bindEvents();
el('search').focus();          // 首页（第一页）默认聚焦搜索框，打开即可直接输入
updateViewBtn();              // 启动时按记忆的模式更新切换按钮文字
setupPageNav();
workBoard.init();             // 工作页便签洞洞板：异步读取 chrome.storage.local，不阻塞首页
// 先读取设置（chrome.storage.sync）、私人页表/里模式与 NGA 标题缓存（chrome.storage.local），再渲染各面板
Promise.all([loadSettings(), loadPrivateMode(), loadNgaTitles()]).then(() => {
  renderWorkFolder();
  renderPrivateFolder();
  renderTree();
});
// 选项页改了设置：已打开的新标签页即时应用
if (chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes && changes[NGA_TITLES_KEY]) {
      const nextTitles = normalizeNgaTitles(changes[NGA_TITLES_KEY].newValue);
      if (JSON.stringify(nextTitles) === JSON.stringify(ngaTitles)) return;   // 本页自己写入触发的变更，无需重绘
      ngaTitles = nextTitles;
      searchIndexCache = null;
      renderTree();
      renderPrivateFolder();
      if (searchState.open) renderSearchPanel();
      return;
    }
    if (area === 'local' && changes && changes[PRIVATE_MODE_KEY]) {
      // 另一个新标签页切换了表/里模式：当前页同步跟随（本页自己的写入因值相同不会重绘）
      const next = normalizePrivateMode(changes[PRIVATE_MODE_KEY].newValue);
      if (next === privateMode) return;
      privateMode = next;
      syncPrivateModeUi();
      renderPrivateFolder();
      return;
    }
    if (area !== 'sync') return;
    const before = JSON.stringify(settings);
    loadSettings().then(() => {
      // 本页刚保存过（已即时应用）或值没变：不重复重绘
      if (JSON.stringify(settings) === before) return;
      searchIndexCache = null;
      renderWorkFolder();
      renderPrivateFolder();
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


/* 仅测试使用：tools/smoke.mjs 通过动态 import 读取这些内部引用 */
export const __test = { BUILD, PAGES, currentPage, viewMode, allBookmarks, rootChildren, fallbackToCdn, dragValid, countBookmarks, collectFolderChoices, enterMultiMode, exitMultiMode, toggleSelectAll, toggleSection, selectableIds, multiSel, renderTree, isRootId, sortFlatItems, setSortMode, updateClock, barToolFolders, resolveToolFolder, toolFolderHint, isNarrowMode, showToast, deleteNode, multiDelete, selectedEntries, expanded, loadExpanded, saveExpanded, EXPANDED_KEY, parseSearchQuery, searchHref, rankCandidates, buildSearchCandidates, renderSearchPanel, hideSearchPanel, searchState, bindSearch, activateSearchRow, settings, SETTINGS_DEFAULTS, normalizeSettings, loadSettings, handleRowSelect, selectRangeTo, roving, rovingItems, rovingAllItems, rovingItemFrom, setRovingActive, applyRovingTabindex, focusRovingItem, openModal, closeModal, showMenu, hideMenu, openSettings, closeSettings, saveSettings, fillSettingsForm, applySettings, PRIVATE_MODE_KEY, PRIVATE_MODE_DEFAULT, normalizePrivateMode, loadPrivateMode, setPrivateMode, getPrivateMode: () => privateMode, renderPrivateFolder, NGA_TITLES_KEY, normalizeNgaTitles, loadNgaTitles, saveNgaTitles, ngaCachedTitle, bookmarkDisplayTitle, bookmarkDomainLabel, ngaBookmarksNeedingTitle, updateNgaButton, fetchNgaThreadTitle, completeNgaTitles, getNgaTitles: () => ngaTitles, parseNgaBookmarkUrl, isGenericBookmarkTitle, ngaOfflineLabel, cleanNgaTitle, ALL_FOLDERS, favSelectedFolderId, bookmarksUnder, renderFolderTree, selectFolderView, getFavSelectedFolder: () => favSelectedFolderId, workBoard };
