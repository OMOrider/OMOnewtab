/* 可配置项：默认值、值清洗与 chrome.storage.sync 读取。页面通过 loadSettings 原地更新 settings。 */
import { SEARCH_ENGINES } from './config.js';

/**
 * @typedef {{
 *   searchEngine: string,
 *   recentDays: number,
 *   faviconCdn: boolean,
 *   workFolder: string,
 *   privateFolder: string,
 *   toolcFolder: string,
 *   toolSource: string
 * }} Settings
 */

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
/** @type {Settings} */
export const SETTINGS_DEFAULTS = {
  searchEngine: 'bing',
  recentDays: 14,
  faviconCdn: false,
  workFolder: '工具A',
  privateFolder: '工具B',
  toolcFolder: '工具C',
  toolSource: 'auto'
};
/** @type {Settings} */
export const settings = Object.assign({}, SETTINGS_DEFAULTS);

/**
 * 清洗设置：非法值回退默认、天数钳制到 1–365、文件夹名去空白且不能为空。
 * @param {Record<string, any> | null | undefined} raw
 * @returns {Settings}
 */
export function normalizeSettings(raw) {
  const s = Object.assign({}, SETTINGS_DEFAULTS, raw || {});
  /** @type {Partial<Settings>} */
  const out = {};
  out.searchEngine = SEARCH_ENGINES[s.searchEngine] ? s.searchEngine : SETTINGS_DEFAULTS.searchEngine;
  let days = parseInt(String(s.recentDays), 10);
  if (!isFinite(days) || days < 1) days = SETTINGS_DEFAULTS.recentDays;
  out.recentDays = Math.min(365, days);
  out.faviconCdn = s.faviconCdn === true;   // 只认显式 true；缺省/非法一律关闭（隐私优先）
  out.workFolder = String(s.workFolder || '').trim() || SETTINGS_DEFAULTS.workFolder;
  out.privateFolder = String(s.privateFolder || '').trim() || SETTINGS_DEFAULTS.privateFolder;
  out.toolcFolder = String(s.toolcFolder || '').trim() || SETTINGS_DEFAULTS.toolcFolder;
  out.toolSource = ['auto', 'name', 'position'].indexOf(s.toolSource) >= 0 ? s.toolSource : SETTINGS_DEFAULTS.toolSource;
  return /** @type {Settings} */ (out);
}

/**
 * 从 chrome.storage.sync 读取并原地更新 settings 对象引用。
 * @returns {Promise<Settings>}
 */
export async function loadSettings() {
  try {
    if (!chrome.storage || !chrome.storage.sync) return settings;
    const got = await chrome.storage.sync.get(SETTINGS_DEFAULTS);
    Object.assign(settings, normalizeSettings(got));   // 原地更新，保持对象引用不变
  } catch (e) { /* 读取失败：保持默认/当前值 */ }
  return settings;
}
