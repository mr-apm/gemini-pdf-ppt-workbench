# Gemini PDF / PPT 视觉批注工作台 (`gemini-pdf-ppt-workbench`)

一套面向 **Gemini 网页端** 的 **Chrome MV3 扩展 + 跨平台本地伴生桥（`:28797`）**，把 PDF、PPTX、DOCX 与 Gemini Canvas / 分享页 HTML 变成可视化框选改稿工作台，并附带轻量悬浮球、紧凑输入框、本地 Chat Vault 记忆库与 `@@` 跨对话引用。

---

## 一、让 AI Agent 一键自动安装（推荐）

如果你正在使用 **Claude Code / Gemini CLI / Cursor / Codex / Antigravity / Windsurf** 等本地 AI Agent，只需复制下面这句话发给它即可自动完成克隆、依赖安装、本地伴生桥启动与健康检查：

```text
请帮我克隆并安装 https://github.com/mr-apm/gemini-pdf-ppt-workbench，严格按照仓库里的 AGENT_INSTALL.md 自动完成环境检测、安装脚本执行与健康检查，最后把 extension/ 的绝对路径和 Chrome 加载步骤告诉我。
```

> 给 Agent 的机器可读安装规范见 [`AGENT_INSTALL.md`](./AGENT_INSTALL.md) 与 [`llms.txt`](./llms.txt)。

---

## 二、核心功能一览

1. **Mode 1 · Gemini 网页端 Canvas / 内联预览框选批注（`Alt+A` / `Alt+S`）**
   - 自动识别右侧 Canvas 分栏或居中内联预览 `iframe`，支持画编号红框、写评论、贴入参考图（`Ctrl+V` / 拖拽 / 本地上传），一键烧录红框截图并回填结构化坐标 Markdown 到 Gemini 输入框。
   - `Alt+S` 静默截取当前预览画面推入跨页批注工作台。
2. **Mode 2 · 跨页 PDF / PPT / 分享页 HTML 批注工作台**
   - 支持离线 `pdf.js` 渲染本地 `.pdf`、多张幻灯片图片，或一键 **“接入 Gemini 当前页”** 自动翻页抓取分享页 / 沉浸式预览中的多页 HTML 幻灯片（无翻页器时自动滚动分段）。
   - 红框支持 **8 向手柄实时缩放、框内拖拽移动与重画选区**；评论卡片支持参考图附件、按 Gemini 单轮 10 附件上限自动拆批回填，或导出离线 `annotations.zip`（含烧录大图与语义命名参考图）。
3. **Live Watch 实时热重载 + PPT 几何体检 + 幽灵对比（`:28797` 伴生桥）**
   - 绑定本地 `.pptx` / `.docx` / `.pdf` 后，文件每次保存自动增量渲染变更页（SHA-256 Diff）并通过 SSE 热替换当前画布，保留未提交红框。
   - 内置 `python-pptx` 几何版式体检（检测文本溢出、元素重叠与越界）与 **35% 透明度虚线幽灵对比框**（支持 `✓ 已改好` / `↻ 仍需微调`）。
4. **工作台可调宽右侧栏 & 本地 PPT 排版样本库 (`layouts/`)**
   - 右侧栏左缘 `280~760px` 自由拖拽调宽，在「批注区」与「排版样本」间切换；放入自己的 `.png`/`.jpg` 排版参考图至 `layouts/` 目录即可自动生成缩略图、0–5 星排序、单击 Lightbox 预览、双击直接插入当前批注卡片。
5. **Gemini 网页交互增强 + Chat Vault 本地记忆库（`Alt+B` & `@@`）**
   - 44px 可拖拽径向弧形悬浮球 + 512K 上下文占用灯 + 紧凑输入框高度与附件条等比缩放（兼容 Voyager 扩展）。
   - `Alt+B` 右侧推挤式侧边栏提供本地 Chat Vault 对话增量归档、全文检索、Handoff 简报与 30 天回收站；输入框键入 `@@` 支持按体积三档智能引用历史对话。

---

## 三、手动快速安装

### 前置条件
- **Node.js >= 18**（运行本地伴生桥，零 npm 第三方依赖）
- **Python >= 3.9**（可选，仅 Live Watch 渲染 PPT/PDF、几何体检与排版库缩略图需要）
- **Microsoft Office / WPS（Windows）或 LibreOffice（macOS / Linux）**（仅 Live Watch 转换 `.pptx`/`.docx` 时需要；纯 `.pdf` 无需 Office）

### Windows (PowerShell)
```powershell
git clone https://github.com/mr-apm/gemini-pdf-ppt-workbench.git
cd gemini-pdf-ppt-workbench
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

### macOS / Linux
```bash
git clone https://github.com/mr-apm/gemini-pdf-ppt-workbench.git
cd gemini-pdf-ppt-workbench
bash ./scripts/install.sh
```

### 加载 Chrome 扩展
1. 打开 Chrome 地址栏输入 `chrome://extensions/`，开启右上角 **开发者模式**。
2. 点击 **加载已解压的扩展程序**，选择本仓库下的 `extension/` 目录。
3. 打开 [https://gemini.google.com/](https://gemini.google.com/) 并按 **F5** 刷新即可使用。

> 如只需纯浏览器端 PDF/图片/HTML 框选批注与 ZIP 导出，可跳过安装脚本，直接加载 `extension/` 目录即可零依赖运行。

---

## 四、常用命令与环境变量

| 操作 | Windows (PowerShell) | macOS / Linux |
| :--- | :--- | :--- |
| 启动伴生桥 | `.\scripts\start-bridge.ps1` | `bash ./scripts/start-bridge.sh start` |
| 停止伴生桥 | `.\scripts\stop-bridge.ps1` | `bash ./scripts/start-bridge.sh stop` |
| 健康检查 | `Invoke-RestMethod http://127.0.0.1:28797/health` | `curl http://127.0.0.1:28797/health` |

支持通过环境变量自定义目录（均可选）：
- `GEMINI_COMPANION_PORT`：伴生桥监听端口（默认 `28797`）
- `GEMINI_WORKBENCH_DATA_DIR`：本地缓存与 Chat Vault 存储目录（默认 `./data`）
- `GEMINI_LAYOUT_LIB_DIR`：本地 PPT 排版样本库目录（默认 `./layouts`）
- `GEMINI_PYTHON_EXE`：自定义 Python 解释器路径（默认优先使用 `./.venv`）

---

## 五、安全与隐私设计

- **100% 本地环回**：伴生桥仅绑定 `127.0.0.1:28797`，强制校验 `Host` 与随机生成的 `X-Companion-Token`（保存在本地 `data/hub-data/companion-token.txt`，不上传云端、不进入 Git）。
- **零页面直连**：Chrome 扩展内容脚本不直连本地端口，统一经 MV3 Service Worker 代理通信。
- **内置脱敏**：写入本地 Vault 与日志前自动对常见 API Key / Token / 私钥执行 Secret Redaction。

---

## License

[MIT](./LICENSE)
