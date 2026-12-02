# BranchLens（枝镜）后端开发规格说明书

> **协作分工**：Codex 负责 `server/` 目录下的完整后端与单元测试实现；Antigravity 负责统筹管理、前端 `web/` 实现、代码审核与端到端验收。
> **重要边界**：请只新增/编辑 `server/` 目录下的代码和测试文件，**不要修改 `web/` 目录或 `server/types.ts` 中已约定的接口签名**（如需新增内部辅助类型，请放在独立文件或仅做向后兼容扩展）。

---

## 1. 运行环境与目录约定

- Node.js >= 20，ESM (`"type": "module"`)，TypeScript 严格模式（`npm run typecheck` 必须 0 错误）。
- 数据存储根目录：读取环境变量 `BRANCH_LENS_HOME`，未设置时默认为 `path.join(os.homedir(), '.branch-lens')`。
  - 配置文件：`<HOME>/config.json`
  - Worktree 目录：`<HOME>/projects/<repoHash>/worktrees/<slot>`
  - 缓存与截图目录：`<HOME>/cache/<repoHash>/<cacheKey>/`
  - 单分支缩略图目录：`<HOME>/snapshots/<repoHash>/<safeRef>_<shortSha>/`
- 所有返回给用户的中文状态、错误提示使用简体中文。
- 所有本地服务仅绑定 `127.0.0.1`（禁止 `0.0.0.0`）。

---

## 2. 必须实现的模块清单（`server/`）

### 2.1 `server/store/configStore.ts`
持久化配置管理（`<HOME>/config.json`）：
- 存储：`activeRepoPath`, `recentRepos` (最多保留 12 条), `repoConfigs` (按 `repoPath` 映射 `RepoOverrideConfig`), `ai` (`provider`, `apiKey`, `baseUrl`, `model`, `apiProtocol`, `authHeader`, `extraHeaders`, `explainSourceMode`, `autoAnalyzeNewBranches`, `autoPreloadAi`)。
- 默认 `ai` 配置：`provider: 'deepseek'`、`baseUrl: 'https://api.deepseek.com/v1'`、`model: 'deepseek-flash'`（DeepSeek-V4.1-Flash 原生多模态）。
- 若配置文件中未配置 `ai.apiKey`，可回退读取环境变量：`DEEPSEEK_API_KEY` / `OPENAI_API_KEY` / `GEMINI_API_KEY`（或 `GOOGLE_API_KEY`）/ `ANTHROPIC_API_KEY`。
- 跨服务商切换隔离：`mergeAiUpdate` 在 `patch.provider !== saved.provider` 时不复用旧服务商的 `apiKey`、`baseUrl` 与 `extraHeaders`。
- 输出给前端的 `AppConfigResponse` 中，API Key 与敏感 `extraHeaders` 必须脱敏（仅返回 `hasApiKey`、`apiKeyMasked`、`requiresApiKey` 与脱敏后的 `extraHeaders`）；更新配置时若传入 `apiKey === undefined` 或掩码占位则保留同服务商原 Key，传入空字符串 `""` 时清空 Key；`extraHeaders` 采用 Patch 合并语义（空字符串 `""` 显式删除某键，原样回传脱敏值保留原密文，最多 16 项，禁止覆写 `Host` / `Content-Length` / `Transfer-Encoding` / `Connection` / `Content-Type` 保留头）。

### 2.2 `server/git/tree.ts`
Git 分支拓扑解析与 Diff 引擎（使用 `execFile('git', ...)`，禁止 shell 拼接防止注入）：
- `inspectRepo(repoPath, overrideBaseBranch?, cacheMetaLookup?) => Promise<RepoTreeResponse>`：
  1. 校验 `repoPath` 是合法 Git 仓库（`git rev-parse --show-toplevel`），计算 `repoHash`（SHA-1 前 12 位）与 `repoName`。
  2. 自动检测 `framework`（检查 `package.json` 依赖：`vite` / `next` / `nuxt` / `unknown`）、`packageManager`（检查 lockfile）和 `detectedDevCommand`（Vite 优先构造适合端口注入的命令，例如优先用本地 vite 启动命令）。
  3. 确定 `baseBranch`：优先 `overrideBaseBranch`，其次依次匹配 `main` / `master` / 当前分支 / 第一个本地分支。
  4. 列出全部本地分支（`git for-each-ref refs/heads`），解析每个分支的 `sha`, `shortSha`, `subject`, `author`, `date`, `relativeDate`（中文相对时间，如“刚刚 / 5 分钟前 / 2 小时前 / 3 天前”）。
  5. 计算每个分支相对 `baseBranch` 的 `ahead` / `behind`、`mergeBaseSha`、`changedFiles`（使用 `git diff --numstat --name-status <mergeBase>...<branch>` 或 `git diff --numstat <base>...<branch>`；标记常见前端后缀 `.tsx/.ts/.jsx/.js/.vue/.svelte/.css/.scss/.less/.html/.svg` 为 `isFrontend: true`）以及 `recentCommits`（最多 8 条）。
  6. **竖向父子关系推断（关键）**：
     - `baseBranch` 的 `parentBranch = null`, `lane = 0`, `colorIndex = 0`。
     - 对其他分支 `B`，寻找最合理的父分支：在所有其他分支（含 `baseBranch`）中比较 `merge-base(B, candidate)`，若某候选分支 `C` 本身是 `B` 的祖先（或距离 `B` 更近且创建时间早于/拓扑位于 `B` 之前且不形成环），则把 `C` 设为 `parentBranch`；默认回退为 `baseBranch`。
     - 按 DFS 顺序为树节点分配 `lane`（`0` 主干，子分支依次分配 `1, 2, 3...`）与 `colorIndex`（`0..7` 循环），同时保证输出顺序适合竖向树自上而下渲染。
  7. **工作区节点**：在列表最顶部加入 `ref: '__working__'`（`isWorkingTree: true`, `label: '当前工作区（实时）'`），`parentBranch` 指向 `currentBranch`，通过 `git status --porcelain` 统计 `dirtyFilesCount`，若工作区有改动则统计改动文件数。
- `getBranchDiff(repoPath, baseRef, targetRef, filePath?) => Promise<BranchDiffResponse>`：
  - 支持 `targetRef === '__working__'`（对比 `baseRef` 与当前工作区）或两个分支/commit 对比。
  - 返回 `files` 和单个文件（或截断至 60KB 的整体）`patch` 文本。
- `resolveRefToSha(repoPath, ref)`：安全校验 ref 名称（禁止 `-` 开头等非法参数），`__working__` 返回 `'working'` 或当前 HEAD + dirty hash。

### 2.3 `server/git/worktree.ts`
无锁 Detached Worktree 管理器：
- 目录结构：`<HOME>/projects/<repoHash>/worktrees/<slotName>`。
- 始终使用 `git worktree add --detach <dir> <sha>` 创建，**绝不 checkout 分支名**，避免主仓库切分支被锁死。
- 复用已有槽位切换版本时：执行 `git checkout --detach --force <sha>` 并清理多余未跟踪文件（**必须保留 `node_modules` 和 `.env*`**）。
- 自动复制主仓库根目录中存在但被 git 忽略的 `.env`, `.env.local`, `.env.development`, `.env.development.local` 以及用户配置的 `copyFiles` 到 worktree。
- 提供 `cleanRepoWorktrees(repoPath)`：移除该项目下全部由 BranchLens 管理的 worktree 并执行 `git worktree prune`。

### 2.4 `server/runner/deps.ts`
Vite 极速依赖管理器：
- 识别 lockfile（`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `bun.lock`, `bun.lockb`）并计算 SHA-256 哈希。
- 在 worktree 内保存 `.branch-lens-lockhash` 记录已安装哈希。
- 三级极速策略：
  1. 若 worktree 已有 `node_modules` 且 `.branch-lens-lockhash` 一致 → 直接跳过（0ms）。
  2. 若主仓库存在 `node_modules` 且主仓库 lockfile 哈希与 worktree 一致，且系统为 macOS (`darwin`) → 执行 `cp -c -R <mainNodeModules> <wtNodeModules>`（APFS 写时复制秒级克隆，不占额外空间、无软链解析问题），写入 `.branch-lens-lockhash`；若 `cp -c` 失败则自动降级执行第 3 步。
  3. 否则运行对应包管理器安装命令（`pnpm install --prefer-offline` / `npm install --no-audit --no-fund` / `yarn install --prefer-offline` / `bun install`），将 stdout/stderr 实时回调给日志流。

### 2.5 `server/runner/proxy.ts`
独立端口透明反代（解决 iframe 白屏 + 保留 HMR）：
- 对每个运行的 Vite 上游端口 `upstreamPort`，在 `127.0.0.1` 上绑定一个空闲端口 `proxyPort`。
- 转发所有 HTTP 请求到 `127.0.0.1:<upstreamPort>`：
  - 删除 `x-frame-options` 响应头；
  - 若存在 `content-security-policy`，仅移除其中的 `frame-ancestors ...` 指令，其余保持不变；
  - 附加 `x-branch-lens-proxy: 1` 响应头。
- 处理 HTTP `upgrade` 事件，通过 `net.connect(upstreamPort, '127.0.0.1')` 原始 TCP 透传 WebSocket，保证 Vite HMR 在 iframe 中正常工作。
- 提供 `close()` 方法优雅关闭代理服务器与活跃连接。

### 2.6 `server/runner/pool.ts`
Vite 实例池与生命周期管理：
- 支持启动任意分支、任意 SHA（如 `mergeBaseSha`）、以及 `__working__`（直接在主仓库目录起一个独立端口 Vite 实例，不建 worktree）。
- 智能构造启动命令：
  - 若用户配置了 `devCommand`，替换 `{port}` 并设置 `PORT=<port>`；
  - 否则检测 `package.json`：对 Vite 项目，直接执行项目内 `./node_modules/.bin/vite --port <port> --host 127.0.0.1 --strictPort`（如不存在则 `npx vite --port <port> --host 127.0.0.1 --strictPort`）；对 Next.js / 其他项目，使用 `npm run dev` + `PORT=<port>`（并尽量传 `--port <port>`）。
- 端口分配：自动从 `4410` 起寻找未占用端口（`net.createServer` 探测 `127.0.0.1`），每个实例需要 1 个上游端口 + 1 个反代端口。
- LRU 保活上限：默认最多同时运行 `maxConcurrentInstances`（默认 4）个实例；超限时停掉最久未访问（且不是当前请求刚启动）的实例。
- 就绪探活：每 250ms 探测 `http://127.0.0.1:<upstreamPort>/`，收到任意 HTTP 响应即置为 `ready`（超时 45s 置为 `error`）。
- 进程清理：spawn 时用 `detached: true` 建立进程组，停止时向 `-pid` 发 `SIGTERM`（2.5s 后未退则 `SIGKILL`），并在 `process` 退出信号（`SIGINT`/`SIGTERM`）时统一清理全部子进程与反代。
- 维护每个实例最近 250 行日志，并通过 EventEmitter 广播 `instance:update` 与 `instance:log`。

### 2.7 `server/ai/capture.ts`
`playwright-core` 复用本机 Chrome 截图与 DOM 采集：
- 自动查找本机已安装的 Chrome/Chromium 可执行文件路径：
  1. `process.env.BRANCH_LENS_CHROME_PATH`
  2. `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`
  3. `/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge`
  4. `/Applications/Brave Browser.app/Contents/MacOS/Brave Browser`
  5. `/Applications/Chromium.app/Contents/MacOS/Chromium`
- 复用单一 headless browser 实例，支持优雅 `closeBrowser()`。
- `capturePage(url, route, viewport: { width, height })`：
  - 打开新 page，设置 viewport，访问规范化后的 `${url}${route}`，等待 `networkidle`（超时 15s 不硬失败，降级 `load`）+ `document.fonts.ready` + 350ms 渲染稳定延迟。
  - 采集页面可见交互/语义 DOM 元素的 `{ tag, text, role, className, rect: { x, y, width, height } }`（限前 250 个可见非空元素）。
  - 截图输出 PNG `Buffer`（视口尺寸 `fullPage: false`，确保两图尺寸一致且与视口精确对应）。

### 2.8 `server/ai/diffRegions.ts`
纯 JS 像素差计算 + 连通域框选 + 编号框绘制（**需编写单元测试 `server/ai/diffRegions.test.ts`**）：
- 规范化两张 PNG 为相同宽高（如有微小差异则对齐到最大宽高）。
- 调用 `pixelmatch`（`threshold: 0.12`, `includeAA: false`）生成 diff PNG 缓冲区与 `totalDiffRatio`。
- 将 diff 像素投影到 `8x8` 网格 → 做半径 `2` 格（16px）形态学膨胀 → BFS 连通域聚类得到初始矩形框列表。
- 过滤噪点框（宽或高 `< 10px` 且面积 `< 200px²`），合并重叠或间距 `< 20px` 的相邻框，按从上到下、从左到右排序，保留前 12 个显著改动框。
- 为每个框计算 `normBox`（`x/W, y/H, width/W, height/H`）、`diffPixels`、`diffRatio`，并与 Base/Target DOM 元素列表做交集匹配，生成 `domHints`（如新增/消失/变化的文案与元素标签）。
- **纯 JS 绘制带编号红框图 (`annotatedPng`)**：用 `pngjs` 直接在目标图拷贝上绘制 3px 醒目亮红色边框 + 左上角红色圆角/矩形编号徽章（内置 5×7 点阵数字绘制 `1..12`），不依赖任何 native canvas 库。

### 2.9 `server/ai/providers.ts` & `server/ai/annotate.ts`
多模态 AI 视觉批注 + 缓存 + 无 Key 智能降级：
- 支持 7 种 Provider（`deepseek` / `gemini` / `openai` / `anthropic` / `custom` / `codex-agent` / `none`）：
  1. `deepseek`（默认推荐：DeepSeek 官方原生多模态接口，默认 baseUrl `https://api.deepseek.com/v1`，默认 model `deepseek-flash`）
  2. `gemini`（Google Gemini 原生 REST API `generateContent`，默认 baseUrl `https://generativelanguage.googleapis.com`，默认 model `gemini-2.5-flash`）
  3. `openai`（OpenAI 官方接口，默认 baseUrl `https://api.openai.com/v1`，默认 model `gpt-4o-mini`）
  4. `anthropic`（Claude Messages API，默认 baseUrl `https://api.anthropic.com/v1`，默认 model `claude-3-5-sonnet-latest`）
  5. `custom`（全能通用接入：支持 `openai-chat` / `openai-responses` / `anthropic` / `gemini` 4 大协议、`auto` / `bearer` / `x-api-key` / `api-key` / `x-goog-api-key` / `none` 6 种鉴权方式，以及最多 16 项脱敏自定义请求头；兼容 OpenRouter、硅基流动、阿里云百炼、火山方舟、智谱 GLM、Kimi、Azure OpenAI 与 Ollama / LM Studio 等本地免密服务，`authHeader === 'none'` 时 `requiresApiKey === false` 允许空 Key 测试连通与保存）
  6. `codex-agent`（本机只读 Codex CLI 沙箱解读，无需外部 API Key）
  7. `none`（仅本地像素差异与 Git 静态摘要）
- Prompt 要求严格返回 JSON（带容错解析：剥离 ```json 代码块），结合：
  - 图片 1：原版截图 (`base.png`)
  - 图片 2：新版带 `#1..#N` 编号红框图 (`annotated.png`)
  - 每个编号框的像素坐标、占比与 `domHints`
  - Git 改动文件清单与精简 diff 摘要
- **无 Key 或请求失败时自动降级**：基于 `domHints` + 位置语义（顶部/中部/底部/左侧/右侧）+ `changedFiles` 自动生成清晰可读的中文批注，并填写 `aiPowered: false` 与 `aiFallbackReason`（中文提示原因）。
- 磁盘缓存路径：`<HOME>/cache/<repoHash>/<cacheKey>/`，保存 `base.png`, `target.png`, `diff.png`, `annotated.png`, `result.json`。
- `cacheKey` 基于 `baseSha + targetSha + route + width + height + aiMode` 的 SHA-256 前 16 位（`forceRefresh: true` 时强制重算）。

### 2.10 `server/app.ts` & `server/cli.ts`
Hono HTTP 服务、SSE 与 CLI 入口：
- **REST API 路由（严格匹配前端调用）**：
  - `GET /api/health` → `{ ok: true, version: '0.1.0', activeRepoPath }`
  - `GET /api/events` → SSE 长连接（推送 `instance:update`, `instance:log`, `ai:progress`, `snapshot:update`, `repo:update`，每 20s 发心跳注释）
  - `GET /api/config` → `AppConfigResponse`
  - `PUT /api/config` → 更新 AI 配置或当前仓库的 `repoConfig`，返回更新后的 `AppConfigResponse`
  - `POST /api/repo/select` `{ repoPath: string }` → 校验并切换当前仓库，加入 `recentRepos`，返回 `RepoTreeResponse`
  - `GET /api/repo/tree` → 返回当前仓库的 `RepoTreeResponse`（附带各分支最新快照 URL 与实例状态）
  - `GET /api/repo/diff?base=...&target=...&file=...` → 返回 `BranchDiffResponse`
  - `POST /api/instances/start` `{ ref: string, sha?: string, label?: string }` → 异步/等待返回 `PreviewInstance`（立即返回当前状态并持续通过 SSE 推送日志与就绪状态；也可支持 `waitReady?: boolean`）
  - `POST /api/instances/stop` `{ ref?: string, all?: boolean }` → 停止单个或全部实例
  - `GET /api/instances` → 返回全部实例状态
  - `POST /api/worktrees/clean` → 停止当前仓库所有实例并清理 worktree，返回 `{ cleaned: number }`
  - `POST /api/annotate` `{ baseRef: string, targetRef: string, route?: string, width?: number, height?: number, forceRefresh?: boolean }` → 确保 base & target 实例就绪，抓取并分析，返回 `AnnotationResult`（全过程通过 SSE 发送 `ai:progress` 中文进度阶段！）
  - `POST /api/snapshots/batch` `{ refs?: string[], route?: string, width?: number, height?: number }` → 按队列依次启动（受限于并发池）并抓取指定分支缩略图，保存到 `<HOME>/snapshots/<repoHash>/`，逐条推送 `snapshot:update` 事件，返回 `BatchSnapshotItem[]`
  - `GET /api/assets/cache/:repoHash/:cacheKey/:filename` → 静态返回缓存图片（安全校验路径防穿越）
  - `GET /api/assets/snapshots/:repoHash/:folder/:filename` → 静态返回缩略图（安全校验路径防穿越）
- **静态前端托管**：生产模式（`dist/web` 存在时）自动托管 `dist/web/` 静态文件与 SPA fallback `index.html`。
- **CLI 入口 (`server/cli.ts`)**：
  - 用法：`branch-lens [repo-path] [--port 4950] [--no-open]`
  - 若传入 `[repo-path]` 或当前 `cwd` 在一个 Git 仓库内，自动将其设为 `activeRepoPath`；否则启动工作台由用户在界面里选择仓库路径。
  - 若目标端口被占用，自动递增尝试后续端口。
  - 启动成功后打印中文欢迎提示与访问地址；除非传 `--no-open`，在 macOS 上通过 `open <url>` 自动打开默认浏览器。

---

## 3. 验收标准

1. `npm run typecheck` 通过，0 TypeScript 错误。
2. `npm test` 通过，至少覆盖：
   - `server/ai/diffRegions.test.ts`（合成两张测试 PNG，验证像素差区域合并、噪点过滤、编号绘制、尺寸不一致归一化）
   - `server/git/tree.test.ts`（在临时目录创建真实多分支 Git 仓库，验证竖向树父子关系推断、`mergeBaseSha`、working tree 节点和 diff 返回）
3. `npm run build:server` 成功产出 `dist/cli.js`。
