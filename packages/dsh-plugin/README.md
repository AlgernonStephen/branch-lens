# 枝镜 · BranchLens for DeepSeek Harness

> 不用切出 DeepSeek Harness，在顶栏一键展开全窗口枝镜工作台——边和 AI 对话，边看分支树、实时对比页面、回溯整个项目的开发历程。

枝镜同时也提供浏览器 CLI（`npx branch-lens`）与 [Electron 桌面客户端](https://github.com/Darlinginthe02/branch-lens/tree/main/packages/desktop#readme)，三端共享同一个本机单实例服务和数据目录。完整介绍见 [BranchLens 主仓库](https://github.com/Darlinginthe02/branch-lens)。

---

## 安装

需要 **Node.js 20+**。以 DSH 的 `web`（或 `desktop`）配置档为例：

```sh
dsh plugin --profile web add branch-lens-dsh
dsh --profile web
```

使用默认配置档时省略 `--profile web` 即可。

<details>
<summary><b>从源码本地安装或临时挂载补丁（点此展开）</b></summary>

在 BranchLens 仓库根目录运行：

```sh
npm ci
npm run build
npm --workspace branch-lens-dsh run build
dsh plugin --profile web add ./packages/dsh-plugin
dsh --profile web
```

也可以在启动时临时应用 Bundle 补丁（启用 `ui-sidebar-browser` 并挂载主机插件）：

```sh
dsh web --patch ./packages/dsh-plugin/cordis.patch.yml
```

</details>

---

## 顶栏入口与双样式切换

装完重开 DeepSeek Harness，不需要敲任何命令，窗口顶部就会出现枝镜切换入口（随时可按 `Alt+Shift+B` 展开或收回；切回聊天再回来时，原页面和画布缩放位置都会完整保留）。

- **两套入口外观随你挑**（**右键点击入口**，或在枝镜「设置 → 本机环境」里点选秒切，刷新后持久记住）：
  - **极简单键（默认）**：聊天态显示一枚清爽的 `打开枝镜 ⌥⇧B`，展开工作台后平滑翻转为 `← 返回对话`。宽度更省，与 `dsh-synapse` 并排时不再重复出现两个黑色「对话」按钮；
  - **内凹白键（含分支角标）**：柔和浅灰凹槽配抬升白色键帽，直接在顶栏实时显示当前仓库的活跃分支数。
- **自由拖拽 & 双插件丝滑共存**：按住入口即可拖动摆放（超过 3px 判拖拽不误触点击），双击自动复位，聚焦后支持方向键微调。与 `dsh-synapse` 同时安装时自动避让、三方直切（`对话 ↔ 会话地图 ↔ 枝镜`）严格互斥，绝不双层滞留或双高亮。
- **自动跟着当前工作区切仓库**：打开枝镜或切换 DSH 会话/工作区时，自动同步到当前 Git 仓库；如果当前目录不是 Git 仓库，则稳妥保留枝镜上一次打开的仓库。

进入「开发历程」后，支持在 60fps 画布上自由切换**按分支 / 按对话需求 / 完整提交**三种视图，配好 AI 后后台自动生成通俗中文标题和摘要，点开详情抽屉时画布自动左移避让，按 `/` 可快速搜索定位节点，点 `?` 随时查看快捷键。

---

## 对话快捷命令与 Agent 工具

聊天框里可以直接呼出 4 个斜杠命令：

| 命令 | 用来干嘛 |
| --- | --- |
| `/bl-open` | 打开枝镜分支树 |
| `/bl-compare` | 打开当前分支的实时视觉对比 |
| `/bl-diff` | 打开后端代码差异 + AI 通俗讲解 |
| `/bl-chronicle` | 打开项目开发历程 |

命令都支持附加 `base..target`、`/路由` 或两者组合（例如 `/bl-diff main..feature/orders /orders`）。省略分支时，默认拿主干做基准，目标优先选有未提交改动的工作区，其次选当前检出的非主干分支。

此外，DSH 里的 Agent 还可以直接调用 `branch_lens_panel` 工具（`action: open | compare | backend_diff | chronicle`），以及通过 `mcpManager` 自动注册的 **9 个 BranchLens MCP 工具**：`list_tasks`、`get_task`、`get_annotation`、`capture_preview`、`compare_visual`、`report_progress`、`complete_task`、`submit_branch_report`、`submit_project_chronicle`。

---

## 可选配置

在 DSH 配置补丁里通过 `id: branch-lens-dsh` 自定义参数（不配也能直接开箱用）：

```yaml
- id: branch-lens-dsh
  config:
    defaultRepo: /path/to/project
    extraOrigins:
      - http://localhost:4080
    trustedHosts:
      - dsh.example.local:8443
```

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `port` | `4950` | 首次拉起服务的起始端口，被占用时自动顺延 |
| `dataHome` | `BRANCH_LENS_HOME` 或 `~/.branch-lens` | 服务探活、配置与 MCP stdio 共享的数据目录 |
| `autoStart` | `true` | 未检测到服务时自动拉起独立守护进程；关闭后仅连接已有实例 |
| `defaultRepo` | 未设置 | 冷启动默认打开的 Git 仓库路径 |
| `panelCompact` | `true` | 侧栏链接默认携带 `host=harness-panel` 紧凑模式 |
| `dshUiOrigin` | `http://127.0.0.1:3080` | 本机 DSH 界面来源（默认同时放行 `http://localhost:3080`） |
| `extraOrigins` | `[]` | 额外放行的本机嵌入来源（仅限 `127.0.0.1` / `localhost`） |
| `trustedHosts` | `[]` | 反向代理场景的额外 Host 白名单 |
| `mcpToolLoading` | `eager` | MCP 工具加载时机，可设为 `on-demand` 按需加载 |

---

## 进程隔离与本机安全

- **单实例复用、卸载不误杀**：DSH、浏览器版和 CLI 共享同一 `BRANCH_LENS_HOME` 时自动复用健康的枝镜服务；插件卸载只撤回 DSH 侧注册，不影响正在跑的任务和预览。
- **严格本机回环 + 同源代理**：主服务只监听 `127.0.0.1`；全窗口工作台走 DSH 同源代理 `/branch-lens/?host=harness-page`（实时转发资源、API 和 SSE，`frame-ancestors 'self'`），代理层拦截路径穿越与未鉴权 MCP 路径。

## 本地验证

```sh
npm --workspace branch-lens-dsh run typecheck
npm --workspace branch-lens-dsh test
```
