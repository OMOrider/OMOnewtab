/* 工作页便签洞洞板：纯数据模型、白名单清洗与归一化坐标换算。 */

export const WORK_BOARD_STORAGE_KEY = 'omo_work_board';
export const WORK_BOARD_SCHEMA_VERSION = 1;
export const MAX_NOTES = 100;
export const MAX_NOTE_TEXT = 4000;
export const NOTE_COLORS = ['blue', 'mint', 'lilac', 'cloud'];
export const WORK_NOTE_EDGE = 6;

/**
 * @typedef {{
 *   id: string,
 *   text: string,
 *   color: string,
 *   x: number,
 *   y: number,
 *   z: number,
 *   createdAt: number,
 *   updatedAt: number
 * }} WorkNote
 */

/**
 * @typedef {{
 *   version: number,
 *   nextZ: number,
 *   notes: WorkNote[]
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
  return { version: WORK_BOARD_SCHEMA_VERSION, nextZ: 1, notes: [] };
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
      id: n.id, text: n.text, color: n.color, x: n.x, y: n.y, z: n.z,
      createdAt: n.createdAt, updatedAt: n.updatedAt
    }))
  };
}

/**
 * 新建一张便签（调用方负责分配 id/z 与坐标）。
 * @param {{ id: string, text: string, color: string, x: number, y: number, z: number, now?: number }} fields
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
    createdAt: now,
    updatedAt: now
  };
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
      createdAt: created,
      updatedAt: updated
    });
  }
  if (truncatedCount) issues.push('truncated-note');
  if (invalidCount) issues.push('invalid-note');
  if (duplicateCount) issues.push('duplicate-id');
  const maxZ = notes.reduce((m, n) => Math.max(m, n.z), 0);
  const rawNextZ = Number.isFinite(raw.nextZ) && raw.nextZ > 0 ? Math.floor(Number(raw.nextZ)) : 0;
  return {
    board: { version: WORK_BOARD_SCHEMA_VERSION, nextZ: Math.max(rawNextZ, maxZ + 1), notes },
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
