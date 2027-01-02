/* 工作便签本地同步：纯合并逻辑（无 DOM / 无存储依赖，便于测试）。 */
import { cloneWorkBoard, MAX_NOTES, MAX_LINKS } from './work-board-model.js';

function noteMap(notes) {
  const m = new Map();
  for (const n of (notes || [])) m.set(n.id, n);
  return m;
}

function linkMap(links) {
  const m = new Map();
  for (const l of (links || [])) m.set(l.id, l);
  return m;
}

function mergeLinks(localLinks, remoteLinks, baseLinks) {
  const l = linkMap(localLinks);
  const r = linkMap(remoteLinks);
  const b = baseLinks ? linkMap(baseLinks) : new Map();
  const ids = new Set([...l.keys(), ...r.keys()]);
  const out = [];
  for (const id of ids) {
    const ll = l.get(id);
    const rl = r.get(id);
    if (ll && rl) {
      out.push((rl.createdAt || 0) > (ll.createdAt || 0) ? rl : ll);
    } else if (ll) {
      // 基线里已有而远端没有：视为远端删除；基线里没有则是本地新增
      if (!baseLinks || !b.has(id)) out.push(ll);
    } else if (rl) {
      if (!baseLinks || !b.has(id)) out.push(rl);
    }
  }
  return out.slice(0, MAX_LINKS);
}

/**
 * 合并两份看板；base 为上次同步成功的看板（三方可识别删除）。
 * 便签按 id + updatedAt 取新；删除仅在“另一方相对基线未改动”时生效，编辑优先保留。
 * @param {any} local
 * @param {any} remote
 * @param {any|null} [base]
 */
export function mergeWorkBoards(local, remote, base) {
  const l = cloneWorkBoard(local);
  const r = cloneWorkBoard(remote);
  const b = base ? cloneWorkBoard(base) : null;
  const lm = noteMap(l.notes);
  const rm = noteMap(r.notes);
  const bm = noteMap(b ? b.notes : null);
  const ids = new Set([...lm.keys(), ...rm.keys()]);
  const merged = [];
  for (const id of ids) {
    const ln = lm.get(id);
    const rn = rm.get(id);
    const bn = bm.get(id);
    if (ln && rn) {
      merged.push((rn.updatedAt || 0) > (ln.updatedAt || 0) ? rn : ln);
    } else if (ln) {
      if (!b || !bn) merged.push(ln);                          // 本地新增
      else if ((ln.updatedAt || 0) > (bn.updatedAt || 0)) merged.push(ln);   // 本地在基线后有编辑，保留
      // 否则：远端删除了且本地未改 → 跟随删除
    } else if (rn) {
      if (!b || !bn) merged.push(rn);                          // 远端新增
      else if ((rn.updatedAt || 0) > (bn.updatedAt || 0)) merged.push(rn);   // 远端在基线后有编辑，保留
    }
  }
  merged.sort((a, b2) => (a.z || 0) - (b2.z || 0) || String(a.id).localeCompare(String(b2.id)));
  const notes = merged.length > MAX_NOTES
    ? merged.slice().sort((a, b2) => (b2.updatedAt || 0) - (a.updatedAt || 0)).slice(0, MAX_NOTES)
    : merged;
  notes.sort((a, b2) => (a.z || 0) - (b2.z || 0) || String(a.id).localeCompare(String(b2.id)));
  const links = mergeLinks(l.links || [], r.links || [], b ? (b.links || []) : null);
  const maxZ = notes.reduce((m, n) => Math.max(m, (n.z || 0) + 1), 1);
  return {
    version: Math.max(l.version || 1, r.version || 1),
    nextZ: Math.max(l.nextZ || 1, r.nextZ || 1, maxZ),
    notes: notes.map(n => ({ ...n })),
    links: links.map(x => ({ ...x }))
  };
}

/** 两份看板是否完全相同（忽略版本等不影响内容的字段差异由调用方保证已 clone） */
export function boardsEqual(a, b) {
  try {
    return JSON.stringify(cloneWorkBoard(a)) === JSON.stringify(cloneWorkBoard(b));
  } catch (e) {
    return false;
  }
}
