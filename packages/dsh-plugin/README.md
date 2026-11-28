# BranchLens for DeepSeek Harness（`branch-lens-dsh`）

给 DeepSeek Harness（DSH）准备的枝镜插件。装上之后不用切出 DSH 窗口，在顶栏点一下就能展开全屏的枝镜工作台——边跟 AI 聊需求，边看本地分支树、左右对比页面、或者在画布上回看项目是怎么一步步演进过来的。

枝镜同时也支持命令行直接开浏览器（`npx branch-lens`）和 [Electron 桌面客户端](https://github.com/AlgernonStephen/branch-lens/tree/main/packages/desktop#readme)，三端共用同一个本机服务和 `~/.branch-lens` 数据目录。完整功能介绍见 [BranchLens 主仓库](https://github.com/AlgernonStephen/branch-lens)。

![DeepSeek Harness 顶栏双样式入口与设置页切换](https://github.com/AlgernonStephen/branch-lens/raw/main/docs/images/dsh-plugin-workbench.png)

---

## 安装

需要 Node.js 20+。以 DSH 的 `web`（或 `desktop`）配置档为例：

```sh
dsh plugin --profile web add branch-lens-dsh
dsh --profile web
```

如果平时用的是默认配置档，去掉 `--profile web` 即可。

<details>
<summary><b>从本地源码安装或临时挂载补丁</b></summary>

在 BranchLens 仓库根目录运行：

```sh
npm ci
npm run build
npm --workspace branch-lens-dsh run build
dsh plugin --profile web add ./packages/dsh-plugin
dsh --profile web
```

也可以在启动时临时挂上 Bundle 补丁：

```sh
dsh web --patch ./packages/dsh-plugin/cordis.patch.yml
```

</details>

---

## 顶栏入口与两套外观

装好重启 DSH，窗口顶部就会多出枝镜的切换入口（快捷键 `Alt+Shift+B`）。点开就是全窗口工作台，再点一下回到刚才的聊天界面；你在工作台里打开的页面和画布缩放位置都会原样留着。

入口提供了两种外观，直接在入口上点右键，或者在枝镜的「设置 → 本机环境」里点选就能实时切换：

1. **极简单键**（默认）：平时聊天时只显示一枚「打开枝镜 `⌥⇧B`」，展开工作台后变成「`←` 返回对话」。体积比较小，如果你同时装了 `dsh-synapse`，两个胶囊并排放在一起时，不会出现两个重复的黑色「对话」按钮。
2. **内凹白键**（含分支角标）：浅灰底槽配白色按键（`对话 | 枝镜 N`），右边会实时显示当前仓库有几个分支。

平时如果觉得入口挡住了下面的内容，直接按住就能拖到顺眼的位置，双击会自动回到默认位置。和 `dsh-synapse` 一起安装时两边会自动留出间距，从会话地图直切枝镜（或反过来）时也会自动收起另一方的画面。

另外，当你在 DSH 里切换不同项目的会话或工作区时，枝镜会自动跟着切到对应的 Git 仓库；如果当前目录不是 Git 仓库，则会保留上一次打开的仓库。

---

## 聊天快捷命令与 MCP 工具

在 DSH 聊天输入框里可以直接用 4 个斜杠命令：

| 命令 | 作用 |
| --- | --- |
| `/bl-open` | 打开枝镜分支树 |
| `/bl-compare` | 打开当前分支的左右页面对比 |
| `/bl-diff` | 打开代码差异与 AI 解读 |
| `/bl-chronicle` | 打开项目开发历程画布 |

命令后面可以跟 `base..target`、`/路由` 或两者的组合（比如 `/bl-diff main..feature/orders /orders`）。不写分支名时，默认拿主干做基准，优先对比当前有未提交改动的工作区，其次是当前检出的分支。

同时，插件会自动向 DSH 注册 `branch_lens_panel` 面板工具以及 9 个 BranchLens MCP 工具：`list_tasks`、`get_task`、`get_annotation`、`capture_preview`、`compare_visual`、`report_progress`、`complete_task`、`submit_branch_report`、`submit_project_chronicle`。

---

## 可选配置

不写任何配置就能直接用。如果需要指定默认仓库或自定义端口，可以在 DSH 配置补丁里给 `id: branch-lens-dsh` 加 `config`：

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
| `port` | `4950` | 首次启动服务时的起始端口，被占用时自动顺延 |
| `dataHome` | `BRANCH_LENS_HOME` 或 `~/.branch-lens` | 服务探活、配置与 MCP 共享的数据目录 |
| `autoStart` | `true` | 没检测到运行中的服务时自动拉起后台守护进程 |
| `defaultRepo` | 未设置 | 启动时默认打开的 Git 仓库路径 |
| `panelCompact` | `true` | 侧栏打开时默认使用紧凑布局 |
| `dshUiOrigin` | `http://127.0.0.1:3080` | 本机 DSH 界面地址（默认同时允许 `http://localhost:3080`） |
| `extraOrigins` | `[]` | 额外允许嵌入的本机地址（仅限 `127.0.0.1` / `localhost`） |
| `trustedHosts` | `[]` | 反向代理场景下的额外 Host 白名单 |
| `mcpToolLoading` | `eager` | MCP 工具加载策略，可改为 `on-demand` |

---

## 本机安全与开发自测

- 主服务只监听 `127.0.0.1`，所有配置和 API Key 都存在本机 `~/.branch-lens`。
- 全窗口工作台通过 DSH 同源路径 `/branch-lens/?host=harness-page` 代理转发，自动拦截路径穿越和未鉴权的 MCP 请求。
- 卸载插件只会撤销 DSH 里的注册，不会强杀后台正在跑的枝镜任务。
- DSH 顶栏全窗口入口与开发历程画布交互参考了开源项目 [dsh-synapse](https://github.com/liangmianya/dsh-synapse)（MIT），特此致谢。

本地跑插件类型检查与单元测试：

```sh
npm --workspace branch-lens-dsh run typecheck
npm --workspace branch-lens-dsh test
```
