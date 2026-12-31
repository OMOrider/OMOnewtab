/* 可配置项：默认值、值清洗与 chrome.storage.sync 读取。页面通过 loadSettings 原地更新 settings。 */

/**
 * @typedef {{
 *   faviconCdn: boolean,
 *   searchBookmarks: boolean,
 *   workFolder: string,
 *   surfaceFolder: string,
 *   innerFolder: string,
 *   toolSource: string,
 *   ngaTitleWriteBack: boolean
 * }} Settings
 */

/* ---------- 可配置项（由选项页写入 chrome.storage.sync，这里保留默认值） ----------
 * faviconCdn     在线图标补全：本地缓存取不到图标时，是否允许向 cravatar.cn / icon.horse
 *                发送书签域名来补全图标；默认 false（只显示首字母占位，不外发域名）
 * searchBookmarks 搜索时显示收藏内容：输入关键词时是否显示本地书签/工具候选；默认 true
 * workFolder     工作页自动同步的收藏夹名称（在浏览器收藏夹里建同名文件夹放常用工具；
 *                找不到时回退到上面的 WORK_TOOLS 固定列表）
 * surfaceFolder  私人页「表模式」显示的收藏夹名称（找不到时显示提示）
 * innerFolder    私人页「里模式」显示的收藏夹名称（找不到时显示提示）
 * ngaTitleWriteBack 补全 NGA 标题后是否把真实标题写回浏览器书签（默认只在本扩展内显示并缓存）
 * toolSource     工具来源策略：
 *                'auto'     —— 先按名字找，找不到再取书签栏里第 1/2/3 个「有书签」的文件夹
 *                'name'     —— 只按名字找（找不到就回退：工作页用内置列表，私人页显示提示）
 *                'position' —— 只按位置取前三个文件夹，忽略名字
 *                位置兜底只看「书签栏」（书签栏 id '1'）的直接子文件夹，并按显示顺序。 */
/** @type {Settings} */
export const SETTINGS_DEFAULTS = {
  faviconCdn: false,
  searchBookmarks: true,
  workFolder: '工具A',
  surfaceFolder: '工具B',
  innerFolder: '工具C',
  toolSource: 'auto',
  ngaTitleWriteBack: false
};
/** @type {Settings} */
export const settings = Object.assign({}, SETTINGS_DEFAULTS);

/**
 * 清洗设置：非法值回退默认、文件夹名去空白且不能为空。
 * @param {Record<string, any> | null | undefined} raw
 * @returns {Settings}
 */
export function normalizeSettings(raw) {
  const s = Object.assign({}, SETTINGS_DEFAULTS, raw || {});
  /** @type {Partial<Settings>} */
  const out = {};
  out.faviconCdn = s.faviconCdn === true;   // 只认显式 true；缺省/非法一律关闭（隐私优先）
  out.searchBookmarks = s.searchBookmarks !== false;   // 默认开启；只认显式 false 关闭
  out.workFolder = String(s.workFolder || '').trim() || SETTINGS_DEFAULTS.workFolder;
  out.surfaceFolder = String(s.surfaceFolder || '').trim() || SETTINGS_DEFAULTS.surfaceFolder;
  out.innerFolder = String(s.innerFolder || '').trim() || SETTINGS_DEFAULTS.innerFolder;
  out.toolSource = ['auto', 'name', 'position'].indexOf(s.toolSource) >= 0 ? s.toolSource : SETTINGS_DEFAULTS.toolSource;
  out.ngaTitleWriteBack = s.ngaTitleWriteBack === true;   // 默认只读显示，不擅自改写书签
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
