/* 静态配置：固定工具、必应搜索地址、图标 CDN 与提示时长；不含页面状态。 */

export const TOAST_MS = 4000;
export const TOAST_UNDO_MS = 6000;

/* ---------- 工作页固定工具 ----------
 * 想换成你们的工作工具，改这个数组即可：
 * { name: 显示名称, url: 网址, color: 图标底色（可省略，自动取色） }
 */
export const WORK_TOOLS = [
  { name: '邮箱',     url: 'https://mail.qq.com',          color: '#185FA5' },
  { name: '日历',     url: 'https://calendar.tencent.com', color: '#0F6E56' },
  { name: '会议',     url: 'https://meeting.tencent.com',  color: '#7F77DD' },
  { name: '文档',     url: 'https://docs.qq.com',          color: '#3B6D11' },
  { name: '企业微信', url: 'https://work.weixin.qq.com',   color: '#993C1D' },
  { name: '翻译',     url: 'https://fanyi.baidu.com',      color: '#854F0B' }
];

/* 搜索：固定使用必应（不提供多引擎与前缀切换） */
export const SEARCH_ENGINE_NAME = '必应';
export const SEARCH_URL = 'https://www.bing.com/search?q=';
export const SEARCH_LIMIT = 8;   // 本地结果最多展示条数（底部网页搜索行固定保留）

/* 在线图标依次尝试的 CDN：国内优先，再海外（默认关闭，仅设置 faviconCdn=true 时使用） */
/* 依次尝试的 CDN：国内优先，再海外 */
export const ICON_CDNS = [
  d => 'https://cravatar.cn/favicon/api/index.php?url=' + encodeURIComponent(d),
  d => 'https://icon.horse/icon/' + encodeURIComponent(d)
];
