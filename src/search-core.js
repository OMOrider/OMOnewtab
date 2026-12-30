/* 搜索解析与排序的纯逻辑（前缀切换引擎、网址识别、多词 AND 评分、关键词高亮）。 */
import { SEARCH_ENGINES, SEARCH_PREFIXES, SEARCH_LIMIT } from './config.js';
import { settings } from './settings.js';

/**
 * 输入像网址时返回规范化 href，否则返回空串。
 * @param {string} input
 * @returns {string}
 */
export function urlLikeHref(input) {
  try {
    const u = new URL(input);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
  } catch (e) { /* 不是合法 URL，继续判断 */ }
  if (/^[^\s]+\.[^\s]{2,}$/.test(input) && input.indexOf('://') === -1) {
    try { return new URL('https://' + input).href; } catch (e) { return 'https://' + input; }
  }
  return '';
}

/**
 * 拼接搜索引擎 URL（未知引擎回退必应）。
 * @param {string} keyword
 * @param {string} [engine]
 * @returns {string}
 */
export function searchHref(keyword, engine) {
  const e = SEARCH_ENGINES[engine] || SEARCH_ENGINES.bing;
  return e.url(String(keyword || '').trim());
}

/**
 * 解析输入：前缀切换引擎；带前缀时不把后半段当网址直接打开。
 * @param {string | null | undefined} raw
 * @returns {{ text: string, engine: string, keyword: string, prefixed: boolean, openUrl: string }}
 */
export function parseSearchQuery(raw) {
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

/**
 * 评分：多词 AND（每个词都要命中 标题/域名/URL）；标题完全相等 > 前缀 > 包含 > 仅域名/URL 命中。
 * @param {{ title?: string, host?: string, url?: string }} item
 * @param {string[]} terms
 * @returns {number} 0 表示未命中
 */
export function scoreCandidate(item, terms) {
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

/**
 * 按关键词筛选并排序候选，最多返回 SEARCH_LIMIT 条。
 * @template {{ title?: string, host?: string, url?: string }} T
 * @param {T[]} items
 * @param {string} keyword
 * @returns {T[]}
 */
export function rankCandidates(items, keyword) {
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
/**
 * 把命中的关键词包成 <mark class="search-hit">（用 textContent，不拼 HTML）。
 * @param {Element} parent
 * @param {string} text
 * @param {string[]} terms
 */
export function appendHighlighted(parent, text, terms) {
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
