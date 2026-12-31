# fonts/

本目录只保留界面固定文案所需的内置字体子集，避免扩展体积过大。

| 文件 | 用途 | 字重 |
|---|---|---|
| `sarasa-ui-sc-400.woff2` | 固定 UI 文案 / 大时钟 / 日期（常规、中等） | 400–500 |
| `sarasa-ui-sc-600.woff2` | 固定 UI 文案 / 大时钟（半粗） | 600 |

- 来源：[Sarasa Gothic / 更纱黑体](https://github.com/be5invis/Sarasa-Gothic) **v1.0.44**，`SarasaUiSC-TTF-Unhinted` 中的 Regular 与 SemiBold，使用 HarfBuzz（`subset-font`）按界面固定文案字符集子集化并转为 WOFF2。
- 未包含书签、工具名、网址等读取数据可能出现的任意字符；这些数据固定使用系统字体（`--font-system`）。
- 许可：**SIL Open Font License 1.1**，版权与许可全文见 [LICENSE-SarasaGothic.txt](LICENSE-SarasaGothic.txt)；与项目整体 MIT 许可相互独立。
- 重新生成子集时，请从界面固定文案（`newtab.html`、`options.html`、`newtab.js`、`options.js`、`src/` 内字符串）收集字符，并确保包含基本 ASCII 与常用标点。
