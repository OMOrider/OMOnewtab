/* Favicon 降级链路：本地 _favicon → 可选 CDN（默认关闭）→ 域名首字母占位。 */
import { ICON_CDNS } from './config.js';
import { settings } from './settings.js';
import { hostname, colorFor } from './utils.js';

/* ---------- Favicon 降级链路 ----------
 * 1) 浏览器缓存图标 chrome-extension://<id>/_favicon/（本地，始终启用）
 * 2) 仅当设置 faviconCdn=true（选项页「在线图标补全」，默认关闭）时：
 *    国内 CDN cravatar.cn → 海外 CDN icon.horse，请求只带书签域名
 * 3) 域名首字母彩色占位（本地，永远可用） */
export function faviconSrc(url) {
  const u = new URL(chrome.runtime.getURL('/_favicon/'));
  u.searchParams.set('pageUrl', url);
  u.searchParams.set('size', '32');
  return u.href;
}


/* 本地与 CDN 都失败（或用户未开启在线图标）时，换成域名首字母彩色占位 */
export function showLetterPlaceholder(img, domain) {
  const wrap = img.parentElement;
  if (!wrap) return;
  const fb = document.createElement('span');
  fb.className = 'bm-ico-fallback';
  fb.style.background = colorFor(domain || '?');
  fb.textContent = (domain[0] || '?').toUpperCase();
  wrap.replaceChild(fb, img);
}

export function fallbackToCdn(img, url) {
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
