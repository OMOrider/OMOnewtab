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
  $('workFolder').value = s.workFolder;
  $('privateFolder').value = s.privateFolder;
  $('toolcFolder').value = s.toolcFolder;
}

function setStatus(text, kind) {
  const el = $('status');
  el.textContent = text;
  el.className = 'status' + (kind ? ' ' + kind : '');
}

async function load() {
  try {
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

/* 退出设置页：优先关闭当前标签页；若浏览器不允许脚本关闭（例如手动在当前标签打开），回到新标签页 */
function exitOptions() {
  window.close();
  setTimeout(() => {
    if (!window.closed) location.replace(chrome.runtime.getURL('newtab.html'));
  }, 150);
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
