# BranchLens for DeepSeek Harness

在 DeepSeek Harness（DSH）里打开全窗口枝镜工作台，使用分支对比、视觉预览和开发历程，并从对话生成本机面板链接。

## 安装

使用 Node.js 20 或更高版本。仓库检出后，在 BranchLens 根目录安装工作空间并构建主包与插件。以下命令安装到已有的 DSH Web 配置档 `web`，使用自定义配置档时替换该名称。

```sh
npm i
npm run build
npm --workspace branch-lens-dsh run build
dsh plugin --profile web add ./packages/dsh-plugin
dsh --profile web
```

插件发布后，可按包名安装。使用名为 `web` 的配置档时，执行 `dsh plugin --profile web add branch-lens-dsh`。使用默认配置档时，执行 `dsh plugin add branch-lens-dsh`。

也可以在 DSH 已能解析 `branch-lens-dsh`、且配置档尚未应用该 Bundle 时，用启动参数临时应用同一份补丁。补丁启用 `ui-sidebar-browser` 并挂载主机插件。

```sh
dsh web --patch ./packages/dsh-plugin/cordis.patch.yml
```

## 全窗口工作台

启用插件并打开 DSH 后，窗口顶部会出现「对话 | 枝镜」。点击「枝镜」打开工作台，点击「对话」返回会话。切回枝镜时会保留原页面和画布位置，也可按 `Alt+Shift+B` 切换。

拖动「⋮⋮」可移动入口并记住位置，双击复位，聚焦后可用方向键微调。默认位置会自动避让 `dsh-synapse` 的入口。打开枝镜时，以及工作台展开后切换会话或工作区时，枝镜会尝试同步到 DSH 当前目录。当前目录不是 Git 仓库时保留枝镜已打开的仓库。

## 配置

在 DSH 的配置补丁中通过 `id: branch-lens-dsh` 设置 `config`。例如，将 `defaultRepo` 指向当前项目。

```yaml
- id: branch-lens-dsh
  config:
    defaultRepo: /path/to/project
    extraOrigins:
      - http://localhost:4080
    trustedHosts:
      - dsh.example.local:8443
```

| 配置项 | 默认值 | 用途 |
| --- | --- | --- |
| `port` | `4950` | 新实例的起始端口。占用时顺延。 |
| `dataHome` | `BRANCH_LENS_HOME` 或 `~/.branch-lens` | 服务探活、数据写入与 MCP stdio 使用的同一个目录。配置中的路径可填写绝对路径。 |
| `autoStart` | `true` | 缺少服务时启动独立守护进程。关闭后只连接已有实例。 |
| `defaultRepo` | 未设置 | 冷启动和面板导航使用的默认 Git 仓库。可由面板工具的 `repo` 覆盖。 |
| `panelCompact` | `true` | 链接携带 `host=harness-panel`。关闭后携带 `host=browser`。 |
| `dshUiOrigin` | `http://127.0.0.1:3080` | 本机 DSH 界面来源。默认另外允许 `http://localhost:3080`。 |
| `extraOrigins` | `[]` | 附加本机嵌入来源，每项填一个 `http://127.0.0.1:<端口>` 或 `http://localhost:<端口>`。 |
| `trustedHosts` | `[]` | 反向代理使用的额外 Host 白名单。带端口的条目只匹配完整 Host，不带端口的条目只匹配无端口或显式 80、443 的请求。 |
| `mcpToolLoading` | `eager` | 启动时提供 MCP 工具。可设 `on-demand`，由 DSH 在需要时加载。 |

## 对话快捷命令

| 命令 | 用途 |
| --- | --- |
| `/bl-open` | 打开枝镜分支树。 |
| `/bl-compare` | 打开当前分支的视觉对比。 |
| `/bl-diff` | 打开后端差异的易读视图。 |
| `/bl-chronicle` | 打开项目开发历程。 |

命令接受 `base..target`、`/路由` 或 `base..target /路由`。例如 `/bl-diff main..feature/orders /orders`。省略分支时，使用仓库的主干作为基础分支。目标优先使用有未提交改动的工作区，其次使用当前检出的非主干分支。命令返回可点击链接，也可以将链接粘贴到 DSH 的侧栏浏览器。

Agent 可调用 `branch_lens_panel`。传入 `action: open | compare | backend_diff | chronicle`，以及可选的 `base`、`target`、`route`、`repo`。工具返回 `url` 和可展示的链接文本。指定不同仓库时会切换共享实例的活动仓库。

DSH 自动加载客户端入口。有 `sidebarRight` 服务时，入口仍提供 `branchLensPanel.open(url)`，可把工具返回的 URL 直接打开为侧栏浏览器标签。

## MCP 工具

插件通过 DSH 的 `mcpManager` 注册 `branch-lens mcp`。以下为 BranchLens MCP 原始工具名，DSH 可按服务器命名空间展示。

| 工具 | 用途 |
| --- | --- |
| `list_tasks` | 列出任务，可按状态筛选。 |
| `get_task` | 查看任务详情及关联内容。 |
| `get_annotation` | 读取视觉批注。 |
| `capture_preview` | 截取分支预览。 |
| `compare_visual` | 比较两个分支的视觉变化。 |
| `report_progress` | 报告任务进度。 |
| `complete_task` | 提交任务完成状态。 |
| `submit_branch_report` | 提交分支变更说明。 |
| `submit_project_chronicle` | 提交项目开发历程。 |

## 进程与嵌入安全

DSH、浏览器版与 CLI 使用同一 `BRANCH_LENS_HOME` 时复用健康的枝镜实例。首次由 DSH 启动时，枝镜以独立守护进程运行。插件卸载只撤回 DSH 的注册，已启动的枝镜、任务与预览可以继续运行。

枝镜仅监听 `127.0.0.1`。全窗口工作台使用 DSH 同源地址 `/branch-lens/?host=harness-page`。代理实时转发资源、API 和 SSE，并将 HTML 的嵌入策略设为 `frame-ancestors 'self'`。复用已启动的枝镜实例时，同源工作台也使用这条代理路径。冷启动时，插件会将已绑定的合法本机 DSH HTTP 来源加入枝镜预览的嵌入来源。

同源代理拦截 MCP 路径与路径穿越。MCP stdio 使用数据目录中的令牌连接枝镜原有鉴权端点。部署时，`host=harness-page` 的前端构建需支持相对静态资源、`/branch-lens` 下的 API 和 SSE 前缀，以及 DSH 顶部入口的留白。

## 验证

```sh
npm --workspace branch-lens-dsh run typecheck
npm --workspace branch-lens-dsh test
```

测试会构建主包与插件，使用临时 Git 仓库、独立数据目录和可用的本机端口。
