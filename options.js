/* ============================================================
 * OMOnewtab 选项页：配置保存在 chrome.storage.sync
 * 默认值与 newtab.js 的 SETTINGS_DEFAULTS 保持一致
 * ============================================================ */

const DEFAULTS = {
  searchEngine: 'bing',
  recentDays: 14,
  faviconCdn: false,
  workFolder: '工具A',
  privateFolder: '工具B',
  toolcFolder: '工具C',
  toolSource: 'auto'
};
const ENGINES = ['bing', 'google', 'baidu', 'duckduckgo'];
const SOURCES = ['auto', 'name', 'position'];
let folderChoices = [];   // 来自 chrome.bookmarks.getTree 的可选工具文件夹（按标题去重）

/** @param {string} id @returns {any} */
function $(id) { return document.getElementById(id); }

/* 清洗：非法值回退默认、天数钳制 1–365、文件夹名去空白且不能为空 */
function normalize(raw) {
  const s = Object.assign({}, DEFAULTS, raw || {});
  const out = {};
  out.searchEngine = ENGINES.indexOf(s.searchEngine) >= 0 ? s.searchEngine : DEFAULTS.searchEngine;
  let days = parseInt(s.recentDays, 10);
  if (!isFinite(days) || days < 1) days = DEFAULTS.recentDays;
  out.recentDays = Math.min(365, days);
  out.faviconCdn = s.faviconCdn === true;
  out.workFolder = String(s.workFolder || '').trim() || DEFAULTS.workFolder;
  out.privateFolder = String(s.privateFolder || '').trim() || DEFAULTS.privateFolder;
  out.toolcFolder = String(s.toolcFolder || '').trim() || DEFAULTS.toolcFolder;
  out.toolSource = SOURCES.indexOf(s.toolSource) >= 0 ? s.toolSource : DEFAULTS.toolSource;
  return out;
}

function fill(s) {
  $('searchEngine').value = s.searchEngine;
  $('recentDays').value = s.recentDays;
  $('faviconCdn').checked = !!s.faviconCdn;
  $('toolSource').value = s.toolSource;
  fillFolderSelect('workFolder', s.workFolder);
  fillFolderSelect('privateFolder', s.privateFolder);
  fillFolderSelect('toolcFolder', s.toolcFolder);
}

/* 列出书签文件夹：跳过移动设备书签（id 3）与书签节点；按标题去重，与主页面 findFolder 首次命中一致 */
function collectFolders(tree) {
  const seen = new Set();
  const out = [];
  const walk = (node, trail) => {
    for (const c of (node.children || [])) {
      if (c.url || c.id === '3') continue;
      const title = String(c.title || '').trim();
      const path = trail ? trail + ' / ' + title : title;
      if (title && !seen.has(title)) { seen.add(title); out.push({ title: title, path: path }); }
      walk(c, path);
    }
  };
  if (tree && tree.children) walk(tree, '');
  return out;
}

async function loadFolders() {
  try {
    if (!chrome.bookmarks || typeof chrome.bookmarks.getTree !== 'function') return [];
    const t = await chrome.bookmarks.getTree();
    return collectFolders(t && t[0]);
  } catch (e) { return []; }
}

/* 文件夹下拉：列出全部可选文件夹；当前保存值不在书签里时也保留为选项，避免打开就被改掉 */
function fillFolderSelect(id, value) {
  const sel = $(id);
  const current = String(value || '');
  sel.innerHTML = '';
  const add = (val, label) => {
    const o = document.createElement('option');
    o.value = val;
    o.textContent = label;
    sel.appendChild(o);
  };
  if (current && !folderChoices.some(c => c.title === current)) add(current, current + '（未在书签中找到）');
  folderChoices.forEach(c => add(c.title, c.path === c.title ? c.title : c.path));
  sel.value = current;
}

function setStatus(text, kind) {
  const el = $('status');
  el.textContent = text;
  el.className = 'status' + (kind ? ' ' + kind : '');
}

async function load() {
  try {
    folderChoices = await loadFolders();
    const got = await chrome.storage.sync.get(DEFAULTS);
    fill(normalize(got));
  } catch (e) {
    fill(DEFAULTS);
    setStatus('读取设置失败，已显示默认值：' + ((e && e.message) || e), 'error');
  }
}

async function save(obj, okText) {
  try {
    await chrome.storage.sync.set(obj);
    setStatus(okText, 'ok');
  } catch (e) {
    setStatus('保存失败：' + ((e && e.message) || e), 'error');
  }
}

/* 退出设置页：直接回到新标签页（替换当前历史，避免 Back 又弹回设置页） */
function exitOptions() {
  location.replace(chrome.runtime.getURL('newtab.html'));
}

document.addEventListener('DOMContentLoaded', () => {
  load();

  $('form').addEventListener('submit', async e => {
    e.preventDefault();
    const daysRaw = $('recentDays').value.trim();
    if (!/^\d+$/.test(daysRaw) || parseInt(daysRaw, 10) < 1 || parseInt(daysRaw, 10) > 365) {
      setStatus('「最近添加」天数需为 1–365 的整数', 'error');
      $('recentDays').focus();
      return;
    }
    if (!$('workFolder').value.trim() || !$('privateFolder').value.trim() || !$('toolcFolder').value.trim()) {
      setStatus('工具文件夹名不能为空', 'error');
      return;
    }
    const s = normalize({
      searchEngine: $('searchEngine').value,
      recentDays: daysRaw,
      faviconCdn: $('faviconCdn').checked,
      toolSource: $('toolSource').value,
      workFolder: $('workFolder').value,
      privateFolder: $('privateFolder').value,
      toolcFolder: $('toolcFolder').value
    });
    fill(s);
    await save(s, '已保存，新标签页会自动应用');
  });

  $('resetBtn').addEventListener('click', async () => {
    fill(DEFAULTS);
    await save(Object.assign({}, DEFAULTS), '已恢复默认设置');
  });

  $('closeBtn').addEventListener('click', exitOptions);
});
