/* 列表 roving tabindex：整张列表唯一 Tab 停靠点，焦点随方向键移动并在重绘后记忆。 */
import { el } from './utils.js';

/* ---------- 列表键盘导航：roving tabindex ----------
 * 整张收藏列表（分组头 + 书签行 + 文件夹行）只保留一个 Tab 停靠点：
 * 当前行 tabindex=0、其余 -1，用 ↑/↓ 移动时焦点跟着走，重绘后回到上次的行。
 * 每行右侧的编辑/删除按钮也只有当前行能 Tab 到，避免 N 行 × 2 个按钮大量停靠。 */
export const ROVING_SEL = '.bm-section-head, .bm-row, .bm-folder-row';
export const roving = { id: null };   // 上次聚焦的行（下次 Tab 进列表落在这里）

export function rovingItems() {
  const list = el('bookmarkList');
  if (!list) return [];
  return [...list.querySelectorAll(ROVING_SEL)].filter(r => r.offsetParent !== null);
}

export function rovingAllItems() {
  const list = el('bookmarkList');
  return list ? [...list.querySelectorAll(ROVING_SEL)] : [];
}

export function rovingItemFrom(target) {
  if (!target || typeof target.closest !== 'function') return null;
  return target.closest(ROVING_SEL);
}

/* 把一项设为唯一 Tab 停靠点：其余行（含折叠隐藏的行）与行内按钮全部退出 Tab 序列 */
export function setRovingActive(active) {
  rovingAllItems().forEach(item => {
    const isActive = item === active;
    item.tabIndex = isActive ? 0 : -1;
    item.querySelectorAll('.icon-btn').forEach(btn => { btn.tabIndex = isActive ? 0 : -1; });
  });
}

/* 渲染或展开/收起后重新分配：优先回到 roving.id；不在可见列表里就取第一项 */
export function applyRovingTabindex() {
  const items = rovingItems();
  if (!items.length) return null;
  let active = roving.id ? items.find(i => i.dataset.id === roving.id) : null;
  if (!active) active = items[0];
  roving.id = active.dataset.id;
  setRovingActive(active);
  return active;
}

/* 把焦点移到某行并让它成为唯一 Tab 停靠点 */
export function focusRovingItem(item) {
  if (!item) return;
  roving.id = item.dataset.id;
  setRovingActive(item);
  if (typeof item.focus === 'function') item.focus();
}
