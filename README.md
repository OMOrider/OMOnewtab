# OMOnewtab（Edge 插件）

[![AI Generated](https://img.shields.io/badge/AI-Generated-185fa5)](https://github.com/OMOrider/OMOnewtab)
[![Built With DeepSeek](https://img.shields.io/badge/Built%20With-DeepSeek-4d6bfe)](https://deepseek.com)
[![Built With Kimi](https://img.shields.io/badge/Built%20With-Kimi-2d7df6)](https://kimi.moonshot.cn)

> **🤖 AI 开发声明**：本项目**完全由 AI 开发**。
> 全部代码、样式、图标与文档均由 AI 助手协作生成（WorkBuddy + DeepSeek + Kimi）；人类仅提出需求与体验反馈，**未手写任何一行代码**。
> 代码未经人工逐行审查，以实际使用体验为准——如发现任何问题，欢迎提 Issue。

一个**双页新标签页**插件：第一页「工作页」集中工作相关功能（大时钟/搜索/工作工具），第二页「私人页」管理浏览器**原生收藏夹**（含「工具B」「工具C」双工具侧边栏）。收藏数据存在浏览器里，随你的微软账号自动同步到所有电脑。

## 界面

<table>
  <tr>
    <td width="50%"><img src="docs/01-work.png" alt="工作页"></td>
    <td width="50%"><img src="docs/02-private.png" alt="私人页"></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/03-multi-select.png" alt="多选批量操作"></td>
    <td width="50%"><img src="docs/04-new-folder.png" alt="新建文件夹"></td>
  </tr>
</table>

> 截图用演示数据渲染（不含真实书签，右下角带当前 `BUILD` 标记），可用 `node tools/screenshots.mjs` 重新生成。

## 功能

**双页布局（纯翻页模式）**
- 滚轮在页边界处**整页翻转**（永不停留在两页之间），底部居中两个小圆点指示当前页
- 翻页顺序：工作页 ⇄ 私人页（相邻页间上下翻动）
- 侧边栏、收藏列表内部可独立滚动，不会误触翻页

**工作页（第一页）**
- **大时钟**（内嵌普惠体，随插件自带）+ 日期
- **搜索栏（命令面板）**：启动时自动聚焦；输入时实时列出本地书签与工具 A/B/C 的匹配结果（多词 AND、命中高亮，最多 8 条），`↑`/`↓` 选择、`Enter` 打开、`Esc` 关闭；回车直达网址或搜索（**新标签页打开**，带 `noopener`）、✕ 一键清空（只出现在工作页）；底部固定「用 xx 搜索」行，支持 `g` / `bd` / `bing` / `ddg` 前缀临时切换引擎
- **工作工具**：自动同步收藏夹里的工具文件夹（favicon 列表）——默认先找名为「工具A」的文件夹，找不到就取**书签栏里第 1 个有书签的文件夹**；全都没有时回退内置工具

**私人页（第二页）**
- **左侧工具栏**：上下两个独立区块，分别同步第 2、第 3 个工具文件夹（同样名字优先、位置兜底），独立滚动 + 固定标题
- **中间收藏夹管理**：
  - **双视图**：「平铺/分组」一键切换——分组视图按文件夹结构展示；平铺视图把全部书签扁平列出，方便快速浏览
  - **平铺排序**：默认（树顺序）/ 名称 / 时间（最新在前），选择自动记忆
  - **拖放整理**：拖动书签/文件夹——拖到行边缘插入排序，拖到文件夹中间移入（自动防呆：不能拖到自身/自己的子孙）
  - **多选批量操作**：右键「多选」或 Ctrl+点击进入、Shift+点击按范围连选；勾选多个条目（也可点「全选」，或点分组头把这一组整组选中）→ 标题栏**全选 / 移动 / 删除 / 退出**（批量移动防呆：不能移入选中的文件夹内部）；多选模式下普通点击只勾选不打开，`Esc` 退出
  - **纯键盘操作**：整张收藏列表只占一个 Tab 停靠点（行内编辑/删除按钮只有当前行可 Tab 到），`↑`/`↓` 在行间移动、`←`/`→` 收起或展开文件夹、`Home`/`End` 跳首尾；回车打开（多选模式下是勾选）、`Delete` 删除、`F2` 重命名、`Shift+F10` 或菜单键弹右键菜单；折叠/展开状态自动记忆
  - 悬停出现编辑/删除按钮；自定义右键菜单（键盘可操作：`↑`/`↓`/`Home`/`End` 移动、`Enter` 执行、`Esc` 关闭并归还焦点）；新建仅支持文件夹，书签通过浏览器收藏夹或编辑已有收藏维护
  - 删除后页内 Toast 提示并支持「撤销」按原位置恢复
  - 实时刷新（浏览器里改收藏，页面自动更新）
- **右侧信息栏**：最近添加（近两周内收藏的书签，按时间倒序，点击打开）
- 三栏（工具B / 收藏夹 / 最近添加）首行上缘对齐

**其他**
- 所有链接点击均在新标签页打开（收藏、工具、搜索），并带 `noopener`
- 正文使用系统 UI 字体（Segoe UI / 微软雅黑 / PingFang SC 回退），时钟使用内嵌普惠体子集
- 弹窗/菜单具备 `dialog` / `menu` 语义、焦点陷阱与关闭后焦点归还；操作反馈用页内 Toast，不再用浏览器原生 `alert` / `confirm`
- 支持系统「减少动态效果」（`prefers-reduced-motion`）：翻页与过渡动画降到最短
- 窄屏（≤880px）改为长页面原生滚动；宽屏保留整页翻页并用 CSS `scroll-snap` 做原生滚动兜底
- 隐藏页面滚动条，界面干净

## 配置（扩展选项页）

在 `edge://extensions` 找到 OMOnewtab → 「详细信息」→「扩展选项」，或在扩展图标右键菜单里选「选项」，打开设置页修改。设置保存在 `chrome.storage.sync`，已打开的新标签页会即时应用。

| 设置项 | 作用 | 默认值 |
|---|---|---|
| `searchEngine` | 默认搜索引擎：`bing` / `google` / `baidu` / `duckduckgo`（搜索框前缀仍可临时切换） | bing |
| `recentDays` | 右侧「最近添加」的时间窗口（天，1–365） | 14 |
| `faviconCdn` | 在线图标补全：本地缓存取不到图标时，是否允许把书签域名发给 `cravatar.cn` / `icon.horse` 换取图标 | false（关闭） |
| `workFolder` | 工作页工具文件夹名（优先匹配） | 工具A |
| `privateFolder` | 私人页左侧第一块文件夹名（优先匹配） | 工具B |
| `toolcFolder` | 私人页左侧第二块文件夹名（优先匹配） | 工具C |
| `toolSource` | 工具文件夹来源：`auto` 名字优先+位置兜底 / `name` 只按名字 / `position` 只按位置 | auto |

> 「位置」只看**书签栏**（不是「其他书签」）的直接子文件夹，按它们在浏览器里的显示顺序，并跳过没有书签的空文件夹。所以只要书签栏前三个有内容的文件夹不变，改不改名字都能对上；想固定按名字对应，就把「来源策略」改成「只按名字」。
>
> 搜索框前缀：`g` Google、`bd` 百度、`bing` 必应、`ddg` DuckDuckGo。`WORK_TOOLS` 仍是工作页找不到工具文件夹时的内置回退列表，改它需要编辑 `src/config.js`。

## 文件结构

```
OMOnewtab/
├── manifest.json       # 插件配置（权限声明、新标签页覆盖、选项页入口）
├── newtab.html         # 页面骨架（双页 + 模态框 + 右键菜单 + 搜索面板）
├── newtab.js           # 页面入口：状态、渲染与交互（ES Module）
├── src/                # 拆分的配置与纯逻辑模块（ES Modules）
│   ├── config.js       # 工具 / 搜索引擎 / 前缀 / CDN / 常量
│   ├── settings.js     # 默认值、清洗、chrome.storage.sync 读取
│   ├── utils.js        # el / esc / hostname / colorFor / normalizeUrl
│   ├── toast.js        # 页内 Toast 与撤销
│   ├── search-core.js  # 搜索解析、多词评分、排序、命中高亮
│   ├── favicon.js      # favicon 降级链路（本地 → 可选 CDN → 首字母）
│   ├── bookmark-utils.js # 书签树工具（计数记忆化、快照/恢复、查找）
│   ├── roving.js       # 列表 roving tabindex 键盘导航
│   └── globals.d.ts    # 页面级类型声明
├── style.css           # 全部样式
├── options.html        # 选项页（设置界面）
├── options.js          # 选项页逻辑（读写 chrome.storage.sync）
├── options.css         # 选项页样式
├── fonts/clock.woff2   # 时钟字体（普惠体子集，随插件自带）
├── icons/              # 插件图标（16/48/128）
├── docs/               # 界面截图（README 用，可用 tools/screenshots.mjs 重新生成）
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

## 在 Edge 中安装（每台电脑只需做一次）

> 需要 **Edge 102 或更高版本**（favicon 接口自 Chromium 102 起提供，更低版本图标会全部退化为首字母占位）。

1. 打开 Edge，地址栏输入 `edge://extensions` 回车
2. 打开左上角「**开发人员模式**」开关
3. 点「**加载解压的扩展**」，选择 `OMOnewtab` 文件夹
4. 在扩展卡片点「**详细信息**」，打开「**设为新标签页替代**」开关（若没有其他新标签页插件冲突，此开关可能不显示，直接生效）
5. 新建一个标签页即可看到效果

> 注意：如果装了其它新标签页插件，多个覆盖类扩展互斥，最后开启「设为新标签页替代」的那个生效。

## 打包（zip）

```powershell
powershell -ExecutionPolicy Bypass -File tools\build.ps1
```

> 带 `-ExecutionPolicy Bypass` 是因为 Windows 默认执行策略是 `Restricted`；装过 PowerShell 7 的话把 `powershell` 换成 `pwsh`。产物是 `dist/OMOnewtab-<版本>.zip`。

- `dist/OMOnewtab-<版本>.zip`：仅含运行时文件，`manifest.json` 在 zip 根目录，可直接上传商店，或解压后加载
- `dist/` 已被 `.gitignore` 忽略，不入库

> **不再提供 `.crx`**：Chromium 137 起（对应 Edge 137+）禁止安装非商店来源的本地 crx，拖进扩展页会提示「此扩展不是来自任何已知来源」并且无法启用。自用、换电脑、发给别人统一走「加载解压的扩展」。

**换电脑安装**：`git clone` 本仓库（或解压上面那个 zip）→ 打开 `edge://extensions` → 开「开发人员模式」→ 「加载解压的扩展」→ 选仓库目录 → 在扩展详情里打开「设为新标签页替代」。

以后想上架商店（可选）：素材与流程见 [docs/PUBLISHING.md](docs/PUBLISHING.md)。

## 自测（可选）

三层检查，建议改完代码后按顺序跑（或一条命令 `npm run verify`）：

1. **冒烟测试（零依赖，Node 18+ 即可）**

   ```bash
   node tools/smoke.mjs
   ```

   用假 DOM / 假 `chrome.bookmarks` 在 Node 里动态 import 真实页面模块（入口 + `src/*.js`），检查收藏树过滤、favicon 降级链路、启动时只发一次 `getTree`、键盘操作、多选、拖拽校验、时钟节流等。全部通过时打印「全部通过」并返回 0，否则列出失败项并返回 1。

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

## 隐私

书签只在本地读写，不上传任何服务器。图标默认只用浏览器本地缓存，取不到就显示首字母；只有你在选项页主动开启「在线图标补全」后，才会把书签域名发给 `cravatar.cn` / `icon.horse`。详见 [PRIVACY.md](PRIVACY.md)。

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

## 仓库地址

仓库地址：**https://github.com/OMOrider/OMOnewtab**（私有仓库，MIT 许可，仅供本人使用；clone / 下载需 GitHub 登录）

```bash
git clone https://github.com/OMOrider/OMOnewtab.git
```

不需要编译，clone 后直接按「在 Edge 中安装」加载该目录即可；也可以在仓库页面 `Code → Download ZIP`，解压后加载。

## 版本记录
- **未发布 · 2026-12-30（BUILD 20261230-15）**：交互与可用性——窄屏（≤880px）改为长页面原生滚动并保持整页翻页吸附；启动自动聚焦搜索框；搜索升级为命令面板（本地书签/工具候选、多词 AND、命中高亮、↑↓/Enter/Esc）；Esc 分层关闭菜单 → 弹窗 → 多选；删除/保存失败改用页内 Toast 并支持撤销；折叠/展开状态持久化；多选支持 Shift 连选、Ctrl 点击不误开、触屏常显操作按钮；支持 `prefers-reduced-motion`。无障碍——弹窗/菜单补 `dialog`/`menu` 语义、焦点陷阱与焦点归还、`aria-current`、24px 圆点热区、整张收藏列表 roving tabindex（唯一 Tab 停靠点）。隐私与性能——在线图标补全改为默认关闭的选项（关闭时不向任何 CDN 发请求，直接首字母占位）；`window.open` 统一加 `noopener`；`countBookmarks` 按节点记忆化；保存后忽略自身事件防抖、不再重复重绘；宽屏加 CSS `scroll-snap` 兜底。配置与视觉——新增选项页（搜索引擎/最近添加天数/文件夹名/来源策略/在线图标）；正文字体栈改为系统 UI 优先，调整标题/域名/字重与等宽数字层级。工程——`newtab.js` 拆出 8 个 ES Modules（`src/`），加 JSDoc + `tsc --checkJs` 类型检查、真实 Edge CDP e2e（37 项）与截图脚本；打包清单补上选项页与 `src/`；更新 README 截图。
- **1.0.10**（2026-10-26）：三个工具面板不再依赖固定名字——默认「名字优先、位置兜底」：先找「工具A/B/C」，找不到就取书签栏里第 1/2/3 个有书签的文件夹，标题跟着显示真实文件夹名；新增 `TOOL_SOURCE` 开关（`auto`/`name`/`position`）；空态提示区分「没找到文件夹」和「文件夹里没有书签」
- **1.0.9**（2026-10-24）：私人页去掉搜索栏（搜索框只留在工作页，不再在翻页时飞过去），收藏夹标题栏改成与左右侧栏同一套盒模型，工具B / 收藏夹 / 最近添加三栏首行上缘对齐
- **1.0.8**（2026-10-24）：修工作工具列表滚到底会连带翻页的问题——列表滚到末尾就停住，不再顺势把整页翻到私人页（切页用底部圆点，或在列表外的空白处滚动）
- **1.0.7**（2026-10-24）：工作页的工具列表可以滚动了——列高按视口算，工具多于可视高度时列表自己滚动（细滚动条，滚到头才翻页），小窗口里靠后的工具不会再点不到
- **1.0.6**（2026-10-24）：适配不同窗口尺寸——时钟、搜索框、工具列表随视口宽高缩放，1080p 开了缩放或把窗口拉矮时 6 个工具不再被截断；宽度不足时工作页收成单栏、私人页的「最近添加」移到列表下方、工具栏变成并排两块置顶；左侧工具B/工具C 改为按内容顺序排列（原来两栏均分高度，窗口越矮中间空隙越大）；去掉侧栏底部渐隐遮罩（不滚动时会把最后一行压淡）
- **1.0.5**（2026-10-24）：启动时收藏树只请求一次（原来 4 个面板加列表各发一次、共 6 次），收藏变化后各面板基于同一份新数据重绘，不再出现面板显示旧内容；时钟只在跨天时重绘日期、标签页在后台不空转、切回前台立刻对齐；时间排序缺少 `dateAdded` 时按 id 兜底；去掉翻页动画里无效的 `scroll-snap` 设置和 `style.css` 中未使用的 `.wrap`；新增 `tools/smoke.mjs` 冒烟测试
- **1.0.4**（2026-10-24）：键盘可用性——收藏行/文件夹/分组头可 Tab 聚焦，↑↓ 在行间移动、←→ 收起展开、Home/End 跳首尾，回车打开、Delete 删除、F2 重命名、Shift+F10 或菜单键弹右键菜单，并补上焦点轮廓与 aria 标签；多选新增「全选」和「点分组头整组选中」，多选计数实时朗读；弹窗内任意输入框回车即保存；拖拽根分组不再触发浏览器报错
- **1.0.3**（2026-10-24）：修 7 处问题——「最近添加」空态文案与 14 天窗口对齐；favicon 三级降级改为真正生效的 cravatar.cn → icon.horse → 首字母（原 icon.horse 分支不可达）；统一 favicon 域名口径（代码与文档都是 cravatar.cn）；收藏列表重建后保留滚动位置；保存/移动/改名改为 await 并在失败时提示，不再静默失败；私人页输入框右键恢复系统菜单；平铺视图也隐藏「移动设备书签」，与分组视图数量一致
- **1.0.2**（2026-10-24）：移除 crx 打包与仓库内安装包（Chromium 137 起禁止安装非商店来源的本地 crx）；`tools/build.ps1` 只产出 zip；安装方式统一为「加载解压的扩展」；`BUILD` 标记更新
- **1.0.1**（2026-10-24）：补 `LICENSE`（MIT）与 `.gitattributes`；README 修正（目录名、多机同步方案、favicon 降级说明、补界面截图）；`.gitignore` 忽略云盘冲突副本；`BUILD` 标记更新；新增打包脚本 `tools/build.ps1`、商店素材与 `docs/PUBLISHING.md`、`PRIVACY.md`；`manifest` 补 `minimum_chrome_version: 102`
- **1.0.0**（2026-08）：首个可用版本——双页布局、收藏夹增删改/拖放/多选、工具 A/B/C 同步、最近添加

## 许可证
[MIT](LICENSE) © 2026 简宁 (OMOrider)
