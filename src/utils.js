/* 通用小工具：DOM 取元素、HTML 转义、域名提取、稳定配色、网址规范化。 */

/**
 * 按 id 取元素。返回 any：调用方按具体控件类型使用（value / checked / focus 等）。
 * @param {string} id
 * @returns {any}
 */
export function el(id) { return /** @type {any} */ (document.getElementById(id)); }

export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

export function hostname(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); }
  catch (e) { return ''; }
}

export function colorFor(seed) {
  const palette = ['#185FA5', '#0F6E56', '#993C1D', '#854F0B', '#7F77DD', '#D4537E', '#3B6D11', '#993556'];
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return palette[h % palette.length];
}

export function normalizeUrl(raw) {
  let url = (raw || '').trim();
  if (!url) return '';
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(url)) url = 'https://' + url;
  return url;
}
