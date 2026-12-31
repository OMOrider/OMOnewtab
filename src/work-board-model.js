/* 工作页便签洞洞板：纯数据模型、白名单清洗与归一化坐标换算。 */

export const WORK_BOARD_STORAGE_KEY = 'omo_work_board';
export const WORK_BOARD_SCHEMA_VERSION = 1;
export const MAX_NOTES = 100;
export const MAX_NOTE_TEXT = 4000;
export const NOTE_COLORS = ['blue', 'mint', 'lilac', 'cloud'];
export const WORK_NOTE_EDGE = 6;
export const WORK_BOARD_EXPORT_APP = 'OMOnewtab';
export const WORK_BOARD_EXPORT_KIND = 'work-board';
export const WORK_BOARD_IMPORT_MAX_BYTES = 2 * 1024 * 1024;
export const MAX_LINKS = 200;
export const DEFAULT_NOTE_WIDTH = 240;
export const MIN_NOTE_WIDTH = 200;
export const MAX_NOTE_WIDTH = 560;
export const MIN_NOTE_HEIGHT = 140;
export const MAX_NOTE_HEIGHT = 520;

/**
 * @typedef {{
 *   id: string,
 *   text: string,
 *   color: string,
 *   x: number,
 *   y: number,
 *   z: number,
 *   w: number,
 *   h: number,
 *   pinned: boolean,
 *   createdAt: number,
 *   updatedAt: number
 * }} WorkNote
 */

/**
 * @typedef {{
 *   id: string,
 *   from: string,
 *   to: string,
 *   createdAt: number
 * }} WorkLink
 */

/**
 * @typedef {{
 *   version: number,
 *   nextZ: number,
 *   notes: WorkNote[],
 *   links: WorkLink[]
 * }} WorkBoard
 */

/**
 * @param {number} v
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
export function clampNum(v, min, max) {
  return Math.min(Math.max(v, min), max);
}

/**
 * @param {any} color
 * @returns {string}
 */
export function normalizeNoteColor(color) {
  return NOTE_COLORS.indexOf(color) >= 0 ? color : 'blue';
}

/** @returns {WorkBoard} */
export function emptyWorkBoard() {
  return { version: WORK_BOARD_SCHEMA_VERSION, nextZ: 1, notes: [], links: [] };
}

/**
 * 深拷贝一份看板数据（避免调用方直接改到已渲染状态）。
 * @param {WorkBoard} board
 * @returns {WorkBoard}
 */
export function cloneWorkBoard(board) {
  return {
    version: WORK_BOARD_SCHEMA_VERSION,
    nextZ: board.nextZ,
    notes: board.notes.map(n => ({
      id: n.id, text: n.text, color: n.color, x: n.x, y: n.y, z: n.z, w: n.w, h: n.h, pinned: n.pinned === true,
      createdAt: n.createdAt, updatedAt: n.updatedAt
    })),
    links: (board.links || []).map(l => ({ id: l.id, from: l.from, to: l.to, createdAt: l.createdAt }))
  };
}

/**
 * 新建一张便签（调用方负责分配 id/z 与坐标）。
 * @param {{ id: string, text: string, color: string, x: number, y: number, z: number, w?: number, h?: number, pinned?: boolean, now?: number }} fields
 * @returns {WorkNote}
 */
export function makeWorkNote(fields) {
  const now = Number.isFinite(fields.now) ? Number(fields.now) : Date.now();
  return {
    id: String(fields.id),
    text: String(fields.text).replace(/\r\n?/g, '\n').slice(0, MAX_NOTE_TEXT),
    color: normalizeNoteColor(fields.color),
    x: clampNum(Number.isFinite(fields.x) ? fields.x : 0.45, 0, 1),
    y: clampNum(Number.isFinite(fields.y) ? fields.y : 0.40, 0, 1),
    z: Number.isFinite(fields.z) && fields.z > 0 ? Math.floor(fields.z) : 1,
    w: clampNum(Number.isFinite(fields.w) ? Number(fields.w) : DEFAULT_NOTE_WIDTH, MIN_NOTE_WIDTH, MAX_NOTE_WIDTH),
    h: Number.isFinite(fields.h) && Number(fields.h) > 0 ? clampNum(Number(fields.h), MIN_NOTE_HEIGHT, MAX_NOTE_HEIGHT) : 0,
    pinned: fields.pinned === true,
    createdAt: now,
    updatedAt: now
  };
}

/**
 * 新建一条连接两张便签的连线（调用方负责校验两张便签存在与不重复）。
 * @param {{ id: string, from: string, to: string, now?: number }} fields
 * @returns {WorkLink}
 */
export function makeWorkLink(fields) {
  const now = Number.isFinite(fields.now) ? Number(fields.now) : Date.now();
  return { id: String(fields.id), from: String(fields.from), to: String(fields.to), createdAt: now };
}

/**
 * 逐字段白名单清洗存储内容：坏数据尽量 salvage，不抛异常。
 * 未来版本（version > 1）只读：不渲染也不覆盖，避免旧代码破坏新格式。
 * @param {any} raw
 * @param {number} [now]
 * @returns {{ board: WorkBoard, readOnly: boolean, issues: string[] }}
 */
export function normalizeWorkBoard(raw, now = Date.now()) {
  /** @type {string[]} */
  const issues = [];
  if (raw && typeof raw === 'object' && typeof raw.version === 'number' && raw.version > WORK_BOARD_SCHEMA_VERSION) {
    return { board: emptyWorkBoard(), readOnly: true, issues: ['future-version'] };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { board: emptyWorkBoard(), readOnly: false, issues: ['invalid-root'] };
  }
  if (raw.version !== WORK_BOARD_SCHEMA_VERSION) issues.push('invalid-version');
  if (!Array.isArray(raw.notes)) {
    return { board: emptyWorkBoard(), readOnly: false, issues: issues.concat('invalid-notes') };
  }
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {WorkNote[]} */
  const notes = [];
  let truncatedCount = 0;
  let invalidCount = 0;
  let duplicateCount = 0;
  for (const item of raw.notes) {
    if (!item || typeof item !== 'object') { invalidCount++; continue; }
    if (typeof item.id !== 'string' || !item.id.trim()) { invalidCount++; continue; }
    const id = item.id;
    if (seen.has(id)) { duplicateCount++; continue; }
    if (typeof item.text !== 'string') { invalidCount++; continue; }
    const text = item.text.replace(/\r\n?/g, '\n');
    if (!text.trim()) { invalidCount++; continue; }
    const clipped = text.slice(0, MAX_NOTE_TEXT);
    if (clipped.length !== text.length) truncatedCount++;
    if (notes.length >= MAX_NOTES) { invalidCount++; continue; }
    seen.add(id);
    const created = Number.isFinite(item.createdAt) && item.createdAt > 0 ? Number(item.createdAt) : now;
    const updated = Number.isFinite(item.updatedAt) && item.updatedAt > 0 ? Number(item.updatedAt) : created;
    notes.push({
      id,
      text: clipped,
      color: normalizeNoteColor(item.color),
      x: clampNum(Number.isFinite(item.x) ? Number(item.x) : 0.45, 0, 1),
      y: clampNum(Number.isFinite(item.y) ? Number(item.y) : 0.40, 0, 1),
      z: Number.isFinite(item.z) && item.z > 0 ? Math.floor(Number(item.z)) : notes.length + 1,
      w: clampNum(Number.isFinite(item.w) ? Number(item.w) : DEFAULT_NOTE_WIDTH, MIN_NOTE_WIDTH, MAX_NOTE_WIDTH),
      h: Number.isFinite(item.h) && Number(item.h) > 0 ? clampNum(Number(item.h), MIN_NOTE_HEIGHT, MAX_NOTE_HEIGHT) : 0,
      pinned: item.pinned === true,
      createdAt: created,
      updatedAt: updated
    });
  }
  if (truncatedCount) issues.push('truncated-note');
  if (invalidCount) issues.push('invalid-note');
  if (duplicateCount) issues.push('duplicate-id');
  const maxZ = notes.reduce((m, n) => Math.max(m, n.z), 0);
  const rawNextZ = Number.isFinite(raw.nextZ) && raw.nextZ > 0 ? Math.floor(Number(raw.nextZ)) : 0;
  /* 连线：只保留两端都存在、非自连、id 与无向端点对均不重复的条目；旧数据/旧备份没有 links 视为空 */
  const noteIds = new Set(notes.map(n => n.id));
  if (raw.links !== undefined && !Array.isArray(raw.links)) issues.push('invalid-links');
  const rawLinks = Array.isArray(raw.links) ? raw.links : [];
  /** @type {WorkLink[]} */
  const links = [];
  const seenLinkIds = new Set();
  const seenPairs = new Set();
  let invalidLinks = 0;
  let duplicateLinks = 0;
  for (const item of rawLinks) {
    if (!item || typeof item !== 'object') { invalidLinks++; continue; }
    if (typeof item.id !== 'string' || !item.id.trim()) { invalidLinks++; continue; }
    if (typeof item.from !== 'string' || typeof item.to !== 'string' || item.from === item.to) { invalidLinks++; continue; }
    if (!noteIds.has(item.from) || !noteIds.has(item.to)) { invalidLinks++; continue; }
    const pair = [item.from, item.to].sort().join('|');
    if (seenLinkIds.has(item.id) || seenPairs.has(pair)) { duplicateLinks++; continue; }
    if (links.length >= MAX_LINKS) { invalidLinks++; continue; }
    seenLinkIds.add(item.id);
    seenPairs.add(pair);
    const created = Number.isFinite(item.createdAt) && item.createdAt > 0 ? Number(item.createdAt) : now;
    links.push({ id: item.id, from: item.from, to: item.to, createdAt: created });
  }
  if (invalidLinks) issues.push('invalid-link');
  if (duplicateLinks) issues.push('duplicate-link');
  return {
    board: { version: WORK_BOARD_SCHEMA_VERSION, nextZ: Math.max(rawNextZ, maxZ + 1), notes, links },
    readOnly: false,
    issues
  };
}

/**
 * 画布内可拖动范围的宽高（不含便签自身与两侧留边）。
 * @param {number} canvasW
 * @param {number} canvasH
 * @param {number} noteW
 * @param {number} noteH
 * @param {number} [edge]
 * @returns {{ rangeX: number, rangeY: number }}
 */
export function calcNoteRanges(canvasW, canvasH, noteW, noteH, edge = WORK_NOTE_EDGE) {
  return {
    rangeX: Math.max(0, canvasW - noteW - edge * 2),
    rangeY: Math.max(0, canvasH - noteH - edge * 2)
  };
}

/**
 * 归一化坐标（x/y ∈ [0,1]）→ 画布像素位置。
 * @param {number} x
 * @param {number} y
 * @param {number} canvasW
 * @param {number} canvasH
 * @param {number} noteW
 * @param {number} noteH
 * @param {number} [edge]
 * @returns {{ left: number, top: number, rangeX: number, rangeY: number }}
 */
export function normalizedToPixels(x, y, canvasW, canvasH, noteW, noteH, edge = WORK_NOTE_EDGE) {
  const { rangeX, rangeY } = calcNoteRanges(canvasW, canvasH, noteW, noteH, edge);
  return {
    left: edge + clampNum(Number.isFinite(x) ? x : 0.45, 0, 1) * rangeX,
    top: edge + clampNum(Number.isFinite(y) ? y : 0.40, 0, 1) * rangeY,
    rangeX,
    rangeY
  };
}

/**
 * 画布像素位置 → 归一化坐标；可拖动范围为 0 时保留原归一化值（只做视觉夹取）。
 * @param {number} left
 * @param {number} top
 * @param {number} rangeX
 * @param {number} rangeY
 * @param {number} [edge]
 * @param {number} [fallbackX]
 * @param {number} [fallbackY]
 * @returns {{ x: number, y: number }}
 */
export function pixelsToNormalized(left, top, rangeX, rangeY, edge = WORK_NOTE_EDGE, fallbackX = 0.45, fallbackY = 0.40) {
  return {
    x: rangeX > 0 ? clampNum((left - edge) / rangeX, 0, 1) : clampNum(fallbackX, 0, 1),
    y: rangeY > 0 ? clampNum((top - edge) / rangeY, 0, 1) : clampNum(fallbackY, 0, 1)
  };
}

/* ===== JSON 备份：导出（本机下载）/ 导入（本机文件选择，无联网） ===== */

/**
 * 生成可移植的导出对象：包含便签正文、颜色、归一化位置、层级与时间戳。
 * board 放在嵌套字段中，便于与原始 chrome.storage.local 数据区分，后者同样可被导入。
 * @param {WorkBoard} board
 * @param {number} [now]
 * @returns {{ app: string, kind: string, exportedAt: string, board: WorkBoard }}
 */
export function buildWorkBoardExport(board, now = Date.now()) {
  return {
    app: WORK_BOARD_EXPORT_APP,
    kind: WORK_BOARD_EXPORT_KIND,
    exportedAt: new Date(now).toISOString(),
    board: cloneWorkBoard(board)
  };
}

/**
 * @param {WorkBoard} board
 * @param {number} [now]
 * @returns {string}
 */
export function serializeWorkBoardExport(board, now = Date.now()) {
  return JSON.stringify(buildWorkBoardExport(board, now), null, 2) + '\n';
}

/**
 * 解析并严格校验导入文件（支持本扩展导出的 JSON 信封，也兼容直接保存的看板对象）。
 * 成功返回清洗后的看板（位置/内容/层级保留到合法范围），失败不修改任何数据。
 * @param {string} text
 * @param {number} [now]
 * @returns {{ ok: true, board: WorkBoard, warnings: string[], rawCount: number } | { ok: false, error: string }}
 */
export function parseWorkBoardImport(text, now = Date.now()) {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, error: '文件内容为空' };
  /** @type {any} */
  let data;
  try { data = JSON.parse(text); }
  catch (e) { return { ok: false, error: '不是有效的 JSON 文件' }; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, error: '文件格式不正确' };
  /** @type {any} */
  let candidate = data;
  if (Object.prototype.hasOwnProperty.call(data, 'board')) {
    if ((data.app != null && data.app !== WORK_BOARD_EXPORT_APP) || (data.kind != null && data.kind !== WORK_BOARD_EXPORT_KIND)) {
      return { ok: false, error: '不是 OMOnewtab 工作便签导出文件' };
    }
    candidate = data.board;
  } else if ((data.app != null && data.app !== WORK_BOARD_EXPORT_APP) || (data.kind != null && data.kind !== WORK_BOARD_EXPORT_KIND)) {
    return { ok: false, error: '不是 OMOnewtab 工作便签导出文件' };
  }
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return { ok: false, error: '缺少便签数据' };
  if (typeof candidate.version === 'number' && candidate.version > WORK_BOARD_SCHEMA_VERSION) {
    return { ok: false, error: '文件来自更新版本，当前版本无法导入' };
  }
  if (candidate.version !== WORK_BOARD_SCHEMA_VERSION) return { ok: false, error: '缺少便签数据版本信息或版本不受支持' };
  if (!Array.isArray(candidate.notes)) return { ok: false, error: '缺少便签列表（notes）' };
  if (candidate.notes.length > MAX_NOTES) return { ok: false, error: '便签数量超过上限（最多 ' + MAX_NOTES + ' 张）' };
  const res = normalizeWorkBoard(candidate, now);
  if (!res.board.notes.length && candidate.notes.length > 0) return { ok: false, error: '文件里没有可导入的有效便签' };
  return { ok: true, board: res.board, warnings: res.issues.slice(), rawCount: candidate.notes.length };
}
