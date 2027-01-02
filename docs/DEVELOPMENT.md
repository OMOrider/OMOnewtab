# 开发与维护

面向开发与排障的说明：文件结构、自测方法、修改后生效方式、多机使用与常见问题。安装和功能见根 [README](../README.md)。

## 文件结构

```
OMOnewtab/
├── manifest.json       # 插件配置（权限声明、新标签页覆盖、选项页入口）
├── newtab.html         # 页面骨架（四页：首页/工作页/收藏页/私人页 + 模态框 + 右键菜单 + 搜索面板）
├── newtab.js           # 页面入口：状态、渲染与交互（ES Module）
├── src/                # 拆分的配置与纯逻辑模块（ES Modules）
│   ├── config.js       # 工具 / 必应搜索地址 / CDN / 常量
│   ├── settings.js     # 默认值、清洗、chrome.storage.sync 读取
│   ├── utils.js        # el / esc / hostname / colorFor / normalizeUrl
│   ├── toast.js        # 页内 Toast 与撤销
│   ├── search-core.js  # 搜索解析、多词评分、排序、命中高亮
│   ├── favicon.js      # favicon 降级链路（本地 → 可选 CDN → 首字母）
│   ├── bookmark-utils.js # 书签树工具（计数记忆化、快照/恢复、查找）
│   ├── roving.js       # 列表 roving tabindex 键盘导航
│   ├── work-board-model.js # 工作页便签纯数据模型（清洗、坐标换算、配额）
│   ├── work-board.js   # 工作页便签洞洞板（chrome.storage.local、拖动、缩放、编辑、连线/图钉、撤销；导出/导入已移除）
│   ├── work-sync-core.js # 便签同步纯合并逻辑：只同步内容（正文/颜色/时间戳/增删/连线，按 id+updatedAt、基线删除）；parse/serializeSyncBoard 读写 work-board-content 文件；composeLocalBoard 把内容套回本机布局（新便签自动找空位）
│   ├── work-file-sync.js # 本地同步文件夹（File System Access API + IndexedDB 句柄、内容合并与写回、轮询读取、权限与状态）
│   └── globals.d.ts    # 页面级类型声明
├── style.css           # 全部样式
├── options.html        # 选项页（设置界面）
├── options.js          # 选项页逻辑（读写 chrome.storage.sync）
├── options.css         # 选项页样式
├── fonts/              # 更纱黑体 Sarasa UI SC 子集（400/600，固定 UI 文案用；含 OFL LICENSE）
├── icons/              # 插件图标（16/48/128）
├── docs/               # 界面截图与文档
│   ├── DEVELOPMENT.md  # 本文件：开发、测试、文件结构与排障
│   ├── CHANGELOG.md    # 版本记录
│   ├── PUBLISHING.md   # 打包与上架说明（含商店文案、权限说明）
│   └── store/          # 商店素材：logo 300、促销图块 440×280 / 1400×560、截图 1280×800
├── tools/
│   ├── build.ps1       # 打包：出 zip（含 src/ 与选项页；不含 node_modules / docs / tools）
│   ├── smoke.mjs       # 冒烟测试：假 DOM 在 Node 里加载真实页面模块（零依赖）
│   ├── e2e.mjs         # 真实浏览器端到端测试：本机 Edge/Chrome headless + CDP（零依赖）
│   ├── screenshots.mjs # 用演示数据重新生成 README 截图
│   ├── make_store_assets.py  # 生成商店 logo 与促销图块
│   └── gen_icons.py    # 重新生成插件图标（一般用不到）
├── package.json        # 开发脚本与 devDependencies（扩展运行时仍零依赖）
├── package-lock.json
├── tsconfig.json       # JSDoc 类型检查（allowJs + checkJs + noEmit）
├── PRIVACY.md          # 隐私说明（商店审核需要）
├── .gitattributes      # 换行约定：文本统一 LF
└── LICENSE             # MIT
```

## 自测（可选）

三层检查，建议改完代码后按顺序跑（或一条命令 `npm run verify`）：

1. **冒烟测试（零依赖，Node 18+ 即可）**

   ```bash
   node tools/smoke.mjs
   ```

   用假 DOM / 假 `chrome.bookmarks` 在 Node 里动态 import 真实页面模块（入口 + `src/*.js`），检查收藏树过滤、favicon 降级链路、启动时只发一次 `getTree`、键盘操作、多选、拖拽校验、时钟节流，以及工作页便签模型（清洗、坐标换算、配额、未来版本只读）与本地存储隔离等。全部通过时打印「全部通过」并返回 0，否则列出失败项并返回 1。

2. **类型检查（仅开发需要）**

   ```bash
   npm install
   npm run typecheck
   ```

   用 TypeScript 对 JS 做 `checkJs` 检查（JSDoc 注解 + `@types/chrome`），不生成产物。运行时仍然零依赖，`node_modules/` 不入库也不进扩展 zip。

3. **真实浏览器端到端测试（零依赖，需要本机 Edge 或 Chrome）**

   ```bash
   node tools/e2e.mjs
   ```

   无头启动本机 Edge/Chrome，经 CDP 在本地 HTTP 服务上加载真实扩展页面（注入书签 / 存储 / runtime 桩），覆盖 roving 键盘导航、搜索面板与 `noopener`、弹窗/菜单无障碍与焦点陷阱、多选、保存去重、favicon 隐私（默认零 CDN 请求）、`scroll-snap` 开关、选项页校验/保存/恢复默认等 37 项断言。找不到浏览器时可用环境变量 `BROWSER_PATH` 指定可执行文件。

重新生成 README 界面截图：`node tools/screenshots.mjs`（用演示数据，不含真实书签）。

## 修改代码后如何生效

- **只改了代码**（JS/CSS/HTML）：新开一个标签页（或 Ctrl+R 刷新）即可
- **改了 manifest.json**（权限/配置变更）：必须到 `edge://extensions` 点扩展卡片上的「重新加载」（需先打开开发人员模式），再新开标签页

## 多台电脑使用

- **代码**：每台电脑 `git clone` 一份，改完 commit / push，其他机器 `git pull`
- **不要**再用网盘或 Syncthing 双向同步本目录：`.git` 被同步会导致仓库损坏，并留下 `*.sync-conflict-*` 副本（`.gitignore` 已忽略这类文件，但治标不治本）
- **收藏夹数据**：由 Edge 账号自动同步，无需任何配置
- **插件加载**：每台电脑分别加载一次，目录路径可以不同（扩展里存的是"加载时的路径"）

## 常见问题

- **图标不显示 / 全是首字母**：默认只查浏览器本地 favicon 缓存，取不到即显示彩色首字母占位（不联网）。若想补全更多图标，可在选项页开启「在线图标补全」，开启后会依次尝试「浏览器本地缓存 → cravatar.cn → icon.horse → 首字母占位」（仅发送书签域名）；纯离线或站点没有图标时仍会落到首字母占位
- **改了收藏夹页面没反应**：正常会自动刷新；若没反应，到 `edge://extensions` 点扩展卡片的「重新加载」，再新开标签页
- **新标签页还是原来那个**：检查是否装了别的新标签页扩展；覆盖类扩展互斥，最后开启「设为新标签页替代」的那个生效
- **右下角的 `BUILD` 标记是什么**：确认浏览器当前跑的是哪一版代码，改完代码新开标签页时对照用
