// 重新生成 README 界面截图（docs/01-home.png、02-favs.png、03-private.png、04-multi-select.png、05-new-folder.png）。
// 用法：node tools/screenshots.mjs   （需要 Node 18+ 与本机 Edge/Chrome；可用 BROWSER_PATH 指定浏览器）
// 用演示数据（demo fixture，不含任何真实用户书签）在无头浏览器里渲染真实扩展页面并截图。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = path.join(ROOT, 'docs');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'omo-shots-'));
for (const f of ['newtab.html', 'newtab.js', 'style.css', 'manifest.json']) {
  fs.copyFileSync(path.join(ROOT, f), path.join(tmp, f));
}
for (const d of ['src', 'fonts', 'icons']) fs.cpSync(path.join(ROOT, d), path.join(tmp, d), { recursive: true });

const STUB = `
(function () {
  localStorage.setItem('omo_shots_sync', JSON.stringify({ faviconCdn: true }));
  const now = Date.now(), DAY = 86400000;
  // 工作页便签演示数据（只存在本地；不随 sync 同步）
  localStorage.setItem('omo_shots_local', JSON.stringify({
    omo_work_board: {
      version: 1,
      nextZ: 5,
      links: [{ id: 'l1', from: 'n1', to: 'n2', createdAt: now - 500 }],
      notes: [
        { id: 'n1', text: 'CAD 快捷键\\nL 直线 · C 圆 · TR 修剪\\nESC 取消 · 空格 重复上一命令', color: 'blue', x: 0.05, y: 0.12, z: 1, pinned: true, createdAt: now - 4000, updatedAt: now - 4000 },
        { id: 'n2', text: '今日重点\\n1. 确认洞洞板和便签的配色方向\\n2. 随手贴一张便签试试', color: 'mint', x: 0.56, y: 0.07, z: 2, createdAt: now - 3000, updatedAt: now - 3000 },
        { id: 'n3', text: '小贴士\\n按住便签顶部拖动，\\n松手后会自动记住位置。', color: 'cloud', x: 0.07, y: 0.55, z: 3, createdAt: now - 2000, updatedAt: now - 2000 },
        { id: 'n4', text: '灵感\\n工作页不是表格，\\n是一块可以随手贴东西的板。', color: 'lilac', x: 0.40, y: 0.36, z: 4, createdAt: now - 1000, updatedAt: now - 1000 }
      ]
    }
  }));
  const bm = (id, title, url, parentId, index, ageDays) => ({
    id, title, url, parentId, index, dateAdded: now - Math.round(ageDays * DAY)
  });
  const tree = { id: '0', title: '', children: [
    { id: '1', title: '书签栏', parentId: '0', children: [
      { id: 'fa', title: '工具A', parentId: '1', index: 0, children: [
        bm('t1', 'Claude', 'https://claude.ai', 'fa', 0, 0.2),
        bm('t2', 'ChatGPT', 'https://chatgpt.com', 'fa', 1, 0.4),
        bm('t3', 'DeepSeek', 'https://chat.deepseek.com', 'fa', 2, 0.6),
        bm('t4', 'Kimi', 'https://kimi.moonshot.cn', 'fa', 3, 0.8),
        bm('t5', 'Gemini', 'https://gemini.google.com', 'fa', 4, 9),
        bm('t6', '通义千问', 'https://tongyi.aliyun.com', 'fa', 5, 10)
      ] },
      { id: 'fj', title: '技术', parentId: '1', index: 1, children: [
        bm('j1', 'GitHub', 'https://github.com', 'fj', 0, 1.2),
        bm('j2', 'MDN Web Docs', 'https://developer.mozilla.org', 'fj', 1, 5),
        bm('j3', 'Stack Overflow', 'https://stackoverflow.com', 'fj', 2, 2.5),
        bm('j4', 'Vite', 'https://vitejs.dev', 'fj', 3, 6),
        bm('j5', 'React 官方文档', 'https://react.dev', 'fj', 4, 7),
        bm('j6', 'Node.js', 'https://nodejs.org', 'fj', 5, 8)
      ] },
      { id: 'fd', title: '设计', parentId: '1', index: 2, children: [
        bm('d1', 'Figma', 'https://www.figma.com', 'fd', 0, 3),
        bm('d2', 'Dribbble', 'https://dribbble.com', 'fd', 1, 6.5),
        bm('d3', 'Behance', 'https://www.behance.net', 'fd', 2, 7.5),
        bm('d4', '站酷', 'https://www.zcool.com.cn', 'fd', 3, 11),
        bm('d5', 'Canva', 'https://www.canva.cn', 'fd', 4, 12)
      ] },
      { id: 'fx', title: '学习', parentId: '1', index: 3, children: [
        bm('x1', '掘金', 'https://juejin.cn', 'fx', 0, 5.5),
        bm('x2', '少数派', 'https://sspai.com', 'fx', 1, 6.2),
        bm('x3', '阮一峰的网络日志', 'https://www.ruanyifeng.com/blog/', 'fx', 2, 9.5),
        bm('x4', 'CSS-Tricks', 'https://css-tricks.com', 'fx', 3, 10.5)
      ] },
      { id: 'fg', title: '购物', parentId: '1', index: 4, children: [
        bm('g1', '淘宝', 'https://www.taobao.com', 'fg', 0, 2),
        bm('g2', '京东', 'https://www.jd.com', 'fg', 1, 13),
        bm('g3', '拼多多', 'https://www.pinduoduo.com', 'fg', 2, 13.5)
      ] },
      bm('s1', '知乎', 'https://www.zhihu.com', '1', 5, 15),
      bm('s2', '微博', 'https://weibo.com', '1', 6, 16)
    ] },
    { id: '2', title: '其他书签', parentId: '0', children: [
      { id: 'fb', title: '工具B', parentId: '2', index: 0, children: [
        bm('p1', '阿里云盘', 'https://www.aliyundrive.com', 'fb', 0, 1),
        bm('p2', 'Obsidian', 'https://obsidian.md', 'fb', 1, 4),
        bm('p3', 'Notion', 'https://www.notion.so', 'fb', 2, 2.2),
        bm('p4', '语雀', 'https://www.yuque.com', 'fb', 3, 14),
        bm('p5', '滴答清单', 'https://dida365.com', 'fb', 4, 14.5),
        bm('p6', '飞书', 'https://www.feishu.cn', 'fb', 5, 15.5)
      ] },
      { id: 'fc', title: '工具C', parentId: '2', index: 1, children: [
        bm('c1', '网易云音乐', 'https://music.163.com', 'fc', 0, 1.5),
        bm('c2', '豆瓣', 'https://www.douban.com', 'fc', 1, 16.5),
        bm('c3', '小红书', 'https://www.xiaohongshu.com', 'fc', 2, 17),
        bm('c4', 'AcFun', 'https://www.acfun.cn', 'fc', 3, 17.5)
      ] },
      { id: 'fs', title: '稍后读', parentId: '2', index: 2, children: [
        bm('r1', '微信读书', 'https://weread.qq.com', 'fs', 0, 18),
        bm('r2', 'Medium', 'https://medium.com', 'fs', 1, 19),
        bm('r3', '哔哩哔哩', 'https://www.bilibili.com', 'fs', 2, 3.5)
      ] },
      bm('s3', '国家统计局', 'https://www.stats.gov.cn', '2', 3, 20)
    ] },
    { id: '3', title: '移动设备书签', parentId: '0', children: [] }
  ] };
  const clone = o => JSON.parse(JSON.stringify(o));
  const find = (id, node) => {
    node = node || tree;
    if (node.id === id) return node;
    for (const c of (node.children || [])) { const r = find(id, c); if (r) return r; }
    return null;
  };
  const chromeStub = {
    runtime: { getURL: p => location.origin + '/' + String(p).replace(/^\\/+/, '') },
    storage: {
      sync: {
        get(defaults) {
          let saved = {};
          try { saved = JSON.parse(localStorage.getItem('omo_shots_sync') || '{}'); } catch (e) {}
          return Promise.resolve(Object.assign({}, defaults, saved));
        },
        set() { return Promise.resolve(); }
      },
      local: {
        get(keys) {
          let saved = {};
          try { saved = JSON.parse(localStorage.getItem('omo_shots_local') || '{}'); } catch (e) {}
          if (typeof keys === 'string') return Promise.resolve(saved[keys] === undefined ? {} : { [keys]: saved[keys] });
          return Promise.resolve(Object.assign({}, saved));
        },
        set(obj) {
          let saved = {};
          try { saved = JSON.parse(localStorage.getItem('omo_shots_local') || '{}'); } catch (e) {}
          Object.assign(saved, obj);
          localStorage.setItem('omo_shots_local', JSON.stringify(saved));
          return Promise.resolve();
        }
      },
      onChanged: { addListener() {} }
    },
    bookmarks: {
      getTree() { return Promise.resolve([clone(tree)]); },
      create() { return Promise.resolve({ id: 'new' }); },
      update() { return Promise.resolve({}); },
      move() { return Promise.resolve({}); },
      remove() { return Promise.resolve({}); },
      removeTree() { return Promise.resolve({}); },
      onCreated: { addListener() {} }, onRemoved: { addListener() {} },
      onChanged: { addListener() {} }, onMoved: { addListener() {} }
    }
  };
  try { window.chrome = Object.assign(window.chrome || {}, chromeStub); }
  catch (e) { Object.assign(window.chrome, chromeStub); }
})();
`;
fs.writeFileSync(path.join(tmp, 'stub.js'), STUB, 'utf8');
let page = fs.readFileSync(path.join(tmp, 'newtab.html'), 'utf8');
page = page.replace(/<script([^>]*)><\/script>/, '<script src="stub.js"></script>\n  <script$1></script>');
fs.writeFileSync(path.join(tmp, 'harness.html'), page, 'utf8');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png'
};
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (urlPath.startsWith('/_favicon/')) { res.writeHead(404); res.end('no favicon'); return; }
  const file = path.join(tmp, urlPath === '/' ? 'harness.html' : urlPath);
  if (!file.startsWith(tmp) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const candidates = [
  process.env.BROWSER_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/microsoft-edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
];
const browserPath = candidates.find(p => p && fs.existsSync(p));
if (!browserPath) { console.error('找不到 Edge/Chrome，可设置 BROWSER_PATH'); process.exit(2); }
const port = await new Promise((resolve, reject) => {
  const s = net.createServer(); s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const proc = spawn(browserPath, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
  `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(tmp, 'profile')}`, '--window-size=1440,900', 'about:blank'
], { stdio: 'ignore' });

let ws, seq = 0; const pending = new Map();
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq; pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});
const ev = async expression => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500));
  return r.result.value;
};
async function shot(name, width, height) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(DOCS, name), Buffer.from(r.data, 'base64'));
  console.log('已生成 docs/' + name, `${width}x${height}`);
}
async function clickRow(title, modifiers) {
  const pos = JSON.parse(await ev(`(() => { const r = [...document.querySelectorAll('#bookmarkList .bm-row')].find(x => x.querySelector('.bm-title').textContent === ${JSON.stringify(title)}).getBoundingClientRect(); return JSON.stringify({ x: r.left + 60, y: r.top + r.height / 2 }); })()`));
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: pos.x, y: pos.y, button: 'left', clickCount: 1, modifiers });
  }
  await sleep(250);
}

try {
  let target = null;
  for (let i = 0; i < 80 && !target; i++) {
    try { const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); target = list.find(t => t.type === 'page'); } catch (e) {}
    if (!target) await sleep(250);
  }
  if (!target) throw new Error('无法连接浏览器 CDP');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = evt => {
    const m = JSON.parse(evt.data);
    if (m.id && pending.has(m.id)) { const { resolve, reject } = pending.get(m.id); pending.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); }
  };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${base}/harness.html` });
  await sleep(1500);
  for (let i = 0; i < 40; i++) { if (await ev(`!!document.querySelector('#bookmarkList .bm-row')`)) break; await sleep(150); }
  await sleep(3500);   // 等待真实 favicon 从 CDN 加载/降级完成
  // 第一页：首页承载时钟 / 搜索栏 / 工作工具，打开即在第一页
  await shot('01-home.png', 1440, 900);

  // 第二页：工作页便签洞洞板（演示便签预置在 localStorage）
  await ev(`document.querySelector('#pageNav button[data-target="pageWork"]').click()`);
  await sleep(1400);
  await shot('06-work-board.png', 1440, 900);

  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  // 第三页：收藏页（收藏夹管理栏）
  await ev(`document.querySelector('#pageNav button[data-target="pageFavs"]').click()`);
  await sleep(1400);
  await shot('02-favs.png', 1440, 1000);

// 第四页：私人页（表 / 里模式，默认停在表模式=工具B）
  await ev(`document.querySelector('#pageNav button[data-target="pagePrivate"]').click()`);
  await sleep(1400);
  await shot('03-private.png', 1440, 1000);

  // 回到收藏页，多选：Ctrl+点击「知乎」进入多选，再 Ctrl+点击「微博」选中两项
  await ev(`document.querySelector('#pageNav button[data-target="pageFavs"]').click()`);
  await sleep(1400);
  await clickRow('知乎', 2);
  await clickRow('微博', 2);
  await shot('04-multi-select.png', 1440, 1000);

  // 退出多选，打开新建文件夹弹窗
  await ev(`document.getElementById('multiExit').click()`);
  await sleep(300);
  await ev(`document.getElementById('btnNew').click()`);
  await sleep(500);
  await shot('05-new-folder.png', 1440, 1000);
} catch (e) {
  console.error('截图失败：' + (e && e.stack || e));
  process.exitCode = 1;
} finally {
  try { ws && ws.close(); } catch (e) {}
  try { server.close(); } catch (e) {}
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    else proc.kill('SIGKILL');
  } catch (e) {}
  await sleep(400);
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); } catch (e) {}
}
