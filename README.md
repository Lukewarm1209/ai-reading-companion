# AI Reading Companion (`ai-reading-companion`)

一个零依赖、本地运行的 **AI 阅读伴侣、分类书架管理、伴读朗读与实时问答精讲工作台**。支持导入任意多语种外刊、书籍、论文与长文 PDF（如 *The Economist*、*The Atlantic*、*New Yorker*、技术与学术文章等）或直接粘贴正文进行多栏版面还原、双语分句解析与互动精读。

---

## 核心功能

1. **独立整页分类书架与全文检索**
   - 顶部一键切换 **「已解析文章书架」** 与 **「精读伴读台」**。
   - 按栏目自动分组展示，支持左侧栏目筛选、**期刊来源筛选**、**学习状态筛选**（未精读 / 已精读 / 含问答笔记）、**篇幅与页码排序**、**按栏目分组 / 卡片平铺** 切换。
   - 实时搜寻支持跨 **标题、副标题、中文导读、英文原句、中文译文、核心词汇与主题标签** 检索，并支持随时手动修改文章分类与自定义标签。
2. **双解析引擎（Antigravity Ultra / Gemini API Key）**
   - **Antigravity 本地引擎（推荐，免 API Key）**：通过本地官方 `ConversationService` 直接调用你的 Antigravity 套餐额度，内置 **Gemini Helium (`Low` / `Medium` / `High` / `XHigh`)**、**Gemini Hydrogen**、**Gemini Neon**、**Gemini Carbon** 与 `Flash` / `Pro` 自动档位选择。
   - **Gemini API Key 直连模式**：保留自备密钥直连选项，支持 `/api/gemini-proxy` 同源转发与动态模型自动发现（兼容 `gemini-2.5-*`、`gemini-4-*`、`gemini-3.8-flash-lite-tts` / `gemini-3.8-flash-tts`）。
3. **PDF 多栏智能解析与目录扫描**
   - 支持直接读取本地 `pdfs/` 目录下的 PDF 或拖拽上传任意 PDF；自带缩略图选页与目录扫描（Scan TOC）。
   - 自动还原双栏/三栏阅读顺序、剔除广告与页眉页脚，逐句保留英文原文并生成中文导读、逐句译文及高频表达与语法亮点卡片。
4. **无限免 Key 自然英音 + Gemini 原生 TTS 伴读**
   - 默认启用 **免 Key 无限英音**（在 Microsoft Edge / Chrome 中优先选用英式神经语音 `en-GB`），无需消耗 API 额度即可流畅连读、变速（`0.8x–1.3x`）与单句循环跟读（Shadowing）。
   - 如启用 Gemini 原生 TTS，支持 **整段合并合成**（节省约 80% 额度）、本地硬盘 `.wav` 永久缓存及 `429` 冷却自动回退免 Key 语音。
5. **点句、划词与语音打断外教提问**
   - 点击任意句子即可锚定上下文；一键触发 **「语法主干与从句拆解」**、**「句意与背景深读」**、**「地道词汇与仿写」**（输出文字卡片，不打断静读，需听讲解可手动点击 `🔊 语音讲给我听`）。
   - 划选任意单词或短语弹出快捷浮窗；支持按下按钮或 **`Alt + V`** 暂停原文并录制麦克风语音提问，答疑后点击 **「继续读原文」** 无缝续播。
6. **生词本与笔记导出**
   - 所有文章、学习进度、问答记录、音频缓存与生词本均持久化在本地 `data/`，支持一键导出 **Anki 闪卡 (`.tsv`)** 与 **Markdown 笔记 (`.md`)**。

---

## 快速启动

> 无需安装 Python 或 Node.js，基于 Windows 原生 PowerShell `.NET HttpListener` 开箱即用。

1. 克隆仓库后，双击运行 **`start.bat`**，或在 PowerShell 执行：
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\server.ps1 -Port 8765 -OpenBrowser
   ```
2. 在系统 **Microsoft Edge / Chrome** 打开 `http://localhost:8765/`（推荐 Edge 以获得最佳英式自然语音与麦克风支持）。
3. *(可选)* 将你合法获取的 PDF 刊物/书籍/论文放入仓库根目录的 `pdfs/` 文件夹中，在页面点击 **「＋ 导入 PDF 刊物」** 即可一键加载解析。
4. *(可选)* 如果希望使用 **Antigravity 引擎**（免 API Key），请在 Antigravity 环境内启动 `server.ps1` 以自动继承会话连接凭证；否则在右上角 **「引擎设置」** 切换为 **Google Gemini API Key** 模式填入密钥即可。

---

## 项目结构

```text
ai-reading-companion/
├── server.ps1              # 本地零依赖 HTTP 服务、PDF 渲染、Antigravity/Gemini 代理与持久化 API
├── start.bat               # Windows 一键启动脚本
├── public/
│   ├── index.html          # 独立书架管理页 + 双栏精读伴读工作台
│   ├── styles.css          # 纸质亮色 / 护眼暗色主题与响应式布局
│   ├── app.js              # 书架分类检索、播放队列、划词浮窗与语音打断控制
│   ├── gemini.js           # Antigravity / Gemini API 双引擎封装与 TTS 缓存
│   ├── pdf-helper.js       # 本地 PDF 缩略图预览与分页切片辅助
│   ├── audio-recorder.js   # 麦克风录音与 16kHz 单声道 WAV 编码
│   ├── sample-article.js   # 内置示范文章（零版权风险）
│   └── vendor/             # 离线版 pdf-lib 与 PDF.js
├── pdfs/                   # [已忽略] 本地存放源 PDF 文件
└── data/                   # [已忽略] 本地已解析文章 JSON、WAV 缓存与生词本
```

---

## 隐私与版权说明

- 本仓库**不包含**任何受版权保护的第三方期刊 PDF、解析正文、音频缓存或个人 API Key。
- `.gitignore` 已默认排除 `pdfs/` 与 `data/` 目录；请仅使用你通过官方订阅、图书馆或合法授权渠道获取的文档。
- 如使用 Gemini API Key，密钥仅保存在你当前浏览器的 `localStorage` 中，不会提交至仓库或上传给第三方。

---

## 常用 Git 管理命令

```powershell
git status                  # 查看当前改动状态
git add -A                  # 暂存源码改动（pdfs/ 与 data/ 会自动被忽略）
git commit -m "chore: ..."  # 提交本地版本
git push                    # 推送到 GitHub
git pull                    # 拉取远程更新
```
