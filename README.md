# OMOnewtab

[![AI Generated](https://img.shields.io/badge/AI-Generated-185fa5)](https://github.com/OMOrider/OMOnewtab)
[![Built With DeepSeek](https://img.shields.io/badge/Built%20With-DeepSeek-4d6bfe)](https://deepseek.com)
[![Built With Kimi](https://img.shields.io/badge/Built%20With-Kimi-2d7df6)](https://kimi.moonshot.cn)

**一个四页新标签页插件：首页（时钟、搜索栏与工作工具）→ 工作页（占位，元素待规划）→ 收藏页（专门管理浏览器原生收藏夹）→ 私人页（工具B / 工具C）。**

收藏数据就是浏览器的书签，随浏览器账号自动同步；不需要注册、不需要服务器。

## 界面

<table>
  <tr>
    <td width="50%"><img src="docs/01-home.png" alt="首页：时钟、搜索框与工作工具"></td>
    <td width="50%"><img src="docs/02-favs.png" alt="收藏页：专门管理收藏夹"></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/03-private.png" alt="私人页：左侧工具B、右侧工具C"></td>
    <td width="50%"><img src="docs/04-multi-select.png" alt="收藏页多选批量操作"></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/05-new-folder.png" alt="新建文件夹弹窗"></td>
    <td width="50%"></td>
  </tr>
</table>

> 截图用演示数据渲染，不含真实书签。

## 安装（Edge 102+）

1. 打开 `edge://extensions`，开启「开发人员模式」。
2. 点「加载解压的扩展」，选择本项目目录（或解压后的发布包）。
3. 在扩展详情里打开「设为新标签页替代」。
4. 新建一个标签页即可使用。

换电脑：`git clone https://github.com/OMOrider/OMOnewtab.git` 或下载 ZIP 后重复以上步骤即可。打包与上架见 [docs/PUBLISHING.md](docs/PUBLISHING.md)。

## 功能

**首页**
- 大时钟（内置普惠体子集）与日期。
- 搜索栏启动自动聚焦：输入即出现本地书签/工具候选（多词匹配、命中高亮），`↑`/`↓` 选择、`Enter` 打开、`Esc` 关闭；支持 `g` / `bd` / `bing` / `ddg` 前缀临时切换引擎。
- 工作工具自动同步收藏夹里的工具文件夹（名字优先、位置兜底），找不到时回退内置工具列表；右上角齿轮按钮打开页内设置弹窗。

**工作页**
- 第二页，当前为占位页（元素待规划）；用底部圆点或滚轮/触控板上下翻到工作页。

**收藏页**
- 第三页，专门管理浏览器原生收藏夹：收藏夹管理栏（收藏夹标题 / 双视图 / 多选条 / 排序 / 新建文件夹 / 收藏列表）整体放在这一页，单栏居中。
- 收藏夹双视图（分组 / 平铺）与平铺排序；支持拖拽整理、新建文件夹、重命名、删除后页内 Toast「撤销」。
- 多选批量操作：右键「多选」或 Ctrl+点击进入，Shift 连选范围，统一移动或删除。
- 整张收藏列表只占一个 Tab 停靠点：`↑`/`↓` 移动、`←`/`→` 折叠展开、`F2` 重命名、`Delete` 删除、`Shift+F10` 打开菜单；折叠状态自动记忆。
- 弹窗/菜单具备焦点陷阱与语义标签，Esc 逐层关闭并归还焦点；跟随浏览器收藏夹变化实时刷新。

**私人页**
- 第四页，左侧「工具B」、右侧「工具C」两个独立滚动区块，各自同步对应收藏夹文件夹（收藏夹管理栏已移到收藏页）。

**细节**
- 所有链接在新标签页打开并带 `noopener`；支持系统「减少动态效果」。
- 四页上下翻页：首页 / 工作页 / 收藏页 / 私人页（底部圆点指示当前页）；窄屏（≤880px）改为长页面原生滚动；宽屏保留整页翻页与吸附。
- 右上角设置齿轮固定显示（不随页面滚走），四页都能随时打开页内设置弹窗。

## 选项

点**任意一页右上角的齿轮按钮**（全局固定显示），设置会以弹窗形式在页内打开：改完点「保存」立即生效并关闭弹窗（无需刷新、不跳页）；Esc、点遮罩或「取消」则不保存退出。也可以从 `edge://extensions` → OMOnewtab → 「扩展选项」打开独立选项页，保存后已打开的新标签页即时生效，点「退出」回到新标签页。

| 设置 | 说明 | 默认 |
|---|---|---|
| 默认搜索引擎 | 必应 / Google / 百度 / DuckDuckGo | 必应 |
| 在线图标补全 | 关闭：只用本地图标缓存，取不到显示首字母；开启：向 `cravatar.cn` / `icon.horse` 发送书签域名换取图标 | 关 |
| 工具文件夹 | 从书签文件夹下拉选择（显示完整路径；当前值不在书签里时保留原值），对应首页工具区和私人页左右两栏工具区 | 工具A / 工具B / 工具C |
| 来源策略 | 名字优先+位置兜底 / 只按名字 / 只按位置 | 名字优先+位置兜底 |

> 「位置」只看**书签栏**里第 1/2/3 个含书签的文件夹。内置回退工具列表在 `src/config.js` 的 `WORK_TOOLS`。

## 隐私

书签只在本地读写，不上传服务器。默认不向任何第三方发请求；只有主动开启「在线图标补全」才会把书签域名发给上述 CDN。详见 [PRIVACY.md](PRIVACY.md)。

## 文档

- [开发、测试与文件结构](docs/DEVELOPMENT.md)
- [版本记录](docs/CHANGELOG.md)
- [打包与上架](docs/PUBLISHING.md)

## 许可证

[MIT](LICENSE) © 2026 简宁 (OMOrider)

> AI 开发声明：项目完全由 AI 协作开发（WorkBuddy + DeepSeek + Kimi），人类仅提出需求与反馈；代码未经逐行人工审查，以实际使用体验为准。
