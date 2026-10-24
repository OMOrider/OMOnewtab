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

> 截图为本地真实收藏夹的渲染效果，仅作界面示例。

## 功能

**双页布局（纯翻页模式）**
- 滚轮在页边界处**整页翻转**（永不停留在两页之间），底部居中两个小圆点指示当前页
- 翻页顺序：工作页 ⇄ 私人页（相邻页间上下翻动）
- 侧边栏、收藏列表内部可独立滚动，不会误触翻页

**工作页（第一页）**
- **大时钟**（内嵌普惠体，随插件自带）+ 日期
- **搜索栏**：放大镜图标（聚焦变蓝）+ 悬停/聚焦反馈、回车直达网址或搜索（**新标签页打开**）、✕ 一键清空、翻页时**飞行动画**跟随到当前页
- **工作工具**：自动同步收藏夹里名为「工具A」的文件夹（favicon 列表），找不到时回退内置工具

**私人页（第二页）**
- **左侧工具栏**：上下两个独立区块——「工具B」「工具C」各自同步同名收藏夹文件夹，独立滚动 + 固定标题 + 边缘渐隐
- **中间收藏夹管理**：
  - **双视图**：「平铺/分组」一键切换——分组视图按文件夹结构展示；平铺视图把全部书签扁平列出，方便快速浏览
  - **平铺排序**：默认（树顺序）/ 名称 / 时间（最新在前），选择自动记忆
  - **拖放整理**：拖动书签/文件夹——拖到行边缘插入排序，拖到文件夹中间移入（自动防呆：不能拖到自身/自己的子孙）
  - **多选批量操作**：右键「多选」→ 勾选多个条目（也可点「全选」，或点分组头把这一组整组选中）→ 标题栏**移动 / 删除 / 退出**（批量移动可选择目标文件夹，防呆：不能移入选中的文件夹内部）
  - **纯键盘操作**：Tab 进入列表后 ↑/↓ 在行间移动、←/→ 收起或展开文件夹、Home/End 跳首尾；回车打开（多选模式下是勾选）、Delete 删除、F2 重命名、Shift+F10 或菜单键弹右键菜单
  - 悬停出现编辑/删除按钮；右键菜单（打开/编辑/删除/新建文件夹）；新建仅支持文件夹，书签通过浏览器收藏夹或编辑已有收藏维护
  - 实时刷新（浏览器里改收藏，页面自动更新）
- **右侧信息栏**：最近添加（近两周内收藏的书签，按时间倒序，点击打开）
- 顶部同款搜索栏

**其他**
- 所有链接点击均在新标签页打开（收藏、工具、搜索）
- 正文优先使用 Maple Mono NF CN 等宽字体，未安装的电脑自动回退系统字体
- 隐藏页面滚动条，界面干净

## 配置（打开 `newtab.js` 顶部修改）

| 常量 | 作用 | 默认值 |
|---|---|---|
| `WORK_FOLDER` | 工作页工具文件夹名 | 工具A |
| `PRIVATE_FOLDER` | 私人页左侧工具B 文件夹名 | 工具B |
| `TOOLC_FOLDER` | 私人页左侧工具C 文件夹名 | 工具C |
| `RECENT_DAYS` | 右侧「最近添加」的时间窗口（天） | 14 |
| `WORK_TOOLS` | 回退内置工具列表（找不到「工具A」时用） | 邮箱/日历/会议… |

## 文件结构

```
OMOnewtab/
├── manifest.json       # 插件配置（权限声明、新标签页覆盖）
├── newtab.html         # 页面骨架（双页 + 模态框 + 右键菜单）
├── newtab.js           # 全部逻辑（时钟/搜索/收藏/工具A·B·C同步…）
├── style.css           # 全部样式
├── fonts/clock.woff2   # 时钟字体（普惠体子集，随插件自带）
├── icons/              # 插件图标（16/48/128）
├── docs/               # 界面截图（README 用）
│   ├── PUBLISHING.md   # 打包与上架说明（含商店文案、权限说明）
│   └── store/          # 商店素材：logo 300、促销图块 440×280 / 1400×560、截图 1280×800
├── tools/
│   ├── build.ps1       # 打包：出 zip（商店上传 / 分发用）
│   ├── smoke.mjs       # 冒烟测试：node tools/smoke.mjs（假 DOM 跑真实 newtab.js）
│   ├── make_store_assets.py  # 生成商店 logo 与促销图块
│   └── gen_icons.py    # 重新生成插件图标（一般用不到）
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

改完代码想先确认没写崩，跑一遍冒烟测试（需要 Node 18+，不用装任何依赖）：

```bash
node tools/smoke.mjs
```

它用假 DOM 和假 `chrome.bookmarks` 在 Node 里加载真实的 `newtab.js`，检查收藏树过滤、favicon 降级链路、启动时只发一次 `getTree`、键盘操作、多选、拖拽校验、时钟节流等。全部通过时打印「全部通过」并返回 0，否则列出失败项并返回 1。

## 隐私

书签只在本地读写，不上传任何服务器；唯一的外发请求是获取站点图标（仅发送域名）。详见 [PRIVACY.md](PRIVACY.md)。

## 修改代码后如何生效
- **只改了代码**（JS/CSS/HTML）：新开一个标签页（或 Ctrl+R 刷新）即可
- **改了 manifest.json**（权限/配置变更）：必须到 `edge://extensions` 点扩展卡片上的「重新加载」（需先打开开发人员模式），再新开标签页

## 多台电脑使用
- **代码**：每台电脑 `git clone` 一份，改完 commit / push，其他机器 `git pull`
- **不要**再用网盘或 Syncthing 双向同步本目录：`.git` 被同步会导致仓库损坏，并留下 `*.sync-conflict-*` 副本（`.gitignore` 已忽略这类文件，但治标不治本）
- **收藏夹数据**：由 Edge 账号自动同步，无需任何配置
- **插件加载**：每台电脑分别加载一次，目录路径可以不同（扩展里存的是"加载时的路径"）

## 常见问题
- **图标不显示 / 全是首字母**：favicon 依次尝试「浏览器 favicon 缓存 → 国内 CDN（cravatar.cn）→ 海外 CDN（icon.horse）→ 首字母占位」。纯离线、两个 CDN 都不可达或站点没有图标时会直接落到彩色首字母占位，属正常降级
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
- **1.0.5**（2026-10-24）：启动时收藏树只请求一次（原来 4 个面板加列表各发一次、共 6 次），收藏变化后各面板基于同一份新数据重绘，不再出现面板显示旧内容；时钟只在跨天时重绘日期、标签页在后台不空转、切回前台立刻对齐；时间排序缺少 `dateAdded` 时按 id 兜底；去掉翻页动画里无效的 `scroll-snap` 设置和 `style.css` 中未使用的 `.wrap`；新增 `tools/smoke.mjs` 冒烟测试
- **1.0.4**（2026-10-24）：键盘可用性——收藏行/文件夹/分组头可 Tab 聚焦，↑↓ 在行间移动、←→ 收起展开、Home/End 跳首尾，回车打开、Delete 删除、F2 重命名、Shift+F10 或菜单键弹右键菜单，并补上焦点轮廓与 aria 标签；多选新增「全选」和「点分组头整组选中」，多选计数实时朗读；弹窗内任意输入框回车即保存；拖拽根分组不再触发浏览器报错
- **1.0.3**（2026-10-24）：修 7 处问题——「最近添加」空态文案与 14 天窗口对齐；favicon 三级降级改为真正生效的 cravatar.cn → icon.horse → 首字母（原 icon.horse 分支不可达）；统一 favicon 域名口径（代码与文档都是 cravatar.cn）；收藏列表重建后保留滚动位置；保存/移动/改名改为 await 并在失败时提示，不再静默失败；私人页输入框右键恢复系统菜单；平铺视图也隐藏「移动设备书签」，与分组视图数量一致
- **1.0.2**（2026-10-24）：移除 crx 打包与仓库内安装包（Chromium 137 起禁止安装非商店来源的本地 crx）；`tools/build.ps1` 只产出 zip；安装方式统一为「加载解压的扩展」；`BUILD` 标记更新
- **1.0.1**（2026-10-24）：补 `LICENSE`（MIT）与 `.gitattributes`；README 修正（目录名、多机同步方案、favicon 降级说明、补界面截图）；`.gitignore` 忽略云盘冲突副本；`BUILD` 标记更新；新增打包脚本 `tools/build.ps1`、商店素材与 `docs/PUBLISHING.md`、`PRIVACY.md`；`manifest` 补 `minimum_chrome_version: 102`
- **1.0.0**（2026-08）：首个可用版本——双页布局、收藏夹增删改/拖放/多选、工具 A/B/C 同步、最近添加

## 许可证
[MIT](LICENSE) © 2026 简宁 (OMOrider)
