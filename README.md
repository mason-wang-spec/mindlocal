# MindLocal · AI 思维导图

> **这是什么**：一个根据设计稿《MindLocal 思维导图 v2》完整实现的**思维导图 Web 应用**。
> 纯前端、零依赖、无构建步骤；AI 全部走云端 MiniMax-M3，浏览器不加载任何本地模型。
> 文档存在浏览器 localStorage，可导入导出 `.mind` 文件。
> 由 Claude Code 从设计稿一比一实现。

![status](https://img.shields.io/badge/status-可用-16806B) ![deps](https://img.shields.io/badge/依赖-0-1C1B18) ![ai](https://img.shields.io/badge/AI-MiniMax--M3-16806B) ![asr](https://img.shields.io/badge/ASR-浏览器内置-3D4FB8)

## ⚠️ 现状说明（请先读）

**真实可用的部分**（不是演示，是真功能）：

- ✅ 思维导图编辑器：节点增删改、双击编辑、折叠/展开、分支配色、连线样式、平移缩放、缩略图导航
- ✅ **拖拽整理层级**：拖到节点中部 = 挂成其子节点；拖到节点上/下边缘 = 在兄弟间插到前/后；拖到空白 = 升为顶层分支。拖拽中有幽灵节点、绿色插入线、落点高亮和文字提示；禁止拖进自己的子树，拖回原位不产生多余历史
- ✅ **AI 全部走云端 MiniMax-M3**：一句话生成、inline 续写、总结、找缺失分支、生成结论、重构重排、自由对话、演示讲稿
- ✅ **实时听记**：浏览器内置语音识别转写 → MiniMax-M3 边听边抽要点 → 自动挂到对应分支（写入前判重）
- ✅ **新建**：文件库「新建空白」、模板页任一模板、`Ctrl+N`（加 `Shift` 走一句话生成）、`Ctrl+K` 指令面板；工具栏 `+` 未选中节点时挂到中心主题
- ✅ 大纲模式（与画布双向同步）、演示模式（按分支自动分页）
- ✅ 多文档文件库：文件夹分组、全文搜索、`.mind` 文件导入/导出
- ✅ 五套模板、便签（可拖动/编辑）、评论线程（可回复/解决）
- ✅ 版本历史：每次结构变更自动快照（保留 20 步），可一键恢复
- ✅ 数据持久化：localStorage 自动保存，刷新/重开不丢

**仍然是演示的部分**：

- ⚠️ MCP 连接页、协作者头像（Ada/林工）、「读取 Linear/Notion」来源标记：纯展示，无真实连接
- ⚠️ 云同步开关：仅本地状态标记，不会真的上传

**没有本地模型、没有降级引擎**：AI 连不上就明确报错（badge 显示「AI 未连接」、设置页写明原因），
不会拿本地规则冒充模型结果。编辑、拖拽、保存、导入导出这些不依赖 AI 的功能断网照常可用。

## 运行

```bash
npm start          # 即 node serve.js，打开 http://localhost:5173
```

前端零依赖、无构建；`serve.js` 只做两件事：发静态文件、把 `/api/ai/chat` 转发给 MiniMax。
直接双击 `index.html`（file://）也能编辑导图，但调不到后端，AI 与语音识别都不可用。

### 配置 AI

在项目根目录建 `.env.local`（已在 `.gitignore` 里，不会入库）：

```bash
MINIMAX_API_KEY=你的密钥
# 可选：
# MINIMAX_HOST=api.minimaxi.com   # 国内站，默认；海外站为 api.minimax.io
# MINIMAX_MODEL=MiniMax-M3
```

密钥只停留在服务端进程内，浏览器通过 `/api/ai/chat` 调用，前端代码和 localStorage 里都不会出现密钥。
启动日志会打印当前接的是哪个模型；设置页「AI 服务」可随时「重新检测」。

### 部署到网上

只有两样东西要部署：**静态文件**（`index.html` / `css` / `js`）和**一个代理端点**。

- 静态部分：直接丢 Vercel / Netlify / Cloudflare Pages / 任意静态托管
- 代理部分：把 `serve.js` 里 `handleChat` 那段搬进一个 serverless function
  （Cloudflare Workers / Vercel Function），路径挂到 `/api/ai/chat`，
  再提供 `/api/ai/status` 返回 `{ok:true, enabled:true, provider:'MiniMax', model:'MiniMax-M3'}`
- 密钥放平台的环境变量，**绝不要写进前端**
- 语音识别需要 **https**（浏览器要求安全上下文）

想让本机 `serve.js` 对外提供服务：`HOST=0.0.0.0 npm start`（默认只监听 127.0.0.1）。

### 关于语音识别

MiniMax 开放平台**没有 ASR 接口**（`/v1/audio/transcriptions` 等路径均 404，文件上传也不接受
asr 类 purpose；这不是权限问题——同一把 key 调 TTS 能正常返回音频）。所以实时听记用浏览器内置的
`SpeechRecognition`：Chrome / Edge / Safari 自带，本身就是厂商的云服务，零安装、零额外密钥、
不往前端塞任何模型。

代价是要联网、要 https（或 localhost）、且各浏览器识别质量不一。
如果想换成某家专业 ASR（阿里云 / 腾讯 / 讯飞 / OpenAI），在后端加一个
`/api/asr/transcribe` 端点、前端改用 `MediaRecorder` 分段上传即可，其余链路不用动。

## 功能一览

| 视图 | 功能 |
|---|---|
| **画布** | 节点增删改、拖拽换父/兄弟重排/升为顶层、折叠/展开、分支配色、连线样式（手绘/直线/折线）、平移缩放、缩略图导航、便签、评论标记与线程、悬浮工具条 |
| **大纲** | 与画布双向同步；Enter 新条目、Tab/Shift+Tab 调整层级、Ctrl+Enter 让 AI 补下一层 |
| **演示** | 按分支自动分页，←/→ 翻页，Esc 退出，AI 生成讲稿 |
| **文件库** | 多文档管理、文件夹分组、本地全文搜索、导入/导出 `.mind`、缩略图 |
| **模板** | 需求梳理 / 会议记录 / 课堂笔记 / 头脑风暴 / 用户旅程 / 空白画布 |
| **MCP 连接** | 服务器开关（演示）、调用记录、权限原则 |
| **存储与同步** | 云同步开关、AI 服务状态与检测、版本历史管理、全量备份导出 |

### AI 三个入口（全部走云端 MiniMax-M3）

- **A · 节点旁 inline 续写**：选中节点 → `Tab` 或点「AI 续写」→ 再 `Tab` 全部接受 / 单击接受一条 / `Esc` 忽略
- **B · 右侧 Copilot**：总结这张图、找出缺失分支、生成会议结论、重构分支、自由输入，结果可「应用到画布」
- **C · `Ctrl+K` 指令面板**：AI 操作、视图/文档跳转、节点搜索

## 快捷键

| 键 | 作用 |
|---|---|
| `Ctrl+N` / `Ctrl+Shift+N` | 新建空白导图 / 一句话生成 |
| 拖动节点 | 中部落点=挂成子节点，上/下边缘=兄弟间插入，空白处=升为顶层分支 |
| `Tab` | AI 续写建议 / 接受建议（根节点上为添加子节点） |
| `Enter` / `Insert` | 添加同级 / 子节点 |
| `Delete` | 删除节点 |
| `F2` 或双击 | 编辑节点 |
| `N` / `C` | 新建便签 / 给选中节点添加评论 |
| `Ctrl+K` | 指令面板 |
| `Ctrl+0` | 复位缩放 |
| `Ctrl+S` / `Ctrl+E` | 保存 / 导出 `.mind` |
| 滚轮 / 拖动空白处 | 缩放 / 平移画布 |

## 目录结构

```
index.html        应用外壳（所有视图）
css/app.css       设计令牌与全部样式
js/data.js        文档模型、localStorage 持久化、模板
js/layout.js      思维导图树布局与连线路径
js/ai.js          AI 引擎：全部异步调用 MiniMax-M3，无本地兜底
js/canvas.js      画布编辑器（渲染、拖拽换层级、便签、缩略图）
js/panels.js      侧栏、Copilot/评论/便签面板、实时听记（浏览器识别 → M3）
js/views.js       大纲、演示、文件库、模板、MCP、设置
js/main.js        应用状态、视图切换、指令面板、一句话生成、快捷键、AI 状态标识
serve.js          零依赖静态服务器 + MiniMax 代理（全部逻辑约 160 行）
.env.local        密钥（gitignore，不入库）
```

### 后端接口

| 接口 | 作用 |
|---|---|
| `GET /api/ai/status` | 探测后端接了哪个模型、密钥是否配好 |
| `POST /api/ai/chat` | 转发到 MiniMax `chatcompletion_v2`，支持 JSON 模式与关思考链加速 |
