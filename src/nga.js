/* NGA 书签标题补全：识别 NGA 帖子链接、离线 tid 标签、清洗帖子标题（纯函数） */

export const NGA_HOSTS = ['bbs.nga.cn', 'ngabbs.com', 'bbs.ngacn.cc', 'nga.178.com'];

/**
 * 解析 NGA 帖子书签 URL：只认 read.php?tid=数字 的帖子链接。
 * @param {string} url
 * @returns {{ tid: string, pid: string, page: string } | null}
 */
export function parseNgaBookmarkUrl(url) {
  let u;
  try { u = new URL(String(url || '')); } catch (e) { return null; }
  if (NGA_HOSTS.indexOf(u.hostname) < 0) return null;
  if (!/^\/read\.php$/i.test(u.pathname)) return null;
  const tid = String(u.searchParams.get('tid') || '').trim();
  if (!/^\d+$/.test(tid)) return null;
  const pidRaw = String(u.searchParams.get('pid') || '').trim();
  const pageRaw = String(u.searchParams.get('page') || '').trim();
  return {
    tid: tid,
    pid: /^\d+$/.test(pidRaw) ? pidRaw : '',
    page: /^\d+$/.test(pageRaw) ? pageRaw : ''
  };
}

/**
 * 通用占位标题（例如伪装插件把页面标题改成「工作簿」）。
 * @param {string} title
 * @returns {boolean}
 */
export function isGenericBookmarkTitle(title) {
  const t = String(title || '').trim();
  return t === '' || t === '工作簿' || t === '无标题' || /^untitled$/i.test(t);
}

/**
 * 离线信息行：NGA · tid 48137281（有 pid/page 时追加，便于区分同一帖的不同楼层/页）。
 * @param {string} url
 * @returns {string}
 */
export function ngaOfflineLabel(url) {
  const info = parseNgaBookmarkUrl(url);
  if (!info) return '';
  let label = 'NGA · tid ' + info.tid;
  if (info.pid) label += ' · pid ' + info.pid;
  else if (info.page && info.page !== '1') label += ' · 第 ' + info.page + ' 页';
  return label;
}

/**
 * 清洗从 NGA 页面 <title> 里取到的文本：去标签、解码实体、去掉站点后缀。
 * @param {string} raw
 * @returns {string}
 */
export function cleanNgaTitle(raw) {
  let t = String(raw || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch (e) { return ''; } })
    .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(parseInt(d, 10)); } catch (e) { return ''; } })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
  t = t.replace(/\s*(?:[-–—|]\s*)?(?:NGA玩家社区|NGA|艾泽拉斯国家地理论坛)\s*$/i, '').trim();
  t = t.replace(/\s*[-–—|]\s*(?:NGA玩家社区|NGA|艾泽拉斯国家地理论坛).*$/i, '').trim();
  t = t.replace(/\s*[\(（\[][^\)）\]]*(?:NGA|艾泽拉斯)[^\)）\]]*[\)）\]]\s*$/i, '').trim();
  return t;
}
