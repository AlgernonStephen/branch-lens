# BranchLens（枝镜）

面向 Vite 前端开发的全中文多分支可视化对比、AI 视觉批注与 Codex 协同工作台。

## 快速开始

```bash
npm install
npm run build
# 启动主服务（默认监听 127.0.0.1:4950）
npx branch-lens [仓库路径] --no-open
```

开发模式：

```bash
npm run dev:server
npm run dev:web
```

常用检查命令：

```bash
npm run typecheck
npm test
npm run test:web
npm run build
```

## 接入 Codex CLI（MCP Server）

BranchLens 提供基于 stdio 的官方 MCP Server 子命令 `branch-lens mcp`，可让 Codex 在执行修改任务时直接查看任务上下文与批注截图、启动工作区预览自查视觉效果、执行像素级视觉对比并实时汇报进度。

### 1. 注册到 Codex CLI

#### 方式 A：由 BranchLens 自动注入（推荐，默认开启）

在 BranchLens 界面中创建并执行 Codex 任务时，BranchLens 会自动通过 `-c` 参数向本次 `codex exec` / `codex exec resume` 进程注入 `branch-lens` MCP Server，并**仅对 BranchLens 自身的 7 个工具逐项放行**（`approval_mode="approve"`），不会修改全局 `approval_policy`，也不会放宽其他 MCP Server 的审批策略。

如需关闭自动注入，可在配置中将 `agent.enableMcp` 设为 `false`。

#### 方式 B：手动注册到 Codex CLI

如果希望在你手动运行的 Codex CLI 会话中使用 BranchLens MCP，请先构建或全局链接 `branch-lens` 可执行命令，再执行：

```bash
codex mcp add branch-lens -- branch-lens mcp
```

> 如在本地源码仓库开发，可先运行 `npm run build && npm link`，或使用 `codex mcp add branch-lens -- node /path/to/branch-lens/dist/cli.js mcp`。

非交互模式（如 `codex exec`）默认要求审批 MCP 工具调用，因此手动接入时还需在 `~/.codex/config.toml` 中为这 7 个工具逐个设置 `approval_mode = "approve"`（请勿放宽全局 `approval_policy` 或使用 `default_tools_approval_mode` 影响其他服务器）：

```toml
[mcp_servers.branch-lens.tools.list_tasks]
approval_mode = "approve"

[mcp_servers.branch-lens.tools.get_task]
approval_mode = "approve"

[mcp_servers.branch-lens.tools.get_annotation]
approval_mode = "approve"

[mcp_servers.branch-lens.tools.capture_preview]
approval_mode = "approve"

[mcp_servers.branch-lens.tools.compare_visual]
approval_mode = "approve"

[mcp_servers.branch-lens.tools.report_progress]
approval_mode = "approve"

[mcp_servers.branch-lens.tools.complete_task]
approval_mode = "approve"
```

### 2. 启动 BranchLens 主服务

MCP 进程本身不直接读写存储，而是通过本地 HTTP（`127.0.0.1`）与正在运行的 BranchLens 主服务通信：

- 主服务启动时会在数据目录（默认 `~/.branch-lens`，可通过 `BRANCH_LENS_HOME` 覆盖）下写入权限为 `0600` 的 `runtime.json`（包含 `{ port, pid, token, startedAt }`）；
- 主服务正常退出时会自动清理 `runtime.json`；
- 若主服务尚未启动，MCP 工具会返回中文提示「请先启动 BranchLens」。

### 3. 提供的 MCP 工具

| 工具 | 说明 |
|---|---|
| `list_tasks` | 列出 BranchLens 中的 Agent 任务，支持按状态过滤（如 `awaiting`、`running`）。 |
| `get_task` | 获取单个任务的完整上下文（`context.md`、元数据与批注截图，以 MCP 图片返回）。 |
| `get_annotation` | 获取指定 `cacheKey` 的视觉批注结果（差异区域、描述与关联文件）。 |
| `capture_preview` | 启动指定分支或任务工作区（`taskId`）预览并对指定路由截图。 |
| `compare_visual` | 对两个分支（或源分支与任务工作区）在同一路由执行像素级视觉对比并返回差异图。 |
| `report_progress` | 向 BranchLens 界面汇报运行中任务的阶段性进度。 |
| `complete_task` | 标记运行中的任务完成并提交中文总结，随后由 BranchLens 自动执行视觉验收。 |
