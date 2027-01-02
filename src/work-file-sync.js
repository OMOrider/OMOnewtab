/* 工作便签本地同步文件夹：用 File System Access API 绑定一个 JSON 文件，自动写入并轮询读取外部改动。
 * 不发起任何网络请求；跨设备由用户自己的网盘/NAS 同步客户端负责。 */
import { WORK_BOARD_IMPORT_MAX_BYTES } from './work-board-model.js';
import {
  mergeWorkBoards, boardsEqual, boardContent, contentEqual,
  parseSyncBoard, serializeSyncBoard, composeLocalBoard
} from './work-sync-core.js';

const DB_NAME = 'omo-newtab';
const STORE = 'kv';
const RECORD_KEY = 'workBoardFile';
const WRITE_DEBOUNCE = 600;
const POLL_MS = 15000;

function openDb() {
  return new Promise((resolve, reject) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('indexedDB open failed'));
    } catch (e) { reject(e); }
  });
}

async function loadRecord() {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(RECORD_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch (e) { return null; }
}

async function saveRecord(rec) {
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      try { tx.objectStore(STORE).put(rec, RECORD_KEY); } catch (e) { reject(e); return; }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('tx aborted'));
    });
    return true;
  } catch (e) { return false; }
}

async function clearRecord() {
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch (e) { return false; }
}

function errorText(e) {
  if (!e) return '未知错误';
  if (e.name === 'NotAllowedError') return '未获得文件读写权限';
  if (e.name === 'NotFoundError') return '同步文件不存在';
  if (e.name === 'SecurityError') return '浏览器拒绝访问该文件';
  if (e.name === 'NoModificationAllowedError') return '同步文件被占用或为只读';
  return e.message || String(e);
}

/**
 * @param {{ workBoard: any, showToast?: (message: string, opts?: any) => any, showMenu?: (x: number, y: number, items: any[], opener?: any) => void }} deps
 */
export function createWorkFileSync(deps) {
  const toast = deps && typeof deps.showToast === 'function' ? deps.showToast : () => {};
  const showMenu = deps && typeof deps.showMenu === 'function' ? deps.showMenu : null;
  const $ = id => /** @type {any} */ (document.getElementById(id));
  const btn = $('btnWorkFileSync');
  const statusEl = $('workSyncStatus');

  let handle = null;
  let fileName = '';
  let bound = false;
  let permission = 'granted';
  let lastSyncedJson = '';
  let lastSyncAt = 0;
  let syncing = false;
  let applyingRemote = false;
  let dirty = false;
  let writeTimer = null;
  let pollTimer = null;
  let statusMode = 'unbound';
  let statusError = '';

  function setStatus(state, text, title) {
    if (statusEl) {
      statusEl.textContent = text;
      statusEl.dataset.state = state;
      statusEl.title = title || text;
    }
    if (btn) {
      btn.classList.toggle('is-bound', bound);
      btn.title = bound
        ? '本地同步：' + fileName + '（点击打开同步菜单）'
        : '绑定同步文件夹中的 JSON 文件（选择已有文件或新建），便签变更自动写入';
    }
  }

  function renderStatus() {
    if (!bound || !handle) {
      setStatus('unbound', '未绑定', '尚未绑定本地同步文件');
    } else if (permission !== 'granted') {
      setStatus('need-permission', '点击授权', '需要重新授权读写同步文件');
    } else if (syncing) {
      setStatus('syncing', '同步中…', '正在与同步文件交换数据');
    } else if (statusMode === 'error') {
      setStatus('error', '同步失败', statusError || '同步失败');
    } else if (lastSyncAt) {
      const d = new Date(lastSyncAt);
      const p = n => String(n).padStart(2, '0');
      setStatus('synced', '已同步 ' + p(d.getHours()) + ':' + p(d.getMinutes()), '上次同步：' + d.toLocaleString());
    } else {
      setStatus('bound', '待同步', '已绑定，等待同步');
    }
  }

  async function queryPerm() {
    if (!handle) return 'denied';
    try {
      if (typeof handle.queryPermission === 'function') return await handle.queryPermission({ mode: 'readwrite' });
      return 'granted';
    } catch (e) { return 'denied'; }
  }

  async function requestPerm() {
    if (!handle) return 'denied';
    try {
      if (typeof handle.requestPermission === 'function') return await handle.requestPermission({ mode: 'readwrite' });
      return 'granted';
    } catch (e) { return 'denied'; }
  }

  async function persist() {
    if (!bound || !handle) return;
    await saveRecord({ handle, fileName, lastSyncedJson, lastSyncAt });
  }

  async function readRemote() {
    const f = await handle.getFile();
    if (f.size > WORK_BOARD_IMPORT_MAX_BYTES) throw new Error('同步文件过大（最多 2 MB）');
    return await f.text();
  }

  async function writeRemote(text) {
    const w = await handle.createWritable();
    try {
      await w.write(text);
      await w.close();
    } catch (e) {
      try { if (typeof w.abort === 'function') await w.abort(); } catch (_) { /* 忽略 */ }
      throw e;
    }
  }

  /** 双向同步：读远端 → 与本地按基线合并 → 必要时更新本地/写回文件 */
  async function syncNow(opts) {
    const silent = !!(opts && opts.silent);
    if (!bound || !handle) return { ok: false, reason: 'unbound' };
    if (syncing) return { ok: false, reason: 'busy' };
    syncing = true;
    statusMode = 'synced';
    renderStatus();
    try {
      const q = await queryPerm();
      permission = q;
      if (q !== 'granted') {
        syncing = false;
        renderStatus();
        return { ok: false, reason: 'permission' };
      }
      const localRes = await deps.workBoard.getBoardForSync();
      if (!localRes || !localRes.ok) throw new Error('无法读取本地便签');
      const localBoard = localRes.board;
      const localContent = boardContent(localBoard);
      let remoteText = '';
      try {
        remoteText = await readRemote();
      } catch (e) {
        // 文件被删除/尚未同步下来：按空文件处理，后续写回会重新创建
        if (!e || (e.name !== 'NotFoundError')) throw e;
        remoteText = '';
      }
      let remoteContent = null;
      let layoutHints = null;
      if (remoteText.trim()) {
        const parsed = parseSyncBoard(remoteText, Date.now());
        if (!parsed.ok) throw new Error('同步文件内容无法解析：' + /** @type {any} */ (parsed).error);
        remoteContent = parsed.board;
        layoutHints = parsed.layoutHints;
      }
      let baseContent = null;
      if (lastSyncedJson) {
        const pb = parseSyncBoard(lastSyncedJson, Date.now());
        if (pb.ok) baseContent = pb.board;
      }
      /* 只合并内容（正文/颜色/时间戳/增删/连线），位置尺寸等布局不参与 */
      let mergedContent;
      if (!remoteContent || contentEqual(localContent, remoteContent)) mergedContent = localContent;
      else mergedContent = mergeWorkBoards(localContent, remoteContent, baseContent);

      /* 合并后的内容 + 本机布局：本机已有的便签位置原样保留，新便签只在本机找位置摆 */
      let canvas = null;
      try {
        if (typeof deps.workBoard.getCanvasSize === 'function') canvas = deps.workBoard.getCanvasSize();
      } catch (e) { canvas = null; }
      const mergedLocal = composeLocalBoard(mergedContent, localBoard, layoutHints, canvas);

      let applied = false;
      if (!boardsEqual(mergedLocal, localBoard)) {
        applyingRemote = true;
        try {
          const ar = await deps.workBoard.applySyncedBoard(mergedLocal);
          if (!ar || !ar.ok) throw new Error('写入本地便签失败');
          applied = true;
        } finally { applyingRemote = false; }
      }
      let wrote = false;
      if (!remoteContent || !contentEqual(mergedContent, remoteContent)) {
        const outJson = serializeSyncBoard(mergedContent, Date.now());
        await writeRemote(outJson);
        lastSyncedJson = outJson;
        wrote = true;
      } else {
        lastSyncedJson = remoteText;
      }
      dirty = false;
      lastSyncAt = Date.now();
      permission = 'granted';
      statusMode = 'synced';
      statusError = '';
      syncing = false;
      renderStatus();
      await persist();
      if (!silent && (wrote || applied)) toast('便签已同步（' + mergedContent.notes.length + ' 张）');
      return { ok: true, count: mergedContent.notes.length, wrote, applied };
    } catch (e) {
      syncing = false;
      if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) permission = await queryPerm();
      statusMode = 'error';
      statusError = errorText(e);
      renderStatus();
      if (!silent) toast('同步失败：' + statusError, { type: 'error' });
      return { ok: false, reason: 'error', error: statusError };
    }
  }

  function startPoll() {
    if (pollTimer) return;
    pollTimer = setInterval(() => { pollOnce(); }, POLL_MS);
  }

  async function pollOnce() {
    if (!bound || !handle || syncing || permission !== 'granted') return;
    try {
      const text = await readRemote();
      if (text !== lastSyncedJson || dirty) await syncNow({ silent: true });
    } catch (e) {
      if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) {
        permission = await queryPerm();
        renderStatus();
      }
      // NotFound/暂时网络盘不可用：等待下次轮询或用户手动同步
    }
  }

  /** 本地便签变化：防抖写回同步文件（仍先读远端合并，避免覆盖另一台电脑的改动） */
  function handleLocalChange() {
    if (applyingRemote || !bound || !handle) return;
    dirty = true;
    if (writeTimer) clearTimeout(writeTimer);
    writeTimer = setTimeout(() => {
      writeTimer = null;
      if (!bound || !handle) return;
      syncNow({ silent: true });
    }, WRITE_DEBOUNCE);
  }

  /** 绑定前先选方式：已有文件走「打开」对话框（不会弹覆盖确认），新建才走「保存」对话框 */
  function openBindMenu() {
    if (!showMenu || !btn) { pickFile('save'); return; }
    // 延后一拍再弹：这次点击还会冒泡到 document 的「点别处关菜单」监听，同步打开会被它立刻关掉
    setTimeout(() => {
      if (!showMenu || !btn) return;
      const rect = btn.getBoundingClientRect();
      showMenu(rect.left, rect.bottom + 4, [
        { label: '选择已有同步文件…', action: () => { pickFile('open'); } },
        { label: '新建同步文件…', action: () => { pickFile('save'); } }
      ], btn);
    }, 0);
  }

  async function pickFile(mode) {
    const w = /** @type {any} */ (window);
    const isOpen = mode === 'open';
    const picker = isOpen ? w.showOpenFilePicker : w.showSaveFilePicker;
    if (typeof picker !== 'function') {
      toast('当前浏览器不支持本地文件同步（需要 Edge / Chrome 102+）', { type: 'error' });
      return { ok: false, reason: 'unsupported' };
    }
    const types = [{ description: '便签同步文件（JSON）', accept: { 'application/json': ['.json'] } }];
    let fh;
    try {
      if (isOpen) {
        const picked = await w.showOpenFilePicker({ multiple: false, types });
        fh = Array.isArray(picked) ? picked[0] : picked;
      } else {
        fh = await w.showSaveFilePicker({ suggestedName: 'work-notes.json', types, excludeAcceptAllOption: false });
      }
    } catch (e) {
      if (!e || e.name !== 'AbortError') toast('选择同步文件失败：' + errorText(e), { type: 'error' });
      return { ok: false, reason: 'cancelled' };
    }
    if (!fh) return { ok: false, reason: 'empty' };
    // 「打开」拿到的句柄只有读权限，这里当场申请读写，避免绑定后写回时被拦住
    if (isOpen) {
      let p = 'granted';
      try {
        p = typeof fh.requestPermission === 'function' ? await fh.requestPermission({ mode: 'readwrite' }) : 'granted';
      } catch (e) { p = 'denied'; }
      if (p !== 'granted') {
        toast('未获得文件读写权限，未绑定', { type: 'error' });
        return { ok: false, reason: 'permission' };
      }
    }
    // 换绑时丢掉旧文件上还没写出去的防抖任务
    if (writeTimer) { clearTimeout(writeTimer); writeTimer = null; }
    handle = fh;
    fileName = fh.name || 'work-notes.json';
    bound = true;
    permission = 'granted';
    lastSyncedJson = '';
    lastSyncAt = 0;
    dirty = false;
    statusMode = 'bound';
    statusError = '';
    await persist();
    startPoll();
    const res = await syncNow({ silent: true });
    if (res.ok) toast('已绑定同步文件：' + fileName);
    else toast('已绑定同步文件，但同步失败：' + (res.error || '未知错误'), { type: 'error' });
    return res;
  }

  async function unbind() {
    if (writeTimer) { clearTimeout(writeTimer); writeTimer = null; }
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    handle = null;
    fileName = '';
    bound = false;
    permission = 'granted';
    lastSyncedJson = '';
    lastSyncAt = 0;
    dirty = false;
    syncing = false;
    statusMode = 'unbound';
    statusError = '';
    await clearRecord();
    renderStatus();
    toast('已解除本地同步绑定');
    return { ok: true };
  }

  async function onButtonClick() {
    if (!bound || !handle) { openBindMenu(); return; }
    const q = await queryPerm();
    permission = q;
    if (q !== 'granted') {
      const r = await requestPerm();
      permission = r;
      renderStatus();
      if (r !== 'granted') {
        toast('未获得文件读写权限，本地同步未启用', { type: 'error' });
        return;
      }
      startPoll();
      await syncNow({ silent: false });
      return;
    }
    if (!showMenu) { await syncNow({ silent: false }); return; }
    const rect = btn.getBoundingClientRect();
    showMenu(rect.left, rect.bottom + 4, [
      { label: '立即同步', action: () => { syncNow({ silent: false }); } },
      '-',
      { label: '更换同步文件', action: () => { openBindMenu(); } },
      { label: '解除绑定', action: () => { unbind(); }, danger: true }
    ], btn);
  }

  async function init() {
    if (btn) btn.addEventListener('click', onButtonClick);
    window.addEventListener('focus', () => { pollOnce(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) pollOnce(); });
    const rec = await loadRecord();
    if (rec && rec.handle) {
      handle = rec.handle;
      fileName = rec.fileName || handle.name || 'work-notes.json';
      lastSyncedJson = rec.lastSyncedJson || '';
      lastSyncAt = rec.lastSyncAt || 0;
      bound = true;
      permission = await queryPerm();
      statusMode = 'bound';
      renderStatus();
      startPoll();
      if (permission === 'granted') await syncNow({ silent: true });
    } else {
      renderStatus();
    }
  }

  return {
    init,
    handleLocalChange,
    openBindMenu,
    pickFile,
    unbind,
    syncNow,
    pollOnce,
    getStatus: () => ({ bound, fileName, permission, lastSyncAt, dirty, syncing, statusMode, statusError })
  };
}
