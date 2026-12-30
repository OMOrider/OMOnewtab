# 打包与发布

**当前方案：加载解压的扩展。** 自用、换电脑都用「加载解压的扩展」安装，仓库里不再保留安装包，也不存在需要固定的扩展 ID。商店上架作为备选保留在文末（需要注册 Partner Center，暂时不走）。

## 两种方式对比

| 方式 | 适合谁 | 优点 | 限制 |
|---|---|---|---|
| 加载解压目录（**当前用这个**） | 自己调试 / 自用 / 自己另一台电脑 | 改完刷新标签页就生效，无需打包、无需签名 | 每台机器要手动加载一次，且开发人员模式得一直开着 |
| Edge 加载项商店 | 给不特定的人用 | 可被搜索安装、自动更新、用户无需开开发人员模式 | 要注册 Partner Center、过审核；扩展 ID 由商店分配 |

> **为什么不用 `.crx`**：Chromium 137 起（对应 Edge 137+）禁止安装非商店来源的本地 crx，拖进扩展页只会得到「此扩展不是来自任何已知来源，可能是在你不知情的情况下添加的」，并且开关是灰的、无法启用。个人自用没有绕过的必要，所以本项目已移除全部 crx 相关流程。

## 本地打包（可选）

只有要上架商店或发给别人时才需要打包：

```powershell
powershell -ExecutionPolicy Bypass -File tools\build.ps1              # 版本号自动读 manifest.json
powershell -ExecutionPolicy Bypass -File tools\build.ps1 -Version 1.0.2
```

> 带 `-ExecutionPolicy Bypass` 是因为 Windows 默认执行策略为 `Restricted`；有 PowerShell 7 时把 `powershell` 换成 `pwsh`。脚本用 .NET 的 `ZipFile` 打包，不依赖 `Compress-Archive`。

产物（`dist/` 已被 git 忽略，不入库）：

| 文件 | 用途 |
|---|---|
| `dist/OMOnewtab-<版本>/` | 仅含运行时文件的暂存目录，可直接「加载解压的扩展」 |
| `dist/OMOnewtab-<版本>.zip` | 商店上传 / 发给别人解压后加载 |

要点：

- zip 根目录直接就是 `manifest.json`，只含运行时文件（`manifest.json`、`newtab.html`、`newtab.js`、`style.css`、`options.html`、`options.js`、`options.css`、`src/`、`icons/`、`fonts/`），README、docs、tools、node_modules 不进包

## 改完代码怎么生效

- 只改了 JS/CSS/HTML：新开一个标签页（或 Ctrl+R）即可，解压扩展的页面文件是直接从磁盘读的
- 改了 `manifest.json`（权限 / 配置）：到 `edge://extensions` 点扩展卡片上的「重新加载」，再新开标签页
- 右下角的 `BUILD` 标记用来确认当前浏览器跑的是哪一版代码

## 怎么装到另一台电脑

1. 在新电脑上 `git clone https://github.com/OMOrider/OMOnewtab.git`（或把 `dist/OMOnewtab-<版本>.zip` 拷过去解压）
2. 打开 `edge://extensions` → 左上角打开「开发人员模式」
3. 点「加载解压的扩展」→ 选仓库目录（含 `manifest.json` 的那一层）
4. 在扩展卡片点「详细信息」→ 打开「设为新标签页替代」

注意：

- 卸载 / 重装只重置「分组 / 平铺」「排序」两项偏好（`localStorage`），**书签是浏览器数据，不受影响**
- 多台电脑的加载路径可以不同，互不影响
- 不要在联网盘 / NAS 上双向同步仓库目录：`.git` 被同步会损坏仓库（之前的 `*.sync-conflict-*` 文件就是这么来的）

**退役一台电脑前**：

- [ ] 清掉该机上的 GitHub 凭据（Windows 凭据管理器 / `git credential-manager`）
- [ ] 删掉 `dist/`（打包产物，可随时重新生成）

## 可选：上架 Edge 加载项商店（当前不走）

> 想给不特定的人用时再看这一节。

### 1. 注册与提交

1. 打开 <https://partner.microsoft.com/dashboard/microsoftedge/>，用 Microsoft 账号注册（个人开发者免费，需邮箱验证，可能要 1 天左右）
2. 「新建扩展」→ 上传 `dist/OMOnewtab-<版本>.zip`
3. 填写商店信息（下面的文案可直接用）
4. 提交审核：一般 1–3 个工作日，首次或涉及敏感权限时可能更久
5. 通过后拿到商店页面链接，可替换 README 顶部的状态徽章

### 2. 需要准备的材料

| 材料 | 规格 | 本项目状态 |
|---|---|---|
| 扩展包 | zip，manifest 在根目录 | ✅ 本地执行 `build.ps1` 生成 |
| 商店 logo | 300×300 PNG | ✅ `docs/store/logo-300.png` |
| 小促销图块 | 440×280 PNG | ✅ `docs/store/tile-440x280.png` |
| 大促销图块 | 1400×560 PNG（可选） | ✅ `docs/store/tile-1400x560.png` |
| 截图 | 1280×800（或 640×480），最多 10 张 | ✅ `docs/store/screenshot-1-private.png`、`screenshot-2-work.png` |
| 隐私说明 | 可公开访问的网址 | `PRIVACY.md` 本体已就绪；**仓库改为私有后，仓库链接审核方打不开**，上架前需把内容贴到公开位置（Gist / GitHub Pages / 个人站点） |
| 支持链接 | 任意可访问页面 | ✅ 仓库 Issues 地址 |
| Partner Center 账号 | Microsoft 账号 | ⬜ 需要你本人注册 |

素材可用脚本重新生成：`python tools/make_store_assets.py`（logo 与促销图块）；截图需要在 1280×800 的浏览器窗口里重新截。

### 3. 商店文案（可直接复制）

**名称**：`OMOnewtab`

**短描述（≤132 字符）**：

```
三页新标签页：首页大时钟与搜索直达，私人页直接管理浏览器原生收藏夹，支持拖放整理与多选批量操作。
```

**详细描述**：

```
OMOnewtab 把新标签页分成首页、工作页、私人页三页，用滚轮整页切换。

【首页】
· 大时钟与日期
· 搜索栏：输入网址回车直达，输入关键词自动搜索，结果在新标签页打开
· 工作工具：读取收藏夹里名为「工具A」的文件夹，图标一览

【工作页】
· 内容规划中

【私人页】
· 左侧「工具B」、右侧「工具C」：分别读取同名收藏夹，各自独立滚动
· 中间收藏夹管理：分组/平铺双视图、按名称或时间排序、拖放整理、右键菜单（打开/编辑/删除/新建文件夹）、多选批量移动与删除
· 在浏览器里增删改书签，页面自动同步

【隐私】
· 书签数据只在本地读取与修改，不上传任何服务器
· 不注入内容脚本，不读取网页内容与浏览历史
· 唯一的外发请求是获取站点图标（仅发送域名）

需要 Microsoft Edge 102 或更高版本。
```

**分类**：`Productivity`（生产力）

### 4. 权限用途说明（审核表单里要填）

| 权限 | 用途说明 |
|---|---|
| `bookmarks` | 读取并整理用户的书签：展示文件夹结构、新建文件夹、重命名、移动、删除。数据仅在本机处理，不上传。 |
| `favicon` | 在书签列表里显示站点图标。默认只用浏览器内置缓存，缓存未命中时显示首字母占位，不发起任何第三方请求；仅当用户在选项页主动开启「在线图标补全」后，才会依次向 cravatar.cn、icon.horse 请求图标（仅发送域名）。 |

### 5. 审核可能关注的点

- `bookmarks` 属敏感权限：用途说明要具体到"能新建/移动/删除"，不要只写"用于展示书签"
- 第三方图标 CDN：必须在隐私政策里披露（`PRIVACY.md` 已写明），否则可能被认定为"未披露的数据传输"
- 截图里不能出现真实个人信息：README 里的截图用演示数据渲染，可安全使用
- 描述中不要暗示微软官方出品，写"适用于 Microsoft Edge"而不是"Edge 官方插件"
- 无远程代码、无内联脚本（MV3 要求），本项目符合

### 6. 版本更新流程

1. 改代码
2. 改 `manifest.json` 里的 `version`（如 `1.0.2`）
3. `pwsh -File tools\build.ps1`
4. Partner Center 里对该扩展「更新软件包」→ 上传新 zip → 填更新说明 → 提交

### 7. 商店版与本地加载版的关系

- 商店版扩展 ID 由微软分配，与本地加载的版本 ID 不同，两者不能互相覆盖升级，会并排装出两个
- 从本地加载版切到商店版：先在 `edge://extensions` 移除本地那份，再装商店版；书签数据在浏览器里，不受影响，只有"分组/平铺、排序"这类 `localStorage` 偏好会重置
- 本地加载版建议保留仓库目录，方便随时对照测试
