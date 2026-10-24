# 打包与发布

**当前方案：自签名 `.crx`。** 打好包放进仓库的 `release/` 目录，换电脑或发给朋友时直接下载装。商店上架作为备选保留在文末（需要注册 Partner Center，暂时不走）。

## 三种方式对比

| 方式 | 适合谁 | 优点 | 限制 |
|---|---|---|---|
| 加载解压目录 | 自己调试 / 自用 | 改完刷新标签页就生效，无需打包 | 每台机器要手动加载，且开发人员模式得一直开着 |
| 自签名 `.crx`（**当前用这个**） | 自己另一台电脑、发给朋友 | 拖进扩展页即可安装，带版本号可覆盖升级 | 双击安装已被浏览器禁用；需在扩展页拖入 |
| Edge 加载项商店 | 给不特定的人用 | 可被搜索安装、自动更新、用户无需开开发人员模式 | 要注册 Partner Center、过审核；扩展 ID 由商店分配 |

## 本地打包

```powershell
pwsh -File tools\build.ps1              # 版本号自动读 manifest.json
pwsh -File tools\build.ps1 -Version 1.0.2
```

产物：

| 文件 | 用途 |
|---|---|
| `dist/OMOnewtab-<版本>.crx` | 自签名安装包（dist/ 已被 git 忽略） |
| `release/OMOnewtab-<版本>.crx` | 同上，但**入库**，方便直接在 GitHub 上点下载 |
| `dist/OMOnewtab-<版本>.zip` | 商店上传备用 / 发给别人加载解压 |
| `dist/OMOnewtab.pem` | 签名私钥，**必须保管**，决定扩展 ID |

要点：

- zip 根目录直接就是 `manifest.json`，只含运行时文件（`manifest.json`、`newtab.html`、`newtab.js`、`style.css`、`icons/`、`fonts/`），README、docs、tools 不进包
- 当前自签名私钥对应的扩展 ID：`ancbfphojofebmeeaddpcmfocicoelgp`
- **同一个 `.pem` + 更高的 `version`** 重新打包才会被浏览器当成"升级"；换了 pem 就是另一个扩展，会并排装出第二个
- 私钥一旦泄露，别人可以给你的 ID 签一个更新包；不要提交明文到仓库（`*.pem` 已在 `.gitignore` 中）

## 私钥 `.pem` 的备份与迁移

**为什么必须备份**：`.pem` 决定扩展 ID（当前 `ancbfphojofebmeeaddpcmfocicoelgp`）。它在 `.gitignore` 里，只存在于本机 `dist/` 一个地方——机器退役、重装系统、`dist/` 被清空，就等于再也发不出"升级包"（换新 pem 打包会变成另一个扩展，几台电脑上并排出现两个）。

**三个副本，至少做到前两条**：

1. 密码管理器附件（Bitwarden / 1Password / KeePassXC）
2. 加密后提交进仓库（推荐，见下）
3. 离线介质（U 盘）——不要放明文到同步盘或公开网盘

**加密入库（已采用）**：仓库里的 `keys/OMOnewtab.pem.enc` 就是加密副本，算法 AES-256-CBC + PBKDF2（60 万次迭代，随机盐），口令只存在密码管理器里。

愿意自己再生成一份的话（换口令同理）：

```powershell
cd D:\OMOnewtab
$openssl = "$env:ProgramFiles\Git\usr\bin\openssl.exe"
& $openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -in dist/OMOnewtab.pem -out keys/OMOnewtab.pem.enc
git add keys/OMOnewtab.pem.enc; git commit -m "重加密签名私钥"; git push
```

- 口令存进密码管理器，**不要**写进仓库、Issue 或任何聊天记录
- `keys/*.enc` 入库，`*.pem` 仍被忽略 → 明文私钥永远不进 git；即使仓库以后转公开，泄露的只是密文
- 忘了口令等于没备份，建议把口令和备份放在两处不同的地方
- 不想用 openssl 的话，GPG 对称加密（`gpg -c --cipher-algo AES256`）同样可以，解密时换成 `gpg -d` 即可

**新电脑恢复**：

```powershell
git clone git@github.com:OMOrider/OMOnewtab.git
cd OMOnewtab
New-Item -ItemType Directory dist -Force | Out-Null
$openssl = "$env:ProgramFiles\Git\usr\bin\openssl.exe"
& $openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in keys/OMOnewtab.pem.enc -out dist/OMOnewtab.pem
# 提示口令时输入；校验 Get-FileHash dist/OMOnewtab.pem 应为 1C9940D3…
pwsh -File tools\build.ps1    # 产出同 ID 的 crx
```

详见 [`keys/README.md`](../keys/README.md)。

**退役这台电脑前**：

- [ ] pem 已备份，并且**实际验证过**能解密 / 能打开
- [ ] GitHub 仓库 Settings → Deploy keys 删掉这台机器的 key（本机 `~/.ssh/id_ed25519` 没有口令，文件被拿走就能推这个仓库）
- [ ] 删掉 `dist/`（里面是明文私钥和安装包）
- [ ] 清空 Windows 凭据管理器里与 GitHub 相关的条目（如有）

## 安装 crx 的现实情况

- **双击 `.crx` 不会安装**：从 Chrome 75 / 对应版本的 Edge 起，浏览器直接拒绝本地 crx 安装
- 可行做法一：打开 `edge://extensions` → 开开发人员模式 → 把 crx 拖进页面
- 可行做法二：企业策略 `ExtensionSettings` / `ExtensionInstallForcelist` 指向 crx（内网/域环境）
- 结论：**只给自己用时，解压目录比 crx 更省事**，crx 的价值主要在内部分发

## 怎么把 crx 装到另一台电脑

1. 在这台电脑上 `pwsh -File tools\build.ps1`，把生成的 `release/OMOnewtab-<版本>.crx` 提交并 push
2. 在另一台电脑打开仓库的 `release/` 目录 → 点文件 → 右上角 **Download raw file** 存到本地（仓库是私有的，需先在浏览器登录 GitHub；或直接 `git clone` 后从 `release/` 取文件）
3. Edge 地址栏进 `edge://extensions` → 打开「开发人员模式」
4. 把下载的 `.crx` **拖进这个页面** → 弹窗点「添加扩展」
5. 进扩展「详细信息」→ 打开「设为新标签页替代」

注意：

- **双击 `.crx` 不会安装**（Chrome 75 / 对应 Edge 起拒绝本地 crx 双击安装），必须拖进扩展页
- 同一个 `.pem` 打的包 ID 相同，装新版会**覆盖升级**，不会并排出现两个
- 企业/域环境可以用策略 `ExtensionSettings` / `ExtensionInstallForcelist` 指向 crx 强制安装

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
| 扩展包 | zip，manifest 在根目录 | ✅ `dist/OMOnewtab-1.0.1.zip` |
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
双页新标签页：大时钟与搜索直达，第二页直接管理浏览器原生收藏夹，支持拖放整理与多选批量操作。
```

**详细描述**：

```
OMOnewtab 把新标签页分成两页，用滚轮整页切换。

【工作页】
· 大时钟与日期
· 搜索栏：输入网址回车直达，输入关键词自动搜索，结果在新标签页打开
· 工作工具：读取收藏夹里名为「工具A」的文件夹，图标一览

【私人页】
· 左侧双工具栏：「工具B」「工具C」分别读取同名收藏夹，各自独立滚动
· 中间收藏夹管理：分组/平铺双视图、按名称或时间排序、拖放整理、右键菜单（打开/编辑/删除/新建文件夹）、多选批量移动与删除
· 右侧「最近添加」：近两周新增的书签按时间倒序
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
| `favicon` | 在书签列表里显示站点图标。优先用浏览器内置缓存，缓存未命中时向 cravatar.cn 请求图标，仅发送域名。 |

### 5. 审核可能关注的点

- `bookmarks` 属敏感权限：用途说明要具体到"能新建/移动/删除"，不要只写"用于展示书签"
- 第三方图标 CDN：必须在隐私政策里披露（`PRIVACY.md` 已写明），否则可能被认定为"未披露的数据传输"
- 截图里不能出现真实个人信息：当前两张截图用虚构数据渲染，可安全使用
- 描述中不要暗示微软官方出品，写"适用于 Microsoft Edge"而不是"Edge 官方插件"
- 无远程代码、无内联脚本（MV3 要求），本项目符合

### 6. 版本更新流程

1. 改代码
2. 改 `manifest.json` 里的 `version`（如 `1.0.2`）
3. `pwsh -File tools\build.ps1`
4. Partner Center 里对该扩展「更新软件包」→ 上传新 zip → 填更新说明 → 提交

### 7. 商店版与自签版的关系

- 商店版扩展 ID 由微软分配，与本地 `.pem` 无关，两者不能互相覆盖升级
- 从自签切换到商店版：先删旧的再装商店版；书签数据在浏览器里，不受影响，只有"分组/平铺、排序"这类 `localStorage` 偏好会重置
- 商店版建议保留 `.pem` 与 `dist/` 目录，方便随时回退到自签版测试
