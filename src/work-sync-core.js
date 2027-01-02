/* 工作便签本地同步：纯合并逻辑（无 DOM / 无存储依赖，便于测试）。
 *
 * 同步文件只交换「内容」：正文、颜色、创建/修改时间、便签增删与连线关系。
 * 位置 x/y、尺寸 w/h、层级 z、图钉 pinned 属于每台设备自己的「布局」：不写入同步文件、
 * 不参与合并，也不刷新 updatedAt。同一份内容在不同屏幕尺寸的电脑上各自摆放，互不覆盖。
 */
import {
  WORK_BOARD_EXPORT_APP, WORK_BOARD_EXPORT_KIND, WORK_BOARD_SCHEMA_VERSION,
  WORK_NOTE_EDGE, MAX_NOTES, MAX_LINKS, DEFAULT_NOTE_WIDTH, MIN_NOTE_WIDTH, MAX_NOTE_WIDTH,
  MIN_NOTE_HEIGHT, MAX_NOTE_HEIGHT, normalizeWorkBoard, clampNum,
  calcNoteRanges, normalizedToPixels, pixelsToNormalized
} from './work-board-model.js';

export const SYNC_CONTENT_KIND = 'work-board-content';

/** 同步文件里的便签只保留这些字段 */
function contentNote(n) {
  return { id: n.id, text: n.text, color: n.color, createdAt: n.createdAt, updatedAt: n.updatedAt };
}

function contentLink(l) {
  return { id: l.id, from: l.from, to: l.to, createdAt: l.createdAt };
}

/**
 * 从任意看板（本机完整看板 / 同步文件里的内容看板）取出可同步的内容，丢掉布局字段。
 * @param {any} board
 */
export function boardContent(board) {
  return {
    version: WORK_BOARD_SCHEMA_VERSION,
    notes: ((board && board.notes) || []).map(contentNote),
    links: ((board && board.links) || []).map(contentLink)
  };
}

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
 * 合并两份便签「内容」；base 为上次同步成功的内容（三方可识别删除）。
 * 便签按 id + updatedAt 取新；删除仅在“另一方相对基线未改动”时生效，编辑优先保留。
 * 返回的看板只含内容字段（没有位置/尺寸/层级/图钉）。
 * @param {any} local
 * @param {any} remote
 * @param {any|null} [base]
 */
export function mergeWorkBoards(local, remote, base) {
  const l = boardContent(local);
  const r = boardContent(remote);
  const b = base ? boardContent(base) : null;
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
  const byCreated = (a, b2) => ((a.createdAt || 0) - (b2.createdAt || 0)) || String(a.id).localeCompare(String(b2.id));
  merged.sort(byCreated);
  const notes = merged.length > MAX_NOTES
    ? merged.slice().sort((a, b2) => (b2.updatedAt || 0) - (a.updatedAt || 0)).slice(0, MAX_NOTES).sort(byCreated)
    : merged;
  const links = mergeLinks(l.links, r.links, b ? b.links : null);
  const alive = new Set(notes.map(n => n.id));
  const validLinks = links.filter(x => alive.has(x.from) && alive.has(x.to)).map(contentLink);
  return {
    version: WORK_BOARD_SCHEMA_VERSION,
    notes: notes.map(contentNote),
    links: validLinks
  };
}

/** 两份「内容」是否相同（与字段顺序、布局无关） */
export function contentEqual(a, b) {
  try {
    const canon = (board) => {
      const c = boardContent(board);
      c.notes.sort((x, y) => String(x.id).localeCompare(String(y.id)));
      c.links.sort((x, y) => String(x.id).localeCompare(String(y.id)));
      return JSON.stringify(c);
    };
    return canon(a) === canon(b);
  } catch (e) { return false; }
}

/* ===== 同步文件（只含内容，不含布局） ===== */

/** 序列化同步文件：kind = work-board-content，便签只有 id/text/color/createdAt/updatedAt */
export function serializeSyncBoard(content, now = Date.now()) {
  const c = boardContent(content);
  return JSON.stringify({
    app: WORK_BOARD_EXPORT_APP,
    kind: SYNC_CONTENT_KIND,
    exportedAt: new Date(now).toISOString(),
    board: { version: WORK_BOARD_SCHEMA_VERSION, notes: c.notes, links: c.links }
  }, null, 2) + '\n';
}

/**
 * 解析同步文件。兼容新格式（work-board-content，无布局）与旧格式（work-board，带布局）：
 * 旧格式里的位置/尺寸只作为「本机还没有这张便签时」的初始摆放提示，不作为同步数据。
 * @param {string} text
 * @param {number} [now]
 * @returns {{ ok: true, board: any, layoutHints: Map<string, any> | null, warnings: string[] } | { ok: false, error: string }}
 */
export function parseSyncBoard(text, now = Date.now()) {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, error: '文件内容为空' };
  let data;
  try { data = JSON.parse(text); }
  catch (e) { return { ok: false, error: '不是有效的 JSON 文件' }; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, error: '文件格式不正确' };
  const hasBoardField = Object.prototype.hasOwnProperty.call(data, 'board');
  const kind = hasBoardField ? data.kind : undefined;
  if (data.app != null && data.app !== WORK_BOARD_EXPORT_APP) return { ok: false, error: '不是 OMOnewtab 工作便签同步文件' };
  if (kind != null && kind !== WORK_BOARD_EXPORT_KIND && kind !== SYNC_CONTENT_KIND) {
    return { ok: false, error: '不是 OMOnewtab 工作便签同步文件' };
  }
  const candidate = hasBoardField ? data.board : data;
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return { ok: false, error: '缺少便签数据' };
  if (typeof candidate.version === 'number' && candidate.version > WORK_BOARD_SCHEMA_VERSION) {
    return { ok: false, error: '同步文件来自更新版本，当前版本无法读取' };
  }
  if (candidate.version !== WORK_BOARD_SCHEMA_VERSION) return { ok: false, error: '缺少便签数据版本信息或版本不受支持' };
  if (!Array.isArray(candidate.notes)) return { ok: false, error: '缺少便签列表（notes）' };
  if (candidate.notes.length > MAX_NOTES) return { ok: false, error: '便签数量超过上限（最多 ' + MAX_NOTES + ' 张）' };
  const res = normalizeWorkBoard(candidate, now);
  if (!res.board.notes.length && candidate.notes.length > 0) return { ok: false, error: '同步文件里没有有效的便签' };
  const content = boardContent(res.board);
  const legacy = kind !== SYNC_CONTENT_KIND;
  let layoutHints = null;
  if (legacy) {
    layoutHints = new Map(res.board.notes.map(n => [n.id, { x: n.x, y: n.y, w: n.w, h: n.h }]));
  }
  return { ok: true, board: content, layoutHints, warnings: res.issues.slice() };
}

/* ===== 内容 + 本机布局 → 本机完整看板 ===== */

function slotFreeNorm(taken, x, y) {
  for (const t of taken) {
    if (Math.abs(t.x - x) < 0.18 && Math.abs(t.y - y) < 0.16) return false;
  }
  return true;
}

/** 没拿到画布尺寸时的兜底摆放：按常见窗口比例排成 3 列 */
function freeSlotNorm(taken) {
  for (let layer = 0; layer < 6; layer++) {
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 3; c++) {
        const x = clampNum(0.03 + c * 0.3 + layer * 0.05, 0, 0.9);
        const y = clampNum(0.04 + r * 0.25 + layer * 0.04, 0, 0.86);
        if (slotFreeNorm(taken, x, y)) return { x, y };
      }
    }
  }
  return { x: 0.45, y: 0.4 };
}

function overlapPx(a, b) {
  return a.left < b.left + b.w && a.left + a.w > b.left && a.top < b.top + b.h && a.top + a.h > b.top;
}

/** 按当前画布像素找一个不与已有便签重叠的格子（从左上往右下扫） */
function freeSlotPx(taken, canvas) {
  const edge = WORK_NOTE_EDGE;
  const w = DEFAULT_NOTE_WIDTH;
  const h = MIN_NOTE_HEIGHT;
  const { rangeX, rangeY } = calcNoteRanges(canvas.width, canvas.height, w, h, edge);
  const gap = 16;
  const stepX = w + gap;
  const stepY = h + 24;
  const cols = Math.max(1, Math.floor(rangeX / stepX) + 1);
  const rows = Math.max(1, Math.floor(rangeY / stepY) + 1);
  for (let layer = 0; layer < 6; layer++) {
    const off = layer * 18;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const left = Math.min(edge + rangeX, edge + c * stepX + off);
        const top = Math.min(edge + rangeY, edge + r * stepY + off);
        const box = { left, top, w, h };
        if (!taken.some(t => overlapPx(box, t))) return { left, top, rangeX, rangeY };
      }
    }
  }
  const k = taken.length;
  return { left: edge + Math.min(rangeX, (k % 6) * 26), top: edge + Math.min(rangeY, (k % 6) * 22), rangeX, rangeY };
}

/**
 * 把合并后的内容套回本机布局：
 * - 本机已有的便签：位置、尺寸、层级、图钉原样保留，只更新正文/颜色/时间戳；
 * - 其他设备新增、本机还没有的便签：旧格式文件用它的布局做初始摆放，新格式按当前画布找空位（不与已有便签重叠）；
 * - 本机已删除或远端删除的便签：不再出现在结果里。
 * @param {any} content 合并后的内容看板
 * @param {any} localBoard 本机完整看板
 * @param {Map<string, any> | null} [layoutHints] 旧格式同步文件里的布局提示
 * @param {{ width: number, height: number } | null} [canvas] 当前画布尺寸（给新便签找空位用）
 */
export function composeLocalBoard(content, localBoard, layoutHints, canvas) {
  const localNotes = (localBoard && localBoard.notes) || [];
  const localById = new Map(localNotes.map(n => [n.id, n]));
  const incoming = (content && content.notes) || [];
  const incomingById = new Map(incoming.map(n => [n.id, n]));
  let nextZ = Math.max(1, Number(localBoard && localBoard.nextZ) || 1);
  for (const n of localNotes) nextZ = Math.max(nextZ, (n.z || 0) + 1);

  const useCanvas = !!(canvas && canvas.width > 0 && canvas.height > 0);
  const takenPx = [];
  const takenNorm = [];
  if (useCanvas) {
    for (const n of localNotes) {
      const w = n.w || DEFAULT_NOTE_WIDTH;
      const h = Math.max(n.h || 0, MIN_NOTE_HEIGHT);
      const pos = normalizedToPixels(n.x, n.y, canvas.width, canvas.height, w, h, WORK_NOTE_EDGE);
      takenPx.push({ left: pos.left, top: pos.top, w, h });
    }
  } else {
    for (const n of localNotes) takenNorm.push({ x: n.x, y: n.y });
  }

  const notes = [];
  /* 按本机现有顺序保留仍存在的便签：布局/层级/图钉都是本机的，内容取合并结果 */
  for (const ln of localNotes) {
    const cn = incomingById.get(ln.id);
    if (!cn) continue;
    notes.push({
      id: ln.id, text: cn.text, color: cn.color,
      x: ln.x, y: ln.y, z: ln.z, w: ln.w, h: ln.h, pinned: ln.pinned === true,
      createdAt: cn.createdAt, updatedAt: cn.updatedAt
    });
  }
  /* 补上本机还没有的便签（其他设备新增的） */
  for (const cn of incoming) {
    if (localById.has(cn.id)) continue;
    const hint = layoutHints && typeof layoutHints.get === 'function' ? layoutHints.get(cn.id) : null;
    let layout;
    if (hint) {
      layout = {
        x: clampNum(Number.isFinite(hint.x) ? hint.x : 0, 0, 1),
        y: clampNum(Number.isFinite(hint.y) ? hint.y : 0, 0, 1),
        w: clampNum(Number.isFinite(hint.w) ? hint.w : DEFAULT_NOTE_WIDTH, MIN_NOTE_WIDTH, MAX_NOTE_WIDTH),
        h: Number(hint.h) > 0 ? clampNum(hint.h, MIN_NOTE_HEIGHT, MAX_NOTE_HEIGHT) : 0,
        pinned: false
      };
    } else if (useCanvas) {
      const slot = freeSlotPx(takenPx, canvas);
      const p = pixelsToNormalized(slot.left, slot.top, slot.rangeX, slot.rangeY, WORK_NOTE_EDGE, 0.45, 0.4);
      layout = { x: p.x, y: p.y, w: DEFAULT_NOTE_WIDTH, h: 0, pinned: false };
    } else {
      const slot = freeSlotNorm(takenNorm);
      layout = { x: slot.x, y: slot.y, w: DEFAULT_NOTE_WIDTH, h: 0, pinned: false };
    }
    if (useCanvas) {
      const pos = normalizedToPixels(layout.x, layout.y, canvas.width, canvas.height, layout.w, MIN_NOTE_HEIGHT, WORK_NOTE_EDGE);
      takenPx.push({ left: pos.left, top: pos.top, w: layout.w, h: MIN_NOTE_HEIGHT });
    } else {
      takenNorm.push({ x: layout.x, y: layout.y });
    }
    notes.push({
      id: cn.id, text: cn.text, color: cn.color,
      x: layout.x, y: layout.y, z: nextZ++, w: layout.w, h: layout.h, pinned: layout.pinned,
      createdAt: cn.createdAt, updatedAt: cn.updatedAt
    });
  }
  const alive = new Set(notes.map(n => n.id));
  const links = ((content && content.links) || [])
    .filter(l => alive.has(l.from) && alive.has(l.to))
    .map(l => ({ id: l.id, from: l.from, to: l.to, createdAt: l.createdAt }));
  return { version: WORK_BOARD_SCHEMA_VERSION, nextZ, notes, links };
}

/** 两份完整看板是否完全相同（比较前做同样的规范化：忽略引用与字段顺序差异） */
export function boardsEqual(a, b) {
  try {
    const canon = (board) => {
      const x = board || {};
      return JSON.stringify({
        nextZ: x.nextZ || 1,
        notes: (x.notes || []).map(n => ({ id: n.id, text: n.text, color: n.color, x: n.x, y: n.y, z: n.z, w: n.w, h: n.h, pinned: n.pinned === true, createdAt: n.createdAt, updatedAt: n.updatedAt })),
        links: (x.links || []).map(l => ({ id: l.id, from: l.from, to: l.to, createdAt: l.createdAt }))
      });
    };
    return canon(a) === canon(b);
  } catch (e) { return false; }
}
