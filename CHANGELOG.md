# 更新日志

## [0.6.4] - 2026-12-02

- **DSH 左右分屏点击宿主侧边栏开关防白屏并直切枝镜全屏（REQ-057）**：
  - 修复在 DeepSeek Harness 左右分屏态点击分屏线左缘顶部的 `[ |□]`（DSH 右侧边栏开关）导致左侧缩窄区展开空侧边栏变纯白的体验问题：未展开态点击直接拦截防变白并立即将枝镜切换至全屏；若左侧已处于展开白屏态，点击「收起侧边栏」时先放行宿主收起空白侧栏恢复正常对话，再于下一帧无缝切至全屏（后续点「显示对话」回到分屏时左侧保持清爽正常对话）。
  - 严格限定仅在枝镜左右分屏态作用于右侧边栏开关，零误伤左上角历史会话栏、`(+)` 新建对话与 `...` 更多菜单，关闭枝镜或全屏态下 100% 保留 DSH 原生行为。

## [0.6.3] - 2026-12-02

- **微调 DSH 左右分屏嵌入态顶栏顶部呼吸间距（REQ-056）**：
  - 保持分屏右侧 `top: 0` 无缝贴顶与贯通分屏竖线不变，将 `harness-page` 非全屏态 `.bl-topbar` 由 `48px / padding-top: 0` 温和调整为 **`62px`（`padding-top: 14px; padding-bottom: 8px;`）**，同步对齐 `<= 980px` 与 `<= 720px` 窄屏断点，让顶栏按钮避开 macOS 窗口上沿与右上圆角、呈现更自然的顶部呼吸感；全屏态避让规则保持不变。

## [0.6.2] - 2026-12-02

- **消除 DeepSeek Harness 左右分屏顶部死白空带 + 收紧 DSH 嵌入态顶栏垂直占位（REQ-055）**：
  - **DSH 分屏贴顶贯穿（`packages/dsh-plugin`）**：`.bl-dsh-overlay[data-layout="split"]` 明确设 `top: 0`，使右侧枝镜工作台与分屏竖线从 `y = 0` 贯穿到底部，彻底消除顶部约 48px 死白空带（全屏非系统全屏态继续保留 `--dsh-frame-chrome-top` 避让 macOS 左上角红绿灯）；未手动拖拽的 `.bl-dsh-switch` 在分屏态自动停靠于左侧对话区顶部居中并优先在左侧避让 `dsh-synapse`，零侵入右侧枝镜顶栏，拖动分屏宽度时同帧跟随，切回全屏或关闭枝镜自动恢复居中。
  - **DSH 嵌入态顶栏与子栏紧凑对齐（`web/**`）**：`useHarnessPageBridge` 首帧绘制前同步读取同源父窗口 `data-layout`，彻底消除首帧高度跳动；左右分屏与默认 `harness-page` 态撤去旧全屏避让的 `56px` 顶距并将 `.bl-topbar` 收紧至 **`48px`** 单行高度（与左侧 DSH 标题栏精准齐平），仅在 `data-dsh-layout="fullscreen"` 保留克制顶距避让；同步微调 `harness-page` 下开发历程（`.bl-ch-header`）与执行轨迹（`.bl-tr-top`）顶部工具栏间距，释放超 `100px` 纵向内容视口。

## [0.6.1] - 2026-12-02

- **默认推荐独立 `DeepSeek（推荐）` 接口 + 「自定义 API（通用接入）」全协议引擎（REQ-054）**：
  - **独立 DeepSeek 默认服务商**：扩展 `AiProviderType` 新增 `deepseek` 与 `custom`（100% 兼容旧 `config.json`），全新默认推荐切至独立 **`DeepSeek（推荐）`**（`https://api.deepseek.com/v1`，默认多模态模型 `deepseek-flash` [DeepSeek-V4.1-Flash]，同步支持 `deepseek-v4-pro` 与 `DEEPSEEK_API_KEY` 环境变量；不再依赖已停服旧模型名）。
  - **统一 4 大线协议通用传输引擎**：重构 `server/ai/providers.ts` 并抽出 `server/ai/{apiConfig,llmProtocol}.ts`，一套简洁引擎统一支持 **`openai-chat`（`/chat/completions`）**、**`openai-responses`（`/responses`）**、**`anthropic`（`/messages`）**、**`gemini`（`:generateContent`）** 4 大线协议（流式 + 非流式）；支持 `auto` / `bearer` / `x-api-key` / `api-key`（Azure OpenAI）/ `x-goog-api-key` / `none`（Ollama / LM Studio / vLLM 本地免密）6 种鉴权方式与可选 `extraHeaders` 自定义请求头（防 CRLF/保留头注入、敏感头自动脱敏、跨服务商严格隔离防泄密、同源重定向守卫）；支持智能完整 URL/查询串保留、`response_format` 400/422 退化重试、纯文本模型截图自动降级纯文本重试、流式自动回退非流式，以及 `<think>...</think>` 思考块与 Markdown 围栏剥离。
  - **设置页与开箱引导全面升级**：设置 → 「AI 模型与解读」首位呈现 **`DeepSeek（推荐）`**（附官方 Key 入口与模型芯片），其次 `Google Gemini`、`OpenAI`（纯 OpenAI 预设）、`Claude`、**`自定义 API（通用接入）`**（内置 OpenRouter / 硅基流动 / 阿里云百炼 / 火山方舟 / 智谱 GLM / Kimi / Ollama 本地免密 / Azure OpenAI 8 枚一键模板芯片 + `LiquidSelect` 协议与鉴权选择 + 折叠式自定义请求头编辑器，0 原生 `<select>`）、`本机 Codex Agent（只读）` 与 `仅本地像素`；开箱引导 Step 3 同步对齐独立 `deepseek` 与 `custom` 协议选择，全工作台状态灯与缓存签名同步识别免密本地模型，官网与安装指南同步更新至 `v0.6.1`。

## [0.6.0] - 2026-12-02

- **多 Agent 任务派单与跨 Agent 赛马（合规优先版，REQ-052 & REQ-053）**：
  - **统一 `AgentAdapter` 架构与五大官方 CLI 完整落地**：新增 `server/agent/adapters/{types,binary,outputParser,streamCli,registry}.ts` 统一任务调度抽象、能力声明（`AgentCapabilities`）与 Zod 容错结构化输出校验，在 100% 保留既有 **Codex CLI**（`codex app-server --stdio`）的同时，完整接入 **Antigravity CLI（`agy -p --output-format stream-json`）**、**Gemini CLI（`gemini -p --output-format stream-json`）**、**OpenCode CLI（`opencode run --format json`）** 与 **Claude Code（`claude -p --output-format stream-json --verbose`）** 五大官方编程助手，并支持旧版 `config.json` 与历史 `AgentTask` 零迁移兼容。
  - **合规与安全红线内置静态门禁**：100% 仅通过 `shell: false` 参数数组调用本机未修改官方 CLI，严禁读取/转发 OAuth Token / Cookie / Keychain，严禁探测私有端口或充当模型反代；绝不默认开启 `--dangerously-skip-permissions` / `--yolo` / `bypassPermissions`，非 Codex 写任务须由用户在对应 Agent 设置项显式勾选隔离 worktree 写入授权（`allowWorkspaceWrite`）；全部 Agent 统一执行 `plan-first` 事后 `git status --porcelain` 空工作区强断言、进程树退出确认（`terminateProcessTree` + `processExitConfirmed`）与 `events.jsonl` / SSE 全链路敏感密钥脱敏；针对 Claude Code 在设置页与派单弹窗显式提供 Anthropic `ANTHROPIC_API_KEY` 按量计费合规建议（REQ-053）。
  - **跨 Agent 赛马与全端 UI/UX 去 Codex 硬编码**：顶栏动态展示默认 Agent 与就绪数量；`TaskComposer` 新增顶部 5 大官方 CLI 选择器、按 `capabilities` 动态显隐高级选项、以及同一赛马内为方案 A/B/C 混选不同 Agent 并行对比；「设置 → 编程助手（Agent）」升级展示 5 大 CLI 真实本机检测状态、默认 Agent（`LiquidSelect`）、独立模型/写入授权开关与合规边界说明卡；`TaskPanel`、赛马对比条、分支卡、批注入口、欢迎引导 Step 4 与官网/安装指南全面同步升级。

## [0.5.0] - 2026-12-02

- **9 大主流 AI 编程工具本地只读对话记录统一架构（REQ-051）**：
  - **统一 `SessionProvider` 抽象与零原生依赖只读 SQLite 引擎**：在 `server/agent/providers/` 建立统一的只读会话提供者注册表、`node:sqlite` 零 C++ 依赖只读封装（WAL 模式数据库通过 APFS CoW 私有临时快照读取，原库 / WAL / SHM 零字节改动）与全链路敏感凭证脱敏，一次迁入 Codex、DeepSeek Harness 并全新接入 **Claude Code、Antigravity（反重力）、Gemini CLI、Cursor、T3 Code、OpenCode、Orca** 共 **9 个本地只读来源**。
  - **100% 本地只读合规底线**：仅读取磁盘上公开/标准本地对话日志（JSONL / 只读 SQLite），绝不读取任何 OAuth Token / Cookie / 凭证 / `account` / `credential` 表、绝不向厂商发起网络请求、绝不探测或注入官方进程；严格按仓库及关联 worktree 路径隔离，杜绝跨项目串台，同时保持 macOS 原生轻壳安装包维持 `~12 MB` 零体积反弹。
  - **多来源动态筛选、9 工具克制色标与设置页只读开关**：开发历程画布/纵向编年与执行轨迹全面支持 9 大来源徽标与动态来源筛选器（仅当当前仓库存在多种来源时按需呈现）；「设置 → 本机环境」新增「本地对话记录来源」配置卡，实时显示各工具本机探测状态（已检测到 / 未安装与脱敏路径）、合规声明横条与独立启停开关，支持通过 `PUT /api/config` 持久化即时生效。
  - **反馈网关日志脱敏加固**：补齐 `services/feedback-worker` 对 `x-goog-api-key` / `x-api-key` 请求头与 `?key=` / `?api_key=` 查询参数的脱敏与回归测试。

## [0.4.1] - 2026-12-02

- **进入实时对比自动启动已选分支预览，告别多余二次点击（REQ-050）**：
  - 在 `compareStore` 引入轻量 `resolvedPairKey` 与单侧非后端分支自动拉起逻辑：默认仅选中 `main` 进入「实时对比」、分支树 `togglePick` 点选双分支后直接点顶栏「实时对比」Tab、或在对比页单选任一非后端分支时，均自动开始加载并渲染预览（不再停在「尚未启动预览服务 · 启动预览 →」干等）；同时严格守住纯后端分支对零 Vite 启动、不重复重试 `error` 实例、以及已运行对比对往返分支树零额外请求的既有契约。
- **彻底根治桌面端首次从「分支树 → 实时对比」切换卡顿与强制回流（REQ-050）**：
  - **消除 React 19 300ms Suspense 节流与冷加载等待**：新增 `workspaceLoaders.ts` 缓存已解析模块引用并在首屏分支树落稳后通过 `requestIdleCallback` 后台静默预取 `CompareStage`（同时为分支卡「对比 →」与底栏「开启实时对比 →」补齐 hover/focus 预取），配合极速冷切 `React.startTransition` 保护，彻底绕过点击瞬间闪 Spinner 触发的 300ms 节流，首切 `CompareStage` 渲染落稳耗时从 **`318.8 ms`（首绘 `335.4 ms`）降至 `1.17 ms`（首绘 `17.8 ms`，-94.7%）**，极速 150ms 抢点亦从 `326.4 ms` 降至 **`5.9 ms`（0 掉帧）**。
  - **`ModeTabs` 零 `ResizeObserver` 重建与零 Forced Reflow**：挂载单次注册监听并缓存 4 个 Tab 几何尺寸，切 Tab 直接读取缓存零同步读布局属性，`.bl-nav-glider` 改为 `translate3d` 位移过渡并保持液态玻璃 999px 圆角不畸变；切 Tab Forced Reflow 从单次 `3` 次 / 往返 `6` 次全部清零至 **`0` 次**。
  - **`BranchTree` 同仓轻保活**：同仓切离分支树时轻量隐藏保活（失活自动收起卡片菜单），往返分支树零整树拆建；顺手润色官网左卡与下载说明重复句式。

## [0.4.0] - 2026-12-01

- **macOS 原生 Swift 6 本机 Chrome 轻壳重构，告别 300 MB Electron 桌面端（REQ-049）**：
  - **彻底卸载 Electron 依赖与冗余运行时**：全面移除 `electron`、`electron-builder`、`electron-updater` 及其旧版 `packages/desktop/src/**` 与打包配置，改由 Apple Swift 6 原生编译 ARM64 轻壳（`packages/desktop/macos/Sources/{System,main}.swift`）与精简 `stage-runtime.mjs` + Apple 原生 `hdiutil` UDZO + `codesign` 打包脚本驱动。安装包体积从 `123.52 MiB`（`~129.5 MB`）骤降至 **`12.00 MiB`（`12.59 MB`，-90.3%）**，解压 `.app` 体积从 `~317 MB` 骤降至 **`22.23 MiB` / `29M` 磁盘占用（-92.8%）**。
  - **原生菜单栏托盘 + 本机 Chrome 独立应用窗口**：支持单实例文件锁、Finder 拖入目录/打开目录直接切仓、原生 `NSStatusItem` 菜单栏（打开枝镜、打开项目文件夹、打开数据目录、检查更新、退出）以及自动探测并复用本机 Chrome / Chrome Canary / Edge / Brave / Arc（系统 `/Applications` 与用户 `~/Applications` 12 路径与 `server/ai/capture.ts` 完全对齐），通过独立 profile 启动 `--app=http://127.0.0.1:<port>/?host=desktop` 窗口，彻底告别旧 Electron 左侧红绿灯留白死白与额外 Chromium 进程负担；未安装 Chromium 浏览器时自动降级系统默认浏览器打开。
  - **端到端远程自动更新（SHA-256 严格校验 + 原子目录互换 + 自动回滚）**：新增 `server/desktop/{native,updater}.ts` 与 `server/http/routes/desktop.ts`（`/api/desktop/{info,register-shell,pick-folder,open-data-dir,update/check,update/install,update/status}`，严格同源与实际监听端口校验），打包同步产出 `BranchLens-0.4.0-arm64.dmg`、`.sha256` 校验文件与 `latest-mac.json` 清单；应用内支持启动静默检查、顶栏/关于页克制微蓝点提醒、可折叠 Release Notes、实时下载百分比与校验/替换/重启阶段进度条；下载逐跳校验 HTTPS 域名白名单（最多 5 跳）、强制校验 64 位 SHA-256 与 `CFBundleIdentifier === com.branchlens.desktop`，基于 macOS `renamex_np` `RENAME_SWAP` + inode 校验实现原子替换与失败自动回滚，无写权限时自动降级挂载 DMG 并在访达引导拖入覆盖。
  - **开箱引导 Step 1 Chrome 环境快检与官网/文档同步**：桌面轻壳模式下开箱引导第 1 步明确呈现本机 Chrome / Chromium 内核就绪态或温和降级提醒（附官方下载链接与 `brew install --cask google-chrome` 复制按钮，绝不阻塞继续使用），同步更新「设置 → 本机环境」「设置 → 关于」、官网中英双语页与安装指南至 `v0.4.0`。

## [0.3.8] - 2026-12-01

- **全端液态玻璃 GPU 合成止血减负（REQ-048）** · 根治 Electron 桌面端与高分屏交互卡顿及高 GPU 占用，同时完整保留 Apple Liquid Glass 浅/深双主题通透质感：
  - **背景静态化与卡片轻量化**：`AmbientBackdrop` 保留苹果柔光云团与点阵底纹视觉，彻底移除鼠标每动 1px 就唤醒 60fps 全屏 `translate3d` 视差 `rAF` 导致毛玻璃缓存逐帧失效的元凶；`TiltGlass` 移除逐帧 3D 透视与径向光斑 JS 追光重绘，改为纯 CSS GPU 合成轻量微抬升与镜面高光边。
  - **全站清零 35 处实时 `backdrop-filter` / `backdrop-blur` 并固化静态门禁**：将顶栏、对比副顶栏/工具栏、批注抽屉、历程浮栏、日志/任务条、设置/欢迎/反馈弹窗升级为多层光学液态玻璃渐变 + 1px 镜面高光顶边 + 柔和投影（产物 CSS 实时模糊 0 处），新增 `GlassPerfGuard.test.tsx` 永久拦截 `blur(>12px)`、`saturate(>140%)` 与背景/卡片 `mousemove` 触发 `rAF`。2× Retina Chrome 实测全场景 GPU CPU 下降 **49.8%**、对比页鼠扫 GPU CPU 下降 **85.4%**、样式重算耗时下降 **63.4%**、全程稳锁 **60.0 FPS（0 长帧）**。
  - **Electron 桌面端窗口边界防抖减负**：优化 `packages/desktop/src/main.ts` 与 `state.ts`，窗口 `resize` / `move` 高频拖拽缩放期间不再同步跨 Cocoa 调用 `win.getNormalBounds()`，延迟至 300ms 防抖到期或窗口关闭同步落盘时读取一次，并补齐 50 次高频调度 0 同步读取回归单测。

## [0.3.7] - 2026-12-01

- **全端反馈升级：三合一附件上传 + 零绑卡 Cloudflare Worker 匿名直传网关（REQ-047）**：
  - **点击 / 拖拽 / 直接 `⌘+V` 粘贴截图**：工作台（4 套主题 + DSH 800px 窄屏）、官网中英双语版与安装指南图纸风反馈弹窗全面支持最多 4 个附件（PNG / JPEG / WebP / GIF 与 `.txt` / `.log` / `.md` / `.json`）；拖入文件呈现冰川蓝高亮落区；剪贴板图片直接粘贴生成 `screenshot-N.png` 且不拦截普通文字粘贴；大图 `> 1.8 MB` 客户端 Canvas 等比压缩（最大宽 `1920px`）；图片卡片附缩略图与一键「复制图片」，文本日志前后端双重脱敏路径与密钥并折叠进 `<details>`。
  - **免登录一步直传与优雅兜底**：新增独立 Cloudflare Worker 网关 `services/feedback-worker/`（严格 CORS 白名单、蜜罐反垃圾、文件头魔数验证拒收 SVG/可执行文件、Cloudflare Free Plan SQLite Durable Objects 滑动窗口限流与可选 Turnstile，图床托管至独立匿名仓库 `AlgernonStephen/branch-lens-feedback-assets`）；默认启用线上匿名直传通道，免登录 GitHub 一步提交并在弹窗内直接返回可点击的 `Issue #N` 成功卡片；遇网络异常或限流时完整保留草稿与附件，提供单图自动复制剪贴板 + `⌘+V` 贴图指引与「复制 Markdown」/「手动去 GitHub 提交」无缝兜底。

## [0.3.6] - 2026-12-01

- **全端「反馈」入口与脱敏提交弹窗（REQ-046）** · 统一将反馈汇流至公开匿名仓库 `AlgernonStephen/branch-lens/issues`：
  - **工作台 / 插件 / 桌面端 / DSH**：顶栏右侧轻功能区新增「反馈」入口（800px 窄屏与 DSH 紧凑态自动收入溢出菜单不挤爆顶栏），「设置 → 关于」新增「提交反馈」按钮；弹窗采用 `React.lazy` 独立懒加载，支持「Bug 反馈 / 功能建议 / 体验优化」三选一胶囊、默认勾选且可展开预览的白名单脱敏运行环境（仅含版本、宿主模式、OS、视口与当前模块，严禁泄露本地路径、仓库名、分支名、源码或密钥）、URL 6000 字符安全截断与 `noopener,noreferrer` 新窗打开，并提供「复制 Markdown」离线兜底。
  - **官网与安装指南**：官网顶栏/页脚接入支持中/英双语即时切换的 Cupertino 冰川玻璃反馈弹窗，安装指南顶栏/页脚接入 Drawing Sheet 工程图纸风反馈弹窗，并顺手消除安装指南残留原生 `<select>` 控件、同步刷新静态资源缓存参数。
  - **GitHub 规范化模板**：新增 `.github/ISSUE_TEMPLATE/{bug_report.yml,feature_request.yml,config.yml}` 与仓库 `triage` 标签，自动为提交的 Issue 打标归类，便于每日 AI 反馈巡检解析与去重。

## [0.3.5] - 2026-12-01

- **依赖秒开底层三件套（REQ-045，默认普惠生效）** · 新增按 `lockhash` 索引的独立依赖快照池（`~/.branch-lens/projects/<hash>/deps-cache/<lockhash>/node_modules`，带元数据与每仓默认 4 条 LRU 淘汰、原子发布与防符号链接逃逸）；依赖复用依次检查「主仓库 `node_modules` → 本仓 `deps-cache/<lockhash>` → 同仓已有其他本地 worktree」，macOS 下走 `cp -c -R` APFS 零拷贝秒级复用。遇新锁文件时不再对着空目录全量联网重装，改为 APFS 种子克隆打底 + `--prefer-offline`（npm 同步 `--no-audit --no-fund`）增量安装并自动沉淀快照；同时支持安全清理旧版按 SHA 命名的废弃孤儿 worktree，释放无效磁盘空间。
- **用户可选「后台预加载所有分支依赖」与单飞接管调度** · 充分尊重用户选择权，默认 `prewarmAllBranches: false`。在开箱引导第 2 步、左上角 `RepoSwitcher` 弹窗新增默认未勾选的「后台预加载该项目所有分支依赖（对比任意分支基本秒开）」复选框，并在「设置 → 项目启动参数」新增显式开关、实时依赖快照池容量状态与「清理依赖缓存」按钮。开启后按 `lockhash` 去重以严格并发 = 1 + Unix `nice -n 10` 后台串行落盘依赖（严禁预启任何 Vite/dev server，常驻内存 ≈ 0 MB）；前台对比命中同锁直接单飞接管复用日志与进度（零重复安装），命中不同锁自动暂停后台队列让路；关开关、切仓或清缓存立即中止安装进程树。分支树新增克制预热进度胶囊，对比等待卡片实时透出后端细粒度安装阶段文案、耗时与去 ANSI 进度日志。

## [0.3.4] - 2026-12-01

- **红框「AI 讲解」按钮内嵌批量进度条与任意红框智能插队（REQ-044）** · 点击实时对比工具栏「AI 讲解」按钮即可前台提权接管/启动整页红框批量讲解（即便关闭自动预加载也可主动触发；后台预热已在跑时无缝提权复用，零重复调用 LLM）。按钮采用内嵌细进度条（底部 2px 进度线 + 柔和填充进度 + 等宽数字），依次呈现「`AI 思考中…`（冰川流光）→ `AI 讲解 · X/N` → `AI 讲解 · 已就绪 N/N` → 2.8s 后收敛为 `AI 讲解 · 点红框 ✓`」，严格守住单行/800px 窄屏均衡排布；未配置 AI 时不展示假进度条。批量未跑满时点击已就绪红框毫秒秒开，点击排在后面的未就绪红框立即高优先级独立流式插队（「优先为你解读 #N…」），完成后写入共享缓存且绝不中断批量流。
- **思考模型 `reasoning_content` 实时阶段反馈 & 根治 AI 失败回退缓存污染** · `callJsonLlmStream` 新增 OpenAI 兼容 `delta.reasoning_content`、Anthropic `thinking_delta` 与 Gemini `thought` 分片识别，节流推送「`AI 正在思考中…` / 已思考字数」实时进度且严格隔离于最终 JSON 解析之外；已配置有效 AI 但调用失败降级为静态回退时禁止落盘缓存，读盘命中历史 `aiPowered: false` 且带 `fallbackReason` 的旧缓存自动视作失效并重走真实 AI 流式讲解。

## [0.3.3] - 2026-12-01

- **统一模板「导出差异可视化 HTML」离线报告（REQ-043）** · 新增纯函数离线模板渲染器（`server/report/renderVisualDiffHtml.ts`）与导出接口 `POST /api/report/visual-diff-html`。单文件 HTML 零外部 CDN、CSS/JS 全内联、HTML/JSON 严格防 XSS 逃逸与 CSP 锁死零外网请求；内置冰川浅色与深空暗色主题切换及 `03 棱镜折枝` 纯矢量标识，完整涵盖报告头 & 4 项 KPI、交互式整页对比舞台（编号红框并排双边联动高亮/点击定位、交互卷帘拖动、像素差异热图，纯后端无图分支自动优雅折叠）、全部差异点逐条卡片（基于两张内嵌 WebP 整页图的零膨胀实时 `<canvas>` 局部裁切放大对比 `Crop A vs Crop B`、色值色块、离线 `localStorage` 审阅打勾/备注与一键复制 Markdown 反馈）、可筛选改动文件表与契约风险提示。
- **右上角统一收口为单一 `导出 ▾` 下拉入口与轻量导出弹窗** · 将实时对比（`CompareToolbar`）与红框批注（`AiAnnotator`）原单独「生成 PR 描述」按钮统一收口为右上角单一 `导出 ▾` Portal 下拉菜单，提供「导出差异可视化 HTML（离线报告）」与「生成 PR 描述 (Markdown)」两项入口；新增懒加载轻量导出弹窗展示分支对、路由、差异点数与 `REQ-042` 预热 AI 解读进度、默认关闭的按需 AI 补全开关，以及「下载 `.html`」「新标签页预览」「保存到本地」三大快捷操作。

## [0.3.2] - 2026-12-01

- **实时对比次级工具栏自适应布局修复** · 重构 `LiveDiffPanel` 排布：超宽屏保持路由居左、操作与状态紧凑居右的单行排布；标准/中等宽度自动折行时，第二行铺满整行宽度，差异导航与「AI 讲解」居左，「同步联动 + Mock 免登 + 登录态」稳稳贴右，彻底消除右侧大片留白（兼容 Glass / Drawing Sheet 双主题与 DSH 紧凑态）。
- **REQ-042 前端全链路闭环：后台静默预加载 + 真流式逐字渲染** · 新增 `aiStream` SSE 流式消费与增量部分 JSON 字段提取器（`partialJsonExplain`）；进入对比页后自动在后台低优先级预热代码差异讲解与红框批量讲解，切分支/切路由/离场自动取消；点击红框 AI 讲解或打开代码差异/AI 通俗总结时即刻展示流式阶段与逐字生长正文（搭配轻柔脉冲光标），告别干等整包转圈。
- **AI 预加载设置开关与非阻塞 PR 草稿增强** · AI 设置页新增「进入对比页后后台静默预加载 AI 讲解（推荐）」开关并持久化同步；PR 描述弹窗对接 `aiPending` / `aiExplainStatus` 非阻塞返回，立即呈现基础草稿与操作按钮，后台流式补齐 AI 摘要后自动刷新（已手动编辑时提供安全的一键应用，绝不覆盖用户输入）。

## [0.3.1] - 2026-12-01

- **Git 与服务端并发引擎** · 引入统一提交图（`commitGraph`）与全链路缓存，100 分支拓扑加载压缩至 219ms；将红框像素聚类等 CPU 密集型任务迁入 2 线程 Worker 池，消除服务端主线程冻结。
- **实时预览温槽位与原子清理** · 预览工作区池新增温槽位复用机制，冷启动预览耗时降低 88%；重构 worktree 与会话回收为原子清理，全量清理仅需 79ms。
- **实时对比、大 Diff 与视觉渲染优化** · 实时对比新增 SPA 零白屏路由同步导航（18ms 切换）；大文件代码差异接入虚拟滚动，大 Diff 场景实现 0 Long Task；优化 Liquid Glass 主题动画调度，静置 0 空转并稳定 60 FPS。
- **开发历程、执行轨迹与多端体验精修** · Chronicle 画布响应体积瘦身 95.8%，Execution Trace 轮次与步骤实现毫秒级切换；加固 DeepSeek Harness 探活防脑裂与子目录切换防双刷；优化 Electron 桌面客户端启动链路与 SSE 事件推送稳定性。
- **AI 预加载与流式体验（REQ-042）** · 新增可配置的 AI 后台静默预加载（`autoPreloadAi`）、差异解读与红框讲解流式输出，以及非阻塞 PR 描述草稿生成。

## [0.3.0] - 2026-11-29

- **DeepSeek Harness** · 新增原生全窗口枝镜工作台，支持从对话直达分支对比、差异解读和开发历程；顶栏切换入口提供「极简单键（默认）」与「内凹白键（含实时分支角标）」两套样式，支持胶囊右键菜单与设置页双向即时切换、聊天输入框内 `Alt+Shift+B` 直达切换与宿主深浅色主题实时同步。与 `dsh-synapse` 同时安装时，入口自动避让，两个工作台可直接切换并互斥显示。
- **Electron 桌面客户端** · 支持原生菜单、文件夹选择与拖放、系统通知、独立内嵌运行时依赖（无需本机全局 Node）和共享本地服务，可构建 macOS ARM64 与 Windows x64 安装包。
- **红框视觉批注与实时对比** · 补齐截图画布**手动鼠标拖拽拉框批注**（支持标题/意见内联编辑、删除并与自动差异红框混合派发 Codex）；Split 代码差异支持等宽双栏与自动折行开关，实时对比差异高亮随模式与视口变化自动重绘；收紧点选托盘与窄屏布局，并重排任务派发弹窗将「任务指令」置顶自动聚焦。
- **开发历程画布** · 支持平移、缩放和交互节点，全面优化布局、渲染和手势响应。可切换「按分支」「按对话需求」「完整提交」三种粒度，优化大画布默认聚焦与缩放边界、详情抽屉零位移划词、`/` 搜索与 `?` 快捷键浮层及本地中文清洗引擎。
- **安全与性能加固** · 为所有非 MCP 本地写接口增加跨站 `Origin` / `Sec-Fetch-Site` 与 `Content-Type: application/json` 校验，加固 DSH 同源代理写请求与 Cookie 隔离、短密钥脱敏与 Markdown URL 消毒，并并发提速过期分支扫描。

## [0.2.0]

### 发布与运行

- **REQ-009** · 添加 npm CLI、可编程启动器、共享单实例、健康检查与七项环境自检。支持跨平台发现 Chrome 及兼容浏览器，TypeScript 成为可选依赖，npm 打包支持离线冒烟验证。

### 分支评审与 Codex 协作

- **M1** · 添加分支删除预检、撤销与陈旧分支提示，加入 Codex 任务面板与设置。
- **M2** · 支持先审计划再执行、追问、像素级视觉验收，以及任务分支的接受、拒绝和清理。
- **M3-B1** · 提供 stdio MCP 服务，可在 Codex 任务中获取批注、查看预览、自查视觉差异并汇报进度。
- **M3-BF** · 加入元素点选与源码定位，提供可选 Vite 插件，并改进预览消息来源校验与端口管理。
- **M4-1** · 支持同一任务并行生成多个方案，单次任务可覆盖 Codex 模型和推理强度。
- **M4-2** · 支持跨断点的响应式预览与批量视觉验收。
- **M4-3** · 支持从任务及对比视图生成包含视觉证据的 PR Markdown 草稿。

### 页面发现、代码差异和开发历程

- **REQ-001** · 添加页面目录、改动页直达、会话同步与 Mock 免登录。
- **REQ-002** · 精细区分前后端改动，为纯后端改动提供代码对比和 AI 讲解视图。
- **REQ-003** · 通过 Codex app-server 执行任务，使任务对话可在 Codex Desktop 查看。
- **REQ-004** · 视觉差异不明显时提示后端改动，支持通俗总结与逐文件代码差异切换。
- **REQ-005** · 支持由开发 Agent 提交分支说明，按设置优先采用说明或内置分析。
- **REQ-006** · 精简顶栏，加入 GPT-6 模型预设及 Codex 项目、会话的绑定和 fork / resume。
- **REQ-007** · 修复设置页差异说明策略卡片的文字换行与溢出。
- **REQ-008** · 加入开发历程图谱，整合 Git、枝镜任务和原开发 Agent 的可追溯交付记录。

## v0.1.0

- 提供 Git 分支图谱、Vite 双预览、代码差异和 AI 视觉批注的中文工作台。
- 提供图纸风、液态玻璃及浅色、深色主题。
