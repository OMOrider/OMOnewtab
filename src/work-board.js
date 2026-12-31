/* 工作页便签洞洞板：渲染、编辑弹窗、Pointer 拖动、键盘移动与 chrome.storage.local 持久化。 */
import {
  WORK_BOARD_STORAGE_KEY, MAX_NOTES, MAX_NOTE_TEXT, NOTE_COLORS, WORK_NOTE_EDGE, MAX_LINKS,
  WORK_BOARD_IMPORT_MAX_BYTES,
  DEFAULT_NOTE_WIDTH, MIN_NOTE_WIDTH, MAX_NOTE_WIDTH, MIN_NOTE_HEIGHT, MAX_NOTE_HEIGHT,
  normalizeNoteColor, normalizeWorkBoard, emptyWorkBoard, cloneWorkBoard, makeWorkNote, makeWorkLink,
  calcNoteRanges, normalizedToPixels, pixelsToNormalized, clampNum,
  serializeWorkBoardExport, parseWorkBoardImport
} from './work-board-model.js';

const ICONS = {
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>'
};

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * @param {{ showToast?: (message: string, opts?: any) => any }} [deps]
 */
export function createWorkBoard(deps) {
  const toast = deps && typeof deps.showToast === 'function' ? deps.showToast : () => {};
  const $ = (id) => /** @type {any} */ (document.getElementById(id));
  const canvas = $('workBoardCanvas');
  const noteLayer = $('workNoteLayer');
  const linkLayer = $('workLinkLayer');
  const emptyState = $('workBoardEmpty');
  const emptyTitle = $('workBoardEmptyTitle');
  const emptySub = $('workBoardEmptySub');
  const retryBtn = $('btnWorkBoardRetry');
  const countEl = $('workNoteCount');
  const addBtn = $('btnAddWorkNote');
  const pinModeBtn = $('btnPinMode');
  const linkModeBtn = $('btnLinkMode');
  const exportBtn = $('btnExportWorkNotes');
  const importBtn = $('btnImportWorkNotes');
  const importInput = $('workImportFile');
  const mask = $('workNoteMask');
  const modal = mask.querySelector('.note-modal');
  const titleEl = $('workNoteModalTitle');
  const subEl = $('workNoteModalSub');
  const textarea = $('workNoteText');
  const errorEl = $('workNoteError');
  const cancelBtn = $('btnWorkNoteCancel');
  const saveBtn = $('btnWorkNoteSave');
  const DEFAULT_EMPTY_TITLE = emptyTitle.textContent;
  const DEFAULT_EMPTY_SUB = emptySub.textContent;

  /** @type {ReturnType<typeof emptyWorkBoard>} */
  let state = emptyWorkBoard();
  let loaded = false;
  let readOnly = false;
  let loadFailed = false;
  let editingId = null;
  let editingOldPos = null;
  let opener = null;
  let pendingFocusId = null;
  let drag = null;
  /** @type {'pin' | 'link' | null} */
  let activeTool = null;
  let linkFromId = null;
  let linkDrag = null;
  let resize = null;
  /** @type {{ x: number, y: number } | null} */
  let draftPos = null;
  /** @type {string | null} */
  let draftLinkFrom = null;
  let saving = false;
  let moveSaveTimer = 0;
  let lastWritten = '';
  let pendingExternal = false;
  /** @type {Promise<any>} */
  let queue = Promise.resolve();
  let bound = false;

  const makeId = () => (window.crypto && typeof crypto.randomUUID === 'function')
    ? crypto.randomUUID()
    : 'note-' + Date.now() + '-' + Math.random().toString(16).slice(2, 8);

  function colorRadios() {
    return /** @type {HTMLInputElement[]} */ (Array.from(modal.querySelectorAll('input[name="noteColor"]')));
  }

  function errorText(res) {
    if (!res) return '未知错误';
    if (res.reason === 'missing') return '便签已不存在';
    if (res.reason === 'limit') return '便签数量已达上限（' + MAX_NOTES + ' 张）';
    if (res.reason === 'readonly') return '当前数据版本较新，便签为只读';
    if (res.reason === 'read') return '读取本地存储失败';
    if (res.reason === 'write') return '写入本地存储失败';
    if (res.reason === 'empty') return '还没有便签可导出';
    if (res.reason === 'invalid') return '文件格式不正确';
    return '操作失败';
  }

  /* 新建 / 导出 / 导入三个入口跟随加载与只读状态启停 */
  function syncBoardActions() {
    const blocked = !loaded || loadFailed || readOnly;
    addBtn.disabled = blocked;
    pinModeBtn.disabled = blocked;
    linkModeBtn.disabled = blocked;
    importBtn.disabled = blocked;
    exportBtn.disabled = blocked || state.notes.length === 0;
    exportBtn.title = (blocked || state.notes.length === 0) ? '还没有便签可导出' : '导出便签 JSON（内容与位置）';
  }

  /* ===== 持久化队列 ===== */
  function enqueue(fn) {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  }

  async function readLatest() {
    if (!chrome.storage || !chrome.storage.local) throw new Error('storage.local unavailable');
    const got = await chrome.storage.local.get(WORK_BOARD_STORAGE_KEY);
    const raw = got ? got[WORK_BOARD_STORAGE_KEY] : undefined;
    if (raw == null) return { board: emptyWorkBoard(), readOnly: false, raw: null };
    const res = normalizeWorkBoard(raw);
    return { board: res.board, readOnly: res.readOnly, raw };
  }

  /**
   * 串行变更：每次写前重读存储 → 按 id 应用到最新文档 → 整份写回。
   * mutator 返回 { ok:false, reason } 时不写入。
   */
  function applyOp(mutator) {
    return enqueue(async () => {
      if (readOnly) return { ok: false, reason: 'readonly' };
      if (loadFailed) return { ok: false, reason: 'read' };
      let latest;
      try { latest = await readLatest(); }
      catch (e) { return { ok: false, reason: 'read', error: e }; }
      if (latest.readOnly) { readOnly = true; showReadOnlyState(); return { ok: false, reason: 'readonly' }; }
      const working = cloneWorkBoard(latest.board);
      let outcome;
      try { outcome = mutator(working); }
      catch (e) { return { ok: false, reason: 'internal', error: e }; }
      if (outcome && outcome.ok === false) return outcome;
      try {
        if (!chrome.storage || !chrome.storage.local) throw new Error('storage.local unavailable');
        await chrome.storage.local.set({ [WORK_BOARD_STORAGE_KEY]: working });
      } catch (e) { return { ok: false, reason: 'write', error: e }; }
      lastWritten = JSON.stringify(working);
      state = working;
      renderAndPosition();
      return { ok: true, result: outcome && outcome.result };
    });
  }

  /* ===== 状态与渲染 ===== */
  function resetEmptyState() {
    emptyTitle.textContent = DEFAULT_EMPTY_TITLE;
    emptySub.textContent = DEFAULT_EMPTY_SUB;
    retryBtn.classList.add('hidden');
  }

  function showLoadError() {
    cancelToolMode();
    emptyTitle.textContent = '读取便签失败';
    emptySub.textContent = '点击重试；已禁用新建，避免空白数据覆盖原内容';
    retryBtn.classList.remove('hidden');
    countEl.textContent = '—';
    syncBoardActions();
  }

  function showReadOnlyState() {
    cancelToolMode();
    emptyTitle.textContent = '便签数据来自更新版本';
    emptySub.textContent = '为避免破坏数据，这个版本只读取、不修改便签';
    retryBtn.classList.add('hidden');
    addBtn.disabled = true;
    countEl.textContent = '只读';
    emptyState.classList.remove('hidden');
    noteLayer.textContent = '';
    syncBoardActions();
  }

  function rotationFor(id) {
    let h = 0;
    for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
    return [-1.1, -0.55, 0, 0.55, 1.1][h % 5];
  }

  function positionNoteEl(el, note) {
    const rect = canvas.getBoundingClientRect();
    const w = el.offsetWidth || 240;
    const h = el.offsetHeight || 140;
    const pos = normalizedToPixels(note.x, note.y, rect.width, rect.height, w, h, WORK_NOTE_EDGE);
    el._left = pos.left;
    el._top = pos.top;
    el._geom = { rangeX: pos.rangeX, rangeY: pos.rangeY, w, h };
    el.style.setProperty('--z', String(note.z));
    el.style.transform = 'translate3d(' + pos.left + 'px, ' + pos.top + 'px, 0)';
  }

  function positionAllNotes() {
    if (drag) return;
    for (const el of noteLayer.children) {
      const note = state.notes.find(n => n.id === el.dataset.id);
      if (note) positionNoteEl(el, note);
    }
    renderLinks();
  }

  function positionSoon() {
    requestAnimationFrame(() => positionAllNotes());
  }

  function focusNote(id) {
    const el = noteLayer.querySelector('.note[data-id="' + id + '"]');
    if (el && typeof el.focus === 'function') {
      try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); }
    }
  }

  function makeLinkId() {
    return (window.crypto && typeof crypto.randomUUID === 'function')
      ? 'link-' + crypto.randomUUID()
      : 'link-' + Date.now() + '-' + Math.random().toString(16).slice(2, 8);
  }

  function clampNoteSize(w, h) {
    const rect = canvas.getBoundingClientRect();
    const maxW = Math.min(MAX_NOTE_WIDTH, Math.max(MIN_NOTE_WIDTH, rect.width - WORK_NOTE_EDGE * 2));
    const maxH = Math.min(MAX_NOTE_HEIGHT, Math.max(MIN_NOTE_HEIGHT, rect.height - WORK_NOTE_EDGE * 2));
    return { w: clampNum(w, MIN_NOTE_WIDTH, maxW), h: clampNum(h, MIN_NOTE_HEIGHT, maxH) };
  }

  /** 按便签保存的 w / h 设置尺寸；h === 0 表示沿用内容自适应高度（仅保留最小高度 140） */
  function applyNoteSize(el, inner, note) {
    el.style.width = (note.w || DEFAULT_NOTE_WIDTH) + 'px';
    if (note.h > 0) {
      el.classList.add('has-custom-size');
      inner.style.height = note.h + 'px';
    } else {
      el.classList.remove('has-custom-size');
      inner.style.height = '';
    }
  }

  function anchorPoint(el) {
    return {
      x: (el._left || 0) + (el.offsetWidth || DEFAULT_NOTE_WIDTH) / 2,
      y: (el._top || 0) + 7
    };
  }

  function draftPathD(sx, sy, ex, ey) {
    const dist = Math.hypot(ex - sx, ey - sy);
    const sag = Math.min(30, Math.max(8, dist * 0.07));
    const mx = (sx + ex) / 2;
    const my = (sy + ey) / 2 + sag;
    return 'M ' + sx.toFixed(1) + ' ' + sy.toFixed(1) + ' Q ' + mx.toFixed(1) + ' ' + my.toFixed(1) + ' ' + ex.toFixed(1) + ' ' + ey.toFixed(1);
  }

  function draftPosAt(clientX, clientY, offsetY) {
    const rect = canvas.getBoundingClientRect();
    const left = clientX - rect.left - DEFAULT_NOTE_WIDTH / 2;
    const top = clientY - rect.top - offsetY;
    const { rangeX, rangeY } = calcNoteRanges(rect.width, rect.height, DEFAULT_NOTE_WIDTH, MIN_NOTE_HEIGHT, WORK_NOTE_EDGE);
    const lc = rangeX > 0 ? clampNum(left, WORK_NOTE_EDGE, WORK_NOTE_EDGE + rangeX) : WORK_NOTE_EDGE;
    const tc = rangeY > 0 ? clampNum(top, WORK_NOTE_EDGE, WORK_NOTE_EDGE + rangeY) : WORK_NOTE_EDGE;
    return pixelsToNormalized(lc, tc, rangeX, rangeY, WORK_NOTE_EDGE, 0.45, 0.40);
  }

  function ensureDraftPath() {
    let p = linkLayer.querySelector('.work-link-draft');
    if (!p) {
      p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('class', 'work-link work-link-draft');
      p.setAttribute('aria-hidden', 'true');
      linkLayer.appendChild(p);
    }
    return p;
  }

  function updateModeUi() {
    if (linkFromId && !state.notes.some(n => n.id === linkFromId)) linkFromId = null;
    const linking = activeTool === 'link';
    const pinning = activeTool === 'pin';
    canvas.classList.toggle('is-linking', linking);
    canvas.classList.toggle('is-pinning', pinning);
    canvas.dataset.tool = activeTool || '';
    for (const el of noteLayer.children) {
      el.classList.toggle('is-link-source', linking && el.dataset.id === linkFromId);
    }
    pinModeBtn.classList.toggle('is-active', pinning);
    pinModeBtn.setAttribute('aria-pressed', pinning ? 'true' : 'false');
    linkModeBtn.classList.toggle('is-active', linking);
    linkModeBtn.setAttribute('aria-pressed', linking ? 'true' : 'false');
  }

  /* 连线画在便签层下方的独立 SVG 层：锚点是纸张顶部居中的胶带/图钉位置 */
  function renderLinks() {
    while (linkLayer.firstChild) linkLayer.removeChild(linkLayer.firstChild);
    if (!state.links || !state.links.length) return;
    /** @type {Map<string, any>} */
    const els = new Map();
    for (const el of noteLayer.children) {
      if (el.dataset && el.dataset.id && typeof el._left === 'number') els.set(el.dataset.id, el);
    }
    for (const link of state.links) {
      const a = els.get(link.from);
      const b = els.get(link.to);
      if (!a || !b) continue;
      const ax = a._left + (a.offsetWidth || 240) / 2;
      const ay = a._top + 7;
      const bx = b._left + (b.offsetWidth || 240) / 2;
      const by = b._top + 7;
      const dist = Math.hypot(bx - ax, by - ay);
      const sag = Math.min(34, Math.max(10, dist * 0.07));
      const cx = (ax + bx) / 2;
      const cy = (ay + by) / 2 + sag;
      const d = 'M ' + ax.toFixed(1) + ' ' + ay.toFixed(1) + ' Q ' + cx.toFixed(1) + ' ' + cy.toFixed(1) + ' ' + bx.toFixed(1) + ' ' + by.toFixed(1);
      const g = document.createElementNS(SVG_NS, 'g');
      g.setAttribute('class', 'work-link-group');
      g.setAttribute('data-link-id', link.id);
      const visible = document.createElementNS(SVG_NS, 'path');
      visible.setAttribute('d', d);
      visible.setAttribute('class', 'work-link');
      visible.setAttribute('aria-hidden', 'true');
      g.appendChild(visible);
      const hit = document.createElementNS(SVG_NS, 'path');
      hit.setAttribute('d', d);
      hit.setAttribute('class', 'work-link-hit');
      hit.setAttribute('tabindex', '0');
      hit.setAttribute('role', 'button');
      const na = state.notes.find(n => n.id === link.from);
      const nb = state.notes.find(n => n.id === link.to);
      const la = ((na && na.text.split('\n')[0]) || '便签').slice(0, 16);
      const lb = ((nb && nb.text.split('\n')[0]) || '便签').slice(0, 16);
      hit.setAttribute('aria-label', '取消连线：' + la + ' 与 ' + lb);
      hit.addEventListener('click', e => { e.stopPropagation(); removeLinkWithUndo(link.id); });
      hit.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          removeLinkWithUndo(link.id);
        }
      });
      g.appendChild(hit);
      linkLayer.appendChild(g);
    }
  }

  function noteActionButton(action, label, icon, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'note-action';
    btn.dataset.action = action;
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.innerHTML = icon;   // 仅静态图标常量，不含用户数据
    btn.addEventListener('pointerdown', e => e.stopPropagation());
    btn.addEventListener('click', e => {
      e.stopPropagation();
      onClick();
    });
    return btn;
  }

  function createNoteEl(note) {
    const el = /** @type {any} */ (document.createElement('article'));
    el.className = 'note' + (note.pinned ? ' is-pinned' : '') + (activeTool === 'link' && linkFromId === note.id ? ' is-link-source' : '');
    el.dataset.id = note.id;
    el.tabIndex = 0;
    el.setAttribute('role', 'group');
    el.setAttribute('aria-roledescription', '便签');
    el.setAttribute('aria-label', '便签：' + (note.text.split('\n')[0] || '').slice(0, 28));
    el.style.setProperty('--rot', rotationFor(note.id) + 'deg');

    const inner = document.createElement('div');
    inner.className = 'note-inner note-' + normalizeNoteColor(note.color);
    applyNoteSize(el, inner, note);

    const head = document.createElement('div');
    head.className = 'note-head';
    const tape = document.createElement('span');
    tape.className = 'note-tape';
    tape.setAttribute('aria-hidden', 'true');
    head.appendChild(tape);

    const pin = document.createElement('span');
    pin.className = 'note-pin';
    pin.setAttribute('aria-hidden', 'true');
    head.appendChild(pin);

    /* 顶部居中锚点：胶带与图钉共用同一块拖拽拉线热区；图钉只负责固定位置 */
    const anchor = document.createElement('span');
    anchor.className = 'note-anchor';
    anchor.setAttribute('aria-hidden', 'true');
    anchor.title = '按住胶带 / 图钉拖出连线（拖到另一张便签连接，拖到空白处新建）';
    anchor.addEventListener('pointerdown', e => {
      e.stopPropagation();
      startLinkDrag(e, note, el);
    });
    head.appendChild(anchor);

    const actions = document.createElement('div');
    actions.className = 'note-actions';
    actions.appendChild(noteActionButton('edit', '编辑便签', ICONS.edit, () => openEditor(note.id, el)));
    actions.appendChild(noteActionButton('delete', '删除便签', ICONS.trash, () => deleteNoteWithUndo(note.id)));
    head.appendChild(actions);

    const body = document.createElement('div');
    body.className = 'note-body';
    body.textContent = note.text;
    body.addEventListener('dblclick', e => {
      if (activeTool) return;
      e.preventDefault();
      openEditor(note.id, el);
    });

    inner.appendChild(head);
    inner.appendChild(body);

    const resizeHandle = document.createElement('button');
    resizeHandle.type = 'button';
    resizeHandle.className = 'note-resize';
    resizeHandle.title = '拖动调整便签大小（聚焦后方向键微调）';
    resizeHandle.setAttribute('aria-label', '调整便签大小');
    resizeHandle.addEventListener('pointerdown', e => startResize(e, note, el, resizeHandle));
    resizeHandle.addEventListener('keydown', e => onResizeKeydown(e, note, el));
    resizeHandle.addEventListener('click', e => e.stopPropagation());
    inner.appendChild(resizeHandle);
    el.appendChild(inner);

    head.addEventListener('pointerdown', e => startDrag(e, note, el));
    el.addEventListener('focusin', () => onNoteFocus(note, el));
    el.addEventListener('keydown', e => onNoteKeydown(e, note, el));
    el.addEventListener('click', e => {
      if (!activeTool) return;
      const target = /** @type {Element} */ (e.target);
      if (target && typeof target.closest === 'function' && target.closest('button')) return;
      e.preventDefault();
      e.stopPropagation();
      if (activeTool === 'pin') {
        togglePin(note.id);
        return;
      }
      if (linkFromId === note.id) {
        cancelToolMode();
        toast('已取消连线');
        return;
      }
      if (!linkFromId) {
        linkFromId = note.id;
        updateModeUi();
        toast('请点击另一张便签完成连线（Esc 取消）', { duration: 2600 });
        return;
      }
      completeLink(linkFromId, note.id);
    });
    return el;
  }

  function renderNotes() {
    noteLayer.textContent = '';
    for (const note of state.notes) {
      const el = createNoteEl(note);
      noteLayer.appendChild(el);
      positionNoteEl(el, note);
      if (pendingFocusId === note.id) {
        pendingFocusId = null;
        try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); }
      }
    }
    emptyState.classList.toggle('hidden', state.notes.length > 0);
    countEl.textContent = state.notes.length + ' 张';
    renderLinks();
    updateModeUi();
    syncBoardActions();
  }

  function renderAndPosition() {
    renderNotes();
    positionSoon();
  }

  /* ===== 置前（视觉立即生效；存储由松手时的单次操作写入） ===== */
  function bringToFrontVisual(note, el) {
    const top = state.notes.reduce((m, n) => Math.max(m, n.z), 0);
    if (note.z === top) return false;
    note.z = state.nextZ++;
    el.style.setProperty('--z', String(note.z));
    return true;
  }

  function persistFront(noteId) {
    return applyOp(working => {
      const n = working.notes.find(x => x.id === noteId);
      if (!n) return { ok: false, reason: 'missing' };
      n.z = working.nextZ++;
      return { ok: true };
    });
  }

  function onNoteFocus(note, el) {
    if (drag || linkDrag || resize || activeTool) return;   // 拖动/拉线/调大小/工具模式期间不触发置前写入（避免重建节点打断点击）
    if (bringToFrontVisual(note, el)) persistFront(note.id);
  }

  /* ===== 从图钉拉线：按住固定便签的顶部拖出连线；拖到另一张便签上即连接，拖到空白处松开新建便签并自动连好 ===== */
  function startLinkDrag(e, note, el) {
    if (e.button !== undefined && e.button !== 0) return;
    if (activeTool || linkFromId || drag || resize || linkDrag || !mask.classList.contains('hidden') || readOnly || loadFailed) return;
    const head = /** @type {any} */ (e.currentTarget);
    linkDrag = {
      note, el, head, pointerId: e.pointerId,
      startX: e.clientX, startY: e.clientY, moved: false, targetId: null
    };
    try { el.focus({ preventScroll: true }); } catch (err) { el.focus(); }
    try { head.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
    head.addEventListener('pointermove', onLinkDragMove);
    head.addEventListener('pointerup', onLinkDragEnd);
    head.addEventListener('pointercancel', onLinkDragCancel);
    head.addEventListener('lostpointercapture', onLinkDragLost);
    e.preventDefault();
  }

  function onLinkDragMove(e) {
    if (!linkDrag || e.pointerId !== linkDrag.pointerId) return;
    const dx = e.clientX - linkDrag.startX;
    const dy = e.clientY - linkDrag.startY;
    if (!linkDrag.moved) {
      if (Math.hypot(dx, dy) < 6) return;
      linkDrag.moved = true;
      linkDrag.el.classList.add('is-link-source');
      canvas.classList.add('is-link-dragging');
    }
    const rect = canvas.getBoundingClientRect();
    const ex = e.clientX - rect.left;
    const ey = e.clientY - rect.top;
    const a = anchorPoint(linkDrag.el);
    const path = ensureDraftPath();
    path.setAttribute('d', draftPathD(a.x, a.y, ex, ey));
    const under = document.elementFromPoint(e.clientX, e.clientY);
    const underNote = /** @type {any} */ (under && under.closest ? under.closest('.note') : null);
    const targetId = underNote && underNote.dataset.id !== linkDrag.note.id ? underNote.dataset.id : null;
    if (targetId !== linkDrag.targetId) {
      if (linkDrag.targetId) {
        const prevEl = noteLayer.querySelector('.note[data-id="' + linkDrag.targetId + '"]');
        if (prevEl) prevEl.classList.remove('is-link-target');
      }
      linkDrag.targetId = targetId;
      if (targetId) {
        const nextEl = noteLayer.querySelector('.note[data-id="' + targetId + '"]');
        if (nextEl) nextEl.classList.add('is-link-target');
      }
    }
    if (e.cancelable) e.preventDefault();
  }

  function cleanupLinkDrag(d) {
    d.head.removeEventListener('pointermove', onLinkDragMove);
    d.head.removeEventListener('pointerup', onLinkDragEnd);
    d.head.removeEventListener('pointercancel', onLinkDragCancel);
    d.head.removeEventListener('lostpointercapture', onLinkDragLost);
    try { d.head.releasePointerCapture(d.pointerId); } catch (err) { /* 忽略 */ }
    d.el.classList.remove('is-link-source');
    canvas.classList.remove('is-link-dragging');
    if (d.targetId) {
      const t = noteLayer.querySelector('.note[data-id="' + d.targetId + '"]');
      if (t) t.classList.remove('is-link-target');
    }
    const draft = linkLayer.querySelector('.work-link-draft');
    if (draft) draft.remove();
  }

  function finishLinkDrag(cancelled, clientX, clientY) {
    if (!linkDrag) return;
    const d = linkDrag;
    linkDrag = null;
    cleanupLinkDrag(d);
    if (pendingExternal) { pendingExternal = false; loadBoard(); return; }
    if (cancelled || !d.moved) return;
    if (d.targetId) {
      completeLink(d.note.id, d.targetId);
      return;
    }
    if (typeof clientX !== 'number' || typeof clientY !== 'number') return;
    const rect = canvas.getBoundingClientRect();
    const inside = clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
    if (!inside) return;
    const under = document.elementFromPoint(clientX, clientY);
    if (under && under.closest && (under.closest('.note') || under.closest('button'))) return;
    /* 拖到空白处：在松手位置新建便签，保存后自动与源便签连线（取消编辑则什么都不创建） */
    draftPos = draftPosAt(clientX, clientY, 7);
    draftLinkFrom = d.note.id;
    openEditor(null, addBtn);
  }

  function onLinkDragEnd(e) {
    if (!linkDrag || e.pointerId !== linkDrag.pointerId) return;
    finishLinkDrag(false, e.clientX, e.clientY);
  }
  function onLinkDragCancel(e) {
    if (!linkDrag || e.pointerId !== linkDrag.pointerId) return;
    finishLinkDrag(true);
  }
  function onLinkDragLost(e) {
    if (!linkDrag || e.pointerId !== linkDrag.pointerId) return;
    finishLinkDrag(false);
  }

  /* ===== 拖右下角调整大小（最小 200×140，最大 560×520 且不超出画布） ===== */
  function startResize(e, note, el, handle) {
    if (e.button !== undefined && e.button !== 0) return;
    if (readOnly || loadFailed || activeTool || !mask.classList.contains('hidden') || linkFromId || drag || linkDrag || resize) return;
    e.stopPropagation();
    e.preventDefault();
    const inner = /** @type {HTMLElement} */ (el.querySelector('.note-inner'));
    const startW = el.offsetWidth || note.w || DEFAULT_NOTE_WIDTH;
    const startH = el.offsetHeight || Math.max(note.h || 0, MIN_NOTE_HEIGHT);
    resize = {
      note, el, inner, handle, pointerId: e.pointerId,
      startX: e.clientX, startY: e.clientY, startW, startH,
      w: startW, h: startH, moved: false
    };
    try { handle.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
    handle.addEventListener('pointermove', onResizeMove);
    handle.addEventListener('pointerup', onResizeEnd);
    handle.addEventListener('pointercancel', onResizeCancel);
    handle.addEventListener('lostpointercapture', onResizeLost);
  }

  function onResizeMove(e) {
    if (!resize || e.pointerId !== resize.pointerId) return;
    const dx = e.clientX - resize.startX;
    const dy = e.clientY - resize.startY;
    if (!resize.moved) {
      if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
      resize.moved = true;
      resize.el.classList.add('is-resizing');
    }
    const dim = clampNoteSize(resize.startW + dx, resize.startH + dy);
    resize.w = dim.w;
    resize.h = dim.h;
    applyNoteSize(resize.el, resize.inner, { w: dim.w, h: dim.h });
    positionNoteEl(resize.el, resize.note);
    renderLinks();
    if (e.cancelable) e.preventDefault();
  }

  function cleanupResize(r) {
    r.handle.removeEventListener('pointermove', onResizeMove);
    r.handle.removeEventListener('pointerup', onResizeEnd);
    r.handle.removeEventListener('pointercancel', onResizeCancel);
    r.handle.removeEventListener('lostpointercapture', onResizeLost);
    try { r.handle.releasePointerCapture(r.pointerId); } catch (err) { /* 忽略 */ }
    r.el.classList.remove('is-resizing');
  }

  function finishResize(cancelled) {
    if (!resize) return;
    const r = resize;
    resize = null;
    cleanupResize(r);
    if (cancelled || !r.moved) {
      applyNoteSize(r.el, r.inner, r.note);
      positionNoteEl(r.el, r.note);
      renderLinks();
      return;
    }
    const id = r.note.id;
    const w = r.w;
    const h = r.h;
    pendingFocusId = id;
    applyOp(working => {
      const n = working.notes.find(x => x.id === id);
      if (!n) return { ok: false, reason: 'missing' };
      n.w = w;
      n.h = h;
      n.updatedAt = Date.now();
      return { ok: true };
    }).then(res => {
      if (res.ok) {
        if (pendingExternal) { pendingExternal = false; loadBoard(); }
        return;
      }
      const n = state.notes.find(x => x.id === id);
      const el = noteLayer.querySelector('.note[data-id="' + id + '"]');
      if (n && el) {
        const inner = /** @type {HTMLElement} */ (el.querySelector('.note-inner'));
        applyNoteSize(el, inner, n);
        positionNoteEl(el, n);
        renderLinks();
      }
      toast('调整大小保存失败：' + errorText(res), { type: 'error' });
    });
  }

  function onResizeEnd(e) {
    if (!resize || e.pointerId !== resize.pointerId) return;
    finishResize(false);
  }
  function onResizeCancel(e) {
    if (!resize || e.pointerId !== resize.pointerId) return;
    finishResize(true);
  }
  function onResizeLost(e) {
    if (!resize || e.pointerId !== resize.pointerId) return;
    finishResize(false);
  }

  function onResizeKeydown(e, note, el) {
    let dw = 0, dh = 0;
    const step = e.shiftKey ? 32 : 8;
    if (e.key === 'ArrowLeft') dw = -step;
    else if (e.key === 'ArrowRight') dw = step;
    else if (e.key === 'ArrowUp') dh = -step;
    else if (e.key === 'ArrowDown') dh = step;
    else return;
    e.preventDefault();
    e.stopPropagation();
    if (readOnly || loadFailed) return;
    const curW = el.offsetWidth || note.w || DEFAULT_NOTE_WIDTH;
    const curH = el.offsetHeight || Math.max(note.h || 0, MIN_NOTE_HEIGHT);
    const dim = clampNoteSize(curW + dw, curH + dh);
    const id = note.id;
    pendingFocusId = id;
    applyOp(working => {
      const n = working.notes.find(x => x.id === id);
      if (!n) return { ok: false, reason: 'missing' };
      n.w = dim.w;
      n.h = dim.h;
      n.updatedAt = Date.now();
      return { ok: true };
    }).then(res => {
      if (!res.ok) { toast('调整大小保存失败：' + errorText(res), { type: 'error' }); return; }
      const hEl = /** @type {HTMLElement | null} */ (noteLayer.querySelector('.note[data-id="' + id + '"] .note-resize'));
      if (hEl && typeof hEl.focus === 'function') {
        try { hEl.focus({ preventScroll: true }); } catch (err) { hEl.focus(); }
      }
    });
  }

  /* ===== 拖动与键盘移动 ===== */
  function startDrag(e, note, el) {
    if (e.button !== undefined && e.button !== 0) return;
    if (e.target && e.target.closest && e.target.closest('button')) return;
    if (activeTool) return;
    if (linkFromId) return;
    if (drag || resize || linkDrag || !mask.classList.contains('hidden') || readOnly || loadFailed) return;
    if (note.pinned) return;   // 图钉只固定位置；顶部胶带 / 图钉均可通过 .note-anchor 拉线
    const rect = canvas.getBoundingClientRect();
    const w = el.offsetWidth || 240;
    const h = el.offsetHeight || 140;
    const { rangeX, rangeY } = calcNoteRanges(rect.width, rect.height, w, h, WORK_NOTE_EDGE);
    const startLeft = typeof el._left === 'number' ? el._left : WORK_NOTE_EDGE;
    const startTop = typeof el._top === 'number' ? el._top : WORK_NOTE_EDGE;
    const brought = bringToFrontVisual(note, el);
    drag = {
      note, el, head: e.currentTarget, pointerId: e.pointerId,
      startX: e.clientX, startY: e.clientY, startLeft, startTop,
      left: startLeft, top: startTop, rangeX, rangeY,
      moved: false, originalX: note.x, originalY: note.y, brought
    };
    try { drag.head.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
    drag.head.addEventListener('pointermove', onDragMove);
    drag.head.addEventListener('pointerup', onDragEnd);
    drag.head.addEventListener('pointercancel', onDragCancel);
    drag.head.addEventListener('lostpointercapture', onDragLost);
    try { el.focus({ preventScroll: true }); } catch (err) { el.focus(); }
    e.preventDefault();
  }

  function onDragMove(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 5) return;
      drag.moved = true;
      drag.el.classList.add('is-dragging');
      canvas.classList.add('is-dragging');
    }
    let left = drag.startLeft + dx;
    let top = drag.startTop + dy;
    if (drag.rangeX > 0) left = clampNum(left, WORK_NOTE_EDGE, WORK_NOTE_EDGE + drag.rangeX);
    else left = drag.startLeft;
    if (drag.rangeY > 0) top = clampNum(top, WORK_NOTE_EDGE, WORK_NOTE_EDGE + drag.rangeY);
    else top = drag.startTop;
    drag.left = left;
    drag.top = top;
    drag.el._left = left;
    drag.el._top = top;
    drag.el.style.transform = 'translate3d(' + left + 'px, ' + top + 'px, 0)';
    renderLinks();
    if (e.cancelable) e.preventDefault();
  }

  function cleanupDragHandlers(d) {
    d.head.removeEventListener('pointermove', onDragMove);
    d.head.removeEventListener('pointerup', onDragEnd);
    d.head.removeEventListener('pointercancel', onDragCancel);
    d.head.removeEventListener('lostpointercapture', onDragLost);
    try { d.head.releasePointerCapture(d.pointerId); } catch (err) { /* 忽略 */ }
    d.el.classList.remove('is-dragging');
    canvas.classList.remove('is-dragging');
  }

  function endDrag(cancelled, fromLostCapture) {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (fromLostCapture) {
      // lostpointercapture 在 pointerup/pointercancel 之后也会触发：正常收尾即可
    }
    cleanupDragHandlers(d);
    if (cancelled) {
      const n = state.notes.find(x => x.id === d.note.id) || d.note;
      n.x = d.originalX;
      n.y = d.originalY;
      positionNoteEl(d.el, n);
      renderLinks();
      if (pendingExternal) { pendingExternal = false; loadBoard(); }
      return;
    }
    if (!d.moved) {
      if (d.brought) persistFront(d.note.id);
      return;
    }
    const p = pixelsToNormalized(d.left, d.top, d.rangeX, d.rangeY, WORK_NOTE_EDGE, d.originalX, d.originalY);
    const id = d.note.id;
    applyOp(working => {
      const n = working.notes.find(x => x.id === id);
      if (!n) return { ok: false, reason: 'missing' };
      n.x = p.x;
      n.y = p.y;
      n.z = working.nextZ++;
      n.updatedAt = Date.now();
      return { ok: true };
    }).then(res => {
      if (!res.ok) {
        const n = state.notes.find(x => x.id === id);
        if (n) {
          n.x = d.originalX;
          n.y = d.originalY;
          const el = noteLayer.querySelector('.note[data-id="' + id + '"]');
          if (el) positionNoteEl(el, n);
          renderLinks();
        }
        toast('移动保存失败：' + errorText(res), { type: 'error' });
        return;
      }
      if (pendingExternal) { pendingExternal = false; loadBoard(); }
    });
  }

  function onDragEnd(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    endDrag(false);
  }
  function onDragCancel(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    endDrag(true);
  }
  function onDragLost(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    endDrag(false);
  }

  function onNoteKeydown(e, note, el) {
    if (e.target !== el) return;
    if (e.key === 'F2') {
      e.preventDefault();
      openEditor(note.id, el);
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      deleteNoteWithUndo(note.id);
      return;
    }
    const step = e.shiftKey ? 32 : 8;
    let dx = 0, dy = 0;
    if (e.key === 'ArrowLeft') dx = -step;
    else if (e.key === 'ArrowRight') dx = step;
    else if (e.key === 'ArrowUp') dy = -step;
    else if (e.key === 'ArrowDown') dy = step;
    else return;
    e.preventDefault();
    if (readOnly || loadFailed) return;
    if (note.pinned) {
      toast('便签已用图钉固定，拔下图钉后可移动', { duration: 2500 });
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const w = el.offsetWidth || 240;
    const h = el.offsetHeight || 140;
    const { rangeX, rangeY } = calcNoteRanges(rect.width, rect.height, w, h, WORK_NOTE_EDGE);
    const curLeft = typeof el._left === 'number' ? el._left : WORK_NOTE_EDGE;
    const curTop = typeof el._top === 'number' ? el._top : WORK_NOTE_EDGE;
    const left = rangeX > 0 ? clampNum(curLeft + dx, WORK_NOTE_EDGE, WORK_NOTE_EDGE + rangeX) : curLeft;
    const top = rangeY > 0 ? clampNum(curTop + dy, WORK_NOTE_EDGE, WORK_NOTE_EDGE + rangeY) : curTop;
    const p = pixelsToNormalized(left, top, rangeX, rangeY, WORK_NOTE_EDGE, note.x, note.y);
    note.x = p.x;
    note.y = p.y;
    note.updatedAt = Date.now();
    positionNoteEl(el, note);
    renderLinks();
    const id = note.id;
    clearTimeout(moveSaveTimer);
    moveSaveTimer = setTimeout(() => {
      applyOp(working => {
        const n = working.notes.find(x => x.id === id);
        if (!n) return { ok: false, reason: 'missing' };
        n.x = p.x;
        n.y = p.y;
        n.updatedAt = Date.now();
        return { ok: true };
      }).then(res => {
        if (!res.ok) toast('移动保存失败：' + errorText(res), { type: 'error' });
      });
    }, 300);
  }

  /* ===== 编辑弹窗 ===== */
  function setError(message) {
    if (message) {
      errorEl.textContent = message;
      errorEl.classList.remove('hidden');
    } else {
      errorEl.textContent = '';
      errorEl.classList.add('hidden');
    }
  }

  function openEditor(noteId, sourceEl) {
    if (readOnly || loadFailed) {
      toast(readOnly ? '当前数据版本较新，便签为只读' : '读取便签失败，请先重试', { type: 'error' });
      return;
    }
    if (!mask.classList.contains('hidden')) return;
    cancelToolMode();
    const note = noteId ? state.notes.find(n => n.id === noteId) : null;
    if (noteId && !note) { toast('便签已不存在', { type: 'error' }); return; }
    if (note) { draftPos = null; draftLinkFrom = null; }
    editingId = note ? note.id : null;
    opener = sourceEl || document.activeElement;
    editingOldPos = null;
    if (note) {
      const oldEl = noteLayer.querySelector('.note[data-id="' + note.id + '"]');
      if (oldEl && typeof oldEl._left === 'number') editingOldPos = { left: oldEl._left, top: oldEl._top };
    }
    titleEl.textContent = note ? '编辑便签' : '新建便签';
    subEl.textContent = note ? '修改后点「保存」，便签会留在原来的位置。' : '写好后点「贴上去」，之后可以随时拖动位置。';
    saveBtn.textContent = note ? '保存' : '贴上去';
    textarea.value = note ? note.text : '';
    const color = note ? normalizeNoteColor(note.color) : 'blue';
    colorRadios().forEach(r => { r.checked = (r.value === color); });
    setError('');
    mask.classList.remove('hidden');
    document.body.classList.add('modal-open');
    requestAnimationFrame(() => {
      textarea.focus();
      try { textarea.setSelectionRange(textarea.value.length, textarea.value.length); } catch (e) { /* 忽略 */ }
    });
  }

  function closeEditor(restoreFocus) {
    if (mask.classList.contains('hidden')) return;
    mask.classList.add('hidden');
    document.body.classList.remove('modal-open');
    editingId = null;
    editingOldPos = null;
    draftPos = null;
    draftLinkFrom = null;
    if (restoreFocus) {
      const target = opener && (typeof document.contains !== 'function' || document.contains(opener)) ? opener : addBtn;
      try { target.focus({ preventScroll: true }); } catch (e) { try { target.focus(); } catch (e2) { /* 忽略 */ } }
    }
    opener = null;
    if (pendingExternal) {
      pendingExternal = false;
      loadBoard();
    }
  }

  async function saveEditor() {
    if (saving) return;
    const wasEditing = Boolean(editingId);
    const editKey = editingId;
    const oldPos = editingOldPos;
    const text = textarea.value.replace(/\r\n?/g, '\n');
    if (!text.trim()) { setError('便签内容不能为空'); textarea.focus(); return; }
    if (text.length > MAX_NOTE_TEXT) { setError('便签内容最多 ' + MAX_NOTE_TEXT + ' 个字符'); textarea.focus(); return; }
    const checked = colorRadios().find(r => r.checked);
    const color = normalizeNoteColor(checked ? checked.value : 'blue');
    const now = Date.now();
    const customPos = draftPos ? { x: draftPos.x, y: draftPos.y } : null;
    const linkFrom = draftLinkFrom;
    saving = true;
    saveBtn.disabled = true;
    try {
      if (wasEditing) {
        const id = editKey;
        const res = await applyOp(working => {
          const n = working.notes.find(x => x.id === id);
          if (!n) return { ok: false, reason: 'missing' };
          n.text = text;
          n.color = color;
          n.updatedAt = now;
          return { ok: true };
        });
        if (!res.ok) { setError('保存失败：' + errorText(res)); return; }
        /* 编辑后正文高度可能变化：按新的便签高度换算坐标，保持原像素位置 */
        const note = state.notes.find(n => n.id === id);
        const el = noteLayer.querySelector('.note[data-id="' + id + '"]');
        if (note && el && oldPos && typeof oldPos.left === 'number' && typeof oldPos.top === 'number') {
          const rect = canvas.getBoundingClientRect();
          const { rangeX, rangeY } = calcNoteRanges(rect.width, rect.height, el.offsetWidth || 240, el.offsetHeight || 140, WORK_NOTE_EDGE);
          const p = pixelsToNormalized(oldPos.left, oldPos.top, rangeX, rangeY, WORK_NOTE_EDGE, note.x, note.y);
          if (Math.abs(p.x - note.x) > 1e-6 || Math.abs(p.y - note.y) > 1e-6) {
            note.x = p.x;
            note.y = p.y;
            positionNoteEl(el, note);
            await applyOp(working => {
              const n = working.notes.find(x => x.id === id);
              if (n) { n.x = p.x; n.y = p.y; }
              return { ok: true };
            });
          } else {
            positionNoteEl(el, note);
          }
        }
        pendingExternal = false;
        pendingFocusId = id;
        closeEditor(false);
        renderAndPosition();
        focusNote(id);
        toast('便签已保存');
      } else {
        if (state.notes.length >= MAX_NOTES) { setError('便签数量已达上限（' + MAX_NOTES + ' 张）'); return; }
        const id = makeId();
        const count = state.notes.length;
        const pos = customPos || {
          x: clampNum(0.42 + (count % 5) * 0.06, 0.06, 0.88),
          y: clampNum(0.40 + (count % 5) * 0.07, 0.08, 0.78)
        };
        let linkCreated = false;
        const res = await applyOp(working => {
          if (working.notes.length >= MAX_NOTES) return { ok: false, reason: 'limit' };
          const note = makeWorkNote({
            id, text, color,
            x: pos.x,
            y: pos.y,
            z: working.nextZ++, now
          });
          working.notes.push(note);
          if (linkFrom && linkFrom !== id && working.notes.some(n => n.id === linkFrom) && working.links.length < MAX_LINKS) {
            working.links.push(makeWorkLink({ id: makeLinkId(), from: linkFrom, to: id, now }));
            linkCreated = true;
          }
          return { ok: true, result: note };
        });
        if (!res.ok) { setError('保存失败：' + errorText(res)); return; }
        pendingExternal = false;
        pendingFocusId = id;
        closeEditor(false);
        renderAndPosition();
        focusNote(id);
        toast(linkCreated ? '已贴到工作页并连好线' : '已贴到工作页');
      }
    } finally {
      saving = false;
      saveBtn.disabled = false;
    }
  }

  /* ===== 工具模式：右下角图钉 / 连线按钮进入模式，再点击便签操作；Esc / 点空白 / 再点按钮退出 ===== */
  function cancelToolMode() {
    if (!activeTool && !linkFromId) return;
    activeTool = null;
    linkFromId = null;
    updateModeUi();
  }

  function toggleToolMode(tool) {
    if (readOnly || loadFailed) {
      toast(readOnly ? '当前数据版本较新，便签为只读' : '读取便签失败，请先重试', { type: 'error' });
      return;
    }
    activeTool = activeTool === tool ? null : tool;
    linkFromId = null;
    updateModeUi();
    if (activeTool === 'pin') toast('图钉模式：点击便签固定或拔下图钉（Esc 退出）', { duration: 2800 });
    else if (activeTool === 'link') toast('连线模式：依次点击两张便签连线（Esc 退出）', { duration: 2800 });
  }

  function cancelLinkMode() {
    cancelToolMode();
  }

  async function completeLink(fromId, toId) {
    if (fromId === toId) {
      cancelToolMode();
      toast('已取消连线');
      return;
    }
    linkFromId = null;
    updateModeUi();
    pendingFocusId = toId;
    const res = await applyOp(working => {
      if (!working.notes.some(n => n.id === fromId) || !working.notes.some(n => n.id === toId)) return { ok: false, reason: 'missing' };
      const exists = working.links.some(l => (l.from === fromId && l.to === toId) || (l.from === toId && l.to === fromId));
      if (exists) return { ok: false, reason: 'exists' };
      if (working.links.length >= MAX_LINKS) return { ok: false, reason: 'limit' };
      const link = makeWorkLink({ id: makeLinkId(), from: fromId, to: toId, now: Date.now() });
      working.links.push(link);
      return { ok: true, result: link };
    });
    if (!res.ok) {
      if (res.reason === 'exists') toast('这两张便签已经连在一起了');
      else toast('连线失败：' + errorText(res), { type: 'error' });
      return;
    }
    focusNote(toId);
    toast('已把两张便签连在一起');
  }

  async function removeLinkWithUndo(linkId) {
    let removed = null;
    const res = await applyOp(working => {
      const idx = working.links.findIndex(l => l.id === linkId);
      if (idx < 0) return { ok: false, reason: 'missing' };
      removed = working.links[idx];
      working.links.splice(idx, 1);
      return { ok: true };
    });
    if (!res.ok) {
      toast('取消连线失败：' + errorText(res), { type: 'error' });
      return;
    }
    toast('已取消连线', {
      actionLabel: '撤销',
      duration: 6000,
      onAction: async () => {
        const target = removed;
        const undo = await applyOp(working => {
          if (!target) return { ok: false, reason: 'missing' };
          if (!working.notes.some(n => n.id === target.from) || !working.notes.some(n => n.id === target.to)) return { ok: false, reason: 'missing' };
          const exists = working.links.some(l => (l.from === target.from && l.to === target.to) || (l.from === target.to && l.to === target.from));
          if (exists) return { ok: false, reason: 'exists' };
          if (working.links.length >= MAX_LINKS) return { ok: false, reason: 'limit' };
          working.links.push({ ...target });
          return { ok: true };
        });
        if (!undo.ok) {
          toast('撤销失败：' + errorText(undo), { type: 'error' });
          return;
        }
        toast('已恢复连线');
      }
    });
  }

  /* ===== 图钉：把便签固定在板面上（锁定拖动与方向键移动），拔下后恢复可移动 ===== */
  async function togglePin(id) {
    if (readOnly || loadFailed) {
      toast(readOnly ? '当前数据版本较新，便签为只读' : '读取便签失败，请先重试', { type: 'error' });
      return;
    }
    if (!state.notes.some(n => n.id === id)) return;
    pendingFocusId = id;
    let pinnedNow = false;
    const res = await applyOp(working => {
      const n = working.notes.find(x => x.id === id);
      if (!n) return { ok: false, reason: 'missing' };
      n.pinned = !n.pinned;
      n.updatedAt = Date.now();
      pinnedNow = n.pinned;
      return { ok: true, result: pinnedNow };
    });
    if (!res.ok) {
      toast('图钉设置失败：' + errorText(res), { type: 'error' });
      return;
    }
    focusNote(id);
    toast(pinnedNow ? '已用图钉固定便签' : '已拔下图钉，便签可以移动了');
  }

  async function deleteNoteWithUndo(id) {
    let removed = null;
    /** @type {any[]} */
    let removedLinks = [];
    const res = await applyOp(working => {
      const idx = working.notes.findIndex(x => x.id === id);
      if (idx < 0) return { ok: false, reason: 'missing' };
      removed = working.notes[idx];
      removedLinks = working.links.filter(l => l.from === id || l.to === id);
      working.notes.splice(idx, 1);
      working.links = working.links.filter(l => l.from !== id && l.to !== id);
      return { ok: true };
    });
    if (!res.ok) {
      toast('删除失败：' + errorText(res), { type: 'error' });
      return;
    }
    if (linkFromId === id) { linkFromId = null; updateModeUi(); }
    try { addBtn.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
    toast('已删除便签', {
      actionLabel: '撤销',
      duration: 6000,
      onAction: async () => {
        const undo = await applyOp(working => {
          if (working.notes.some(x => x.id === removed.id)) return { ok: false, reason: 'exists' };
          if (working.notes.length >= MAX_NOTES) return { ok: false, reason: 'limit' };
          working.notes.push({ ...removed });
          for (const rl of removedLinks) {
            if (working.links.length >= MAX_LINKS) break;
            if (!working.links.some(l => l.id === rl.id)) working.links.push({ ...rl });
          }
          return { ok: true };
        });
        if (!undo.ok) {
          toast('撤销失败：' + errorText(undo), { type: 'error' });
          return;
        }
        pendingFocusId = removed.id;
        renderAndPosition();
        toast('已恢复便签');
      }
    });
  }

  /* ===== 本机 JSON 备份：导出 / 导入（替代联网同步，全程不发起网络请求） ===== */
  function exportFilename(now) {
    const p = n => String(n).padStart(2, '0');
    return 'omonewtab-work-notes-' + now.getFullYear() + p(now.getMonth() + 1) + p(now.getDate()) + '-' + p(now.getHours()) + p(now.getMinutes()) + '.json';
  }

  /** 导出前先等队列落盘并重读最新数据；返回 JSON 文本供下载/测试，不改动看板 */
  async function exportWorkBoardJSON() {
    await queue.catch(() => {});
    if (readOnly) return { ok: false, reason: 'readonly' };
    if (loadFailed) return { ok: false, reason: 'read' };
    let latest;
    try { latest = await readLatest(); }
    catch (e) { return { ok: false, reason: 'read', error: e }; }
    if (latest.readOnly) {
      readOnly = true;
      showReadOnlyState();
      return { ok: false, reason: 'readonly' };
    }
    if (!latest.board.notes.length) return { ok: false, reason: 'empty' };
    const now = new Date();
    return {
      ok: true,
      json: serializeWorkBoardExport(latest.board, now.getTime()),
      filename: exportFilename(now),
      count: latest.board.notes.length
    };
  }

  /** 触发浏览器本机下载（Blob + <a download>，不发起网络请求） */
  async function exportToFile() {
    const res = await exportWorkBoardJSON();
    if (!res.ok) {
      toast((res.reason === 'empty' ? '' : '导出失败：') + errorText(res), { type: 'error' });
      return res;
    }
    try {
      const blob = new Blob([res.json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) { /* 忽略 */ } }, 1000);
    } catch (e) {
      toast('导出失败：浏览器不支持本机下载', { type: 'error' });
      return { ok: false, reason: 'write', error: e };
    }
    toast('已导出 ' + res.count + ' 张便签');
    return res;
  }

  /**
   * 导入 JSON 文本并整板替换（经队列写前重读，保留内容/颜色/位置/层级），成功后可用 Toast 撤销。
   * 校验失败不改动当前看板；只读 / 读取失败状态由 applyOp 拒绝。
   */
  async function importWorkBoardText(text) {
    /** @type {any} */
    const parsed = parseWorkBoardImport(text);
    if (!parsed.ok) {
      toast('导入失败：' + parsed.error, { type: 'error' });
      return { ok: false, reason: 'invalid', error: parsed.error };
    }
    const incoming = parsed.board;
    /** @type {any} */
    let previous = null;
    const res = await applyOp(working => {
      previous = cloneWorkBoard(working);
      working.version = incoming.version;
      working.nextZ = incoming.nextZ;
      working.notes = incoming.notes.map(n => ({ ...n }));
      return { ok: true, result: incoming.notes.length };
    });
    if (!res.ok) {
      toast('导入失败：' + errorText(res), { type: 'error' });
      return { ok: false, reason: res.reason };
    }
    pendingExternal = false;
    const count = incoming.notes.length;
    const prevCount = previous ? previous.notes.length : 0;
    const cleaned = parsed.warnings.length ? '（部分内容已按规则清洗）' : '';
    const message = (count === 0 ? '已导入空看板' : '已导入 ' + count + ' 张便签')
      + (prevCount ? '（替换原有 ' + prevCount + ' 张）' : '') + cleaned;
    toast(message, {
      actionLabel: '撤销',
      duration: 6000,
      onAction: async () => {
        const snapshot = cloneWorkBoard(/** @type {any} */ (previous));
        const undo = await applyOp(working => {
          working.version = snapshot.version;
          working.nextZ = snapshot.nextZ;
          working.notes = snapshot.notes.map(n => ({ ...n }));
          return { ok: true };
        });
        if (!undo.ok) {
          toast('撤销失败：' + errorText(undo), { type: 'error' });
          return;
        }
        toast('已恢复导入前的便签');
      }
    });
    return { ok: true, count, warnings: parsed.warnings };
  }

  /** 读取用户选中的本地 .json 文件（File.text()，不上传） */
  async function importWorkBoardFile(file) {
    if (!file) return { ok: false, reason: 'empty' };
    if (file.size > WORK_BOARD_IMPORT_MAX_BYTES) {
      toast('导入失败：文件过大（最多 2 MB）', { type: 'error' });
      return { ok: false, reason: 'invalid', error: '文件过大' };
    }
    let text;
    try { text = await file.text(); }
    catch (e) {
      toast('导入失败：无法读取文件', { type: 'error' });
      return { ok: false, reason: 'read', error: e };
    }
    return importWorkBoardText(text);
  }

  /* ===== 初始读取与跨标签页同步 ===== */
  async function loadBoard() {
    loaded = false;
    loadFailed = false;
    syncBoardActions();
    resetEmptyState();
    try {
      if (!chrome.storage || !chrome.storage.local) throw new Error('storage.local unavailable');
      const got = await chrome.storage.local.get(WORK_BOARD_STORAGE_KEY);
      const raw = got ? got[WORK_BOARD_STORAGE_KEY] : undefined;
      if (raw == null) {
        state = emptyWorkBoard();
        readOnly = false;
        loaded = true;
        lastWritten = '';
        addBtn.disabled = false;
        resetEmptyState();
        renderAndPosition();
        return true;
      }
      const res = normalizeWorkBoard(raw);
      if (res.readOnly) {
        state = emptyWorkBoard();
        readOnly = true;
        loaded = true;
        lastWritten = JSON.stringify(raw);
        showReadOnlyState();
        renderNotes();
        return false;
      }
      state = res.board;
      readOnly = false;
      loaded = true;
      lastWritten = JSON.stringify(state);
      addBtn.disabled = false;
      resetEmptyState();
      renderAndPosition();
      return true;
    } catch (e) {
      loaded = true;
      loadFailed = true;
      readOnly = false;
      state = emptyWorkBoard();
      noteLayer.textContent = '';
      showLoadError();
      emptyState.classList.remove('hidden');
      return false;
    }
  }

  function handleStorageChanged(changes, area) {
    if (area !== 'local' || !changes || !Object.prototype.hasOwnProperty.call(changes, WORK_BOARD_STORAGE_KEY)) return;
    const ch = changes[WORK_BOARD_STORAGE_KEY];
    const newVal = ch ? ch.newValue : undefined;
    if (newVal == null) {
      if (lastWritten === '') return;
    } else if (lastWritten && JSON.stringify(newVal) === lastWritten) {
      return;   // 本页自己写入引发的 onChanged：去重
    }
    if (!mask.classList.contains('hidden') || drag || linkDrag || resize) {
      pendingExternal = true;
      if (!mask.classList.contains('hidden')) setError('其他标签页已更新，保存将覆盖该便签');
      return;
    }
    loadBoard();
  }

  /* ===== 事件绑定 ===== */
  function bind() {
    if (bound) return;
    bound = true;
    syncBoardActions();
    addBtn.addEventListener('click', () => {
      if (loadFailed) { loadBoard(); return; }
      cancelToolMode();
      draftPos = null;
      draftLinkFrom = null;
      openEditor(null, addBtn);
    });
    pinModeBtn.addEventListener('click', () => { toggleToolMode('pin'); });
    linkModeBtn.addEventListener('click', () => { toggleToolMode('link'); });
    exportBtn.addEventListener('click', () => { exportToFile(); });
    importBtn.addEventListener('click', () => {
      if (!loaded || loadFailed || readOnly) return;
      importInput.click();
    });
    importInput.addEventListener('change', () => {
      const file = importInput.files && importInput.files[0];
      importInput.value = '';
      if (file) importWorkBoardFile(file);
    });
    canvas.addEventListener('click', e => {
      if (!activeTool) return;
      const target = /** @type {Element} */ (e.target);
      if (target && typeof target.closest === 'function' && (target.closest('.note') || target.closest('button'))) return;
      cancelToolMode();
    });
    canvas.addEventListener('dblclick', e => {
      if (readOnly || loadFailed || !mask.classList.contains('hidden') || activeTool || linkFromId || drag || resize || linkDrag) return;
      const target = /** @type {Element} */ (e.target);
      if (target && typeof target.closest === 'function' && (target.closest('.note') || target.closest('button'))) return;
      draftPos = draftPosAt(e.clientX, e.clientY, 24);
      draftLinkFrom = null;
      openEditor(null, addBtn);
    });
    retryBtn.addEventListener('click', () => { loadBoard(); });
    cancelBtn.addEventListener('click', () => closeEditor(true));
    saveBtn.addEventListener('click', () => { saveEditor(); });
    mask.addEventListener('click', e => { if (e.target === e.currentTarget) closeEditor(true); });
    textarea.addEventListener('input', () => setError(''));
    textarea.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        saveEditor();
      }
    });
    mask.addEventListener('keydown', e => {
      if (e.key !== 'Tab') return;
      const focusables = [...modal.querySelectorAll('button, textarea, input:not([type="radio"])')]
        .filter(el => !el.disabled && el.offsetParent !== null);
      if (!focusables.length) { e.preventDefault(); return; }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (e.shiftKey) {
        if (active === first || !modal.contains(active)) { e.preventDefault(); last.focus(); }
      } else if (active === last || !modal.contains(active)) {
        e.preventDefault(); first.focus();
      }
    });
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => positionSoon());
    }
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(() => { if (!drag && !resize && !linkDrag) positionAllNotes(); }).observe(canvas);
    } else {
      window.addEventListener('resize', () => { if (!drag && !resize && !linkDrag) positionAllNotes(); });
    }
    if (chrome.storage && chrome.storage.onChanged && typeof chrome.storage.onChanged.addListener === 'function') {
      chrome.storage.onChanged.addListener(handleStorageChanged);
    }
  }

  async function init() {
    bind();
    return loadBoard();
  }

  return {
    init,
    isEditorOpen: () => !mask.classList.contains('hidden'),
    closeEditor,
    isDragging: () => Boolean(drag),
    cancelDrag: () => endDrag(true),
    isLinking: () => activeTool === 'link',
    cancelLinkMode,
    isLinkDragging: () => Boolean(linkDrag),
    cancelLinkDrag: () => finishLinkDrag(true),
    isResizing: () => Boolean(resize),
    cancelResize: () => finishResize(true),
    isPinning: () => activeTool === 'pin',
    cancelPinMode: () => cancelToolMode(),
    cancelToolMode,
    getToolMode: () => activeTool,
    exportWorkBoardJSON,
    exportToFile,
    importWorkBoardText,
    importWorkBoardFile,
    /* 仅测试/调试使用 */
    getState: () => cloneWorkBoard(state),
    isLoaded: () => loaded
  };
}
