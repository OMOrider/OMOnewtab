/* 书签树纯工具：计数记忆化、根节点判断、父级查找、快照/恢复、全量收集、节点查找。 */

/* 书签计数记忆化：按节点对象缓存，同一棵树里每个分组/文件夹只递归统计一次 */
export const countCache = new WeakMap();
/**
 * 统计节点下书签数（WeakMap 按节点对象记忆化，同一棵树只递归一次）。
 * @param {any} node
 * @returns {number}
 */
export function countBookmarks(node) {
  if (!node) return 0;
  const cached = countCache.get(node);
  if (cached !== undefined) return cached;
  let n = 0;
  for (const c of (node.children || [])) {
    if (c.url) n++;
    else n += countBookmarks(c);
  }
  countCache.set(node, n);
  return n;
}

/* 浏览器根节点：书签栏 / 其他书签 / 移动设备书签（不可删除、不可改名） */
export const ROOT_IDS = ['1', '2', '3'];
export function isRootId(id) { return ROOT_IDS.includes(String(id)); }

/* 递归收集所有书签（按树顺序，跨文件夹） */
/**
 * 递归收集节点下所有书签（按树顺序）。
 * @param {any} node
 * @param {any[]} [out]
 * @returns {any[]}
 */
export function collectAllBookmarks(node, out) {
  for (const c of (node.children || [])) {
    if (c.url) out.push(c);
    else collectAllBookmarks(c, out);
  }
  return out;
}

/**
 * 列出可作为工具文件夹的文件夹（跳过移动设备书签 id 3 与书签节点）。
 * 包含「书签栏」「其他书签」根分组及其所有子文件夹；按标题去重（与 findFolder 首次命中顺序一致），
 * 每个选项带路径标签（如「书签栏 / 工具A」）便于同名/嵌套时区分。
 * @param {any} tree chrome.bookmarks.getTree() 的根节点（t[0]）
 * @returns {{ title: string, path: string }[]}
 */
export function collectFolderChoices(tree) {
  const seen = new Set();
  const out = [];
  const walk = (node, trail) => {
    for (const c of (node.children || [])) {
      if (c.url || c.id === '3') continue;
      const title = String(c.title || '').trim();
      const path = trail ? trail + ' / ' + title : title;
      if (title && !seen.has(title)) {
        seen.add(title);
        out.push({ title, path });
      }
      walk(c, path);
    }
  };
  if (tree && tree.children) walk(tree, '');
  return out;
}

/* 找到某节点的父文件夹（返回树节点；顶层根节点的父级为 null） */
/**
 * 找到某节点的父文件夹（顶层根节点的父级为 null）。
 * @param {any} node
 * @param {string} id
 * @returns {any}
 */
export function findParent(node, id) {
  for (const c of (node.children || [])) {
    if (c.id === id) return node;
    if (!c.url) {
      const r = findParent(c, id);
      if (r) return r;
    }
  }
  return null;
}

/* 删除前快照：只保留重建需要的字段（标题/网址/子节点递归），不依赖后续被改动的树对象 */
/**
 * 生成用于删除后撤销的节点快照（标题 + URL / 子节点递归）。
 * @param {any} node
 * @returns {any}
 */
export function snapshotNode(node) {
  return {
    title: node.title || '',
    url: node.url || '',
    children: node.children ? node.children.map(snapshotNode) : undefined
  };
}

/* 把快照节点按原位置重建（返回新建的节点） */
/**
 * 按快照把被删节点重建回 parentId 下的 index 位置。
 * @param {any} snap
 * @param {string} parentId
 * @param {number} index
 * @returns {Promise<any>}
 */
export async function restoreNode(snap, parentId, index) {
  const info = { parentId: parentId, title: snap.title };
  if (snap.url) info.url = snap.url;
  if (typeof index === 'number' && index >= 0) info.index = index;
  const created = await chrome.bookmarks.create(info);
  if (!snap.url) {
    let i = 0;
    for (const child of snap.children || []) {
      await restoreNode(child, created.id, i++);
    }
  }
  return created;
}

/**
 * 按 id 深度查找节点。
 * @param {any} node
 * @param {string} id
 * @returns {any}
 */
export function findNodeById(node, id) {
  if (!node) return null;
  if (node.id === id) return node;
  for (const c of (node.children || [])) {
    const r = findNodeById(c, id);
    if (r) return r;
  }
  return null;
}

/**
 * 判断 node 子树里是否包含 id。
 * @param {any} node
 * @param {string} id
 * @returns {boolean}
 */
export function nodeContainsId(node, id) {
  for (const c of (node.children || [])) {
    if (c.id === id) return true;
    if (nodeContainsId(c, id)) return true;
  }
  return false;
}
