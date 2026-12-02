# BranchLens（枝镜）

一个跑在本地的 Git 分支对比、页面实时预览、AI 批注协同和项目开发历程工作台。

平时用 Codex、Claude Code 或 DeepSeek Harness 写代码，写得越快，后面审查和回溯就越容易乱。枝镜把分支拓扑图、多模式页面实时对比、响应式断点矩阵、红框像素批注、Codex 方案审批与多方案竞速、后端代码 AI 解读，以及可按分支或对话回看的项目开发历程画布，全部收进了同一个本地页面里。

<p align="left">
  <a href="https://github.com/AlgernonStephen/branch-lens/releases"><img src="https://img.shields.io/badge/version-v0.6.3-2563eb?style=flat-square" alt="version v0.6.3" /></a>
  <a href="https://github.com/AlgernonStephen/branch-lens/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-10b981?style=flat-square" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20-334155?style=flat-square" alt="Node 20+" />
  <img src="https://img.shields.io/badge/local-127.0.0.1-0f172a?style=flat-square" alt="127.0.0.1" />
</p>

![分支拓扑视图](https://github.com/AlgernonStephen/branch-lens/raw/main/docs/images/branch-tree.png)

---

## 为什么做这个？

现在用 AI 写代码很快，经常一个下午就拉出四五个分支试不同方案。但写得越快，后面几件事就越让人头疼：

1. **分支一多，根本记不清谁改了哪**。过两个小时回来，光看 `feat/ui-v2`、`fix/layout-bug` 这种分支名完全想不起画面，只能一个个 `git checkout`、重启开发服务、切两个浏览器窗口来回看。
2. **改界面时，打字跟 AI 形容位置太费劲**。“把右上角第二个卡片里的按钮往左挪一点”，写三行字不如直接在页面上点选元素或者画个红框。
3. **只改后端逻辑时，光啃红绿 Diff 很费脑子**。动了十几个接口或工具文件，得从头把改前改后的逻辑关系重新拼一遍。
4. **过两周回头看，不知道项目是怎么一步步长成现在这样的**。当初提的需求散落在 DeepSeek Harness、Codex 对话记录和一堆零碎的 Git 提交里，想复盘整个演进脉络非常吃力。

枝镜只监听本机 `127.0.0.1`，不侵入业务代码，也不把你的仓库传到任何云端后台，专门解决上面这些日常评审与协作里的麻烦。

---

## 功能总览

| 模块 | 能帮你解决什么 |
| --- | --- |
| 分支树 | 全局拓扑、未提交工作区直比、前后端改动分类、页面缩略图、批量 AI 分支总结、关联任务时间线、安全删分支与过期分支清理 |
| 实时对比 | 独立 worktree 并排拉起两个分支、五种页面对照模式、全仓页面目录与改动页直达、Mock 免登与一键测试登录、页面元素点选、响应式多尺寸矩阵 |
| 红框批注 | 自动像素比对并标出红框编号、变化占比统计、手动框选补充、一键生成带视觉证据的 PR 描述草稿 |
| 代码差异与解读 | 纯后端或视觉无变化时自动承接、AI 通俗总结与逐文件 Split/Unified Diff 双视角、右侧逐文件逻辑拆解、优先读原开发 Agent 提交的说明 |
| 多 Agent 任务协同 | 原生支持 **Codex CLI、Antigravity CLI（`agy`）、Gemini CLI、OpenCode CLI、Claude Code** 五大官方编程助手派单与跨 Agent 多方案赛马，只读方案审批、隔离 worktree 显式写授权、自动视觉回归验收与多轮追问（纯 `shell: false` 调用官方 CLI，零 OAuth 凭证读取） |
| 开发历程 | 泳道画布与纵向编年双视图、按分支 / 按对话需求 / 完整提交三种粒度、后台 AI 润色人话标题与摘要、抽屉自动避让、快速搜索定位、选字引用继续发起任务、导出 Markdown |
| 多端形态与定制 | 命令行浏览器版、DeepSeek Harness 原生全窗口插件（双样式顶栏入口）、macOS 原生超轻桌面壳（~12 MB DMG · 本机 Chrome 内核 · 支持应用内远程一键更新）、4 套内置外观主题、实时运行日志面板 |

---

## 详细功能介绍

### 1. 分支树：一眼看清仓库里所有的线

打开工作台第一屏就是本地仓库的完整分支拓扑，不只列出本地分支，还会把你当前还没 `git commit` 的本地工作区改动也当成一个实时节点挂在树上，随时可以和主干或历史分支做对比。

- **一眼看懂每条分支改了什么**：自动识别并标注纯前端、纯后端、全栈或工程配置改动，卡片内直接挂着对应页面的缩略图和最新提交摘要；你可以一键「AI 分析全部分支」，也可以打开「新分支自动分析」，让后台自动给新切出的分支补上中文解读。
- **任意选两条进入对比**：在卡片上点选 A（原版）和 B（对比版），底部悬浮条立刻亮起，一键进入实时对比或红框批注；顶栏支持按分支名或提交信息快速过滤。
- **卡片内嵌任务时间线**：如果在某条分支上跑过 Codex 修改任务，卡片下面会直接展开这条分支的任务轨迹（创建 → 方案 → 执行 → 验收 → 采纳/拒收），点一下直达详情。
- **安全清理本地分支**：提供「分支清理建议」弹窗列出已合并或长期未动的分支；删除前会自动做安全预检，检查是否存在未合并提交、关联 worktree 或正在执行的任务，避免误删。

---

### 2. 实时对比：不用来回 `git checkout`，两个版本同屏跑

![左右并排实时页面预览](https://github.com/AlgernonStephen/branch-lens/raw/main/docs/images/live-compare.png)

选好两个分支后，枝镜会在独立 git worktree 池里同时把两边的开发服务器拉起来（自动复用依赖、隔离端口，完全不打扰你当前正在写代码的工作目录）。

- **五种页面对照模式**：支持并排（Split）、卷帘拖杆（Swipe）、实时像素差异（Diff）、透明叠图（Overlay）和单屏独览，浏览时随时按住 `Space` 键就能瞬间闪回原版页面。
- **全仓页面图谱与改动页直达**：通过静态语法树与模块依赖图自动扫描前端项目的所有路由页面，并在顶部路由栏高亮标出「本次改动波及到的页面」，点一下直达，不用手动拼 URL。
- **双保险免登录同步**：评审后台管理系统等需要登录的页面时，内置「Mock 免登」和「一键测试登录 / 登录态同步」，两个对比窗口同步保持登录态，省掉每次反复输账号密码。
- **页面里直接点选元素给 AI**：开启「点选元素」后，可以像 Chrome 开发者工具一样直接在实时页面里点选多个组件收集进底部托盘；如果项目装了可选的 `branch-lens/vite` 插件，点选时会自动附带精确的 `.tsx / .jsx` 文件路径与行列号，直接塞进 Codex 任务里。
- **响应式断点矩阵**：底部标尺可快速切换满屏 / `1440` / `1280` / `768` / `375` 宽度，也可以切到「响应式矩阵」子视图，把桌面、平板、手机多个尺寸同屏并排截出来，专门抓窄屏换行、按钮挤压和横向溢出问题。

---

### 3. 红框批注与视觉回归：哪里不顺眼，框出来派给 AI

![页面差异红框与视觉批注](https://github.com/AlgernonStephen/branch-lens/raw/main/docs/images/visual-review.png)

切到「红框批注」页，枝镜会自动截取两个分支的同路由画面并做像素聚类比对：

- **自动圈出变动区域**：页面上直接标出 `01`、`02` 等编号红框，右侧面板汇总变动区域数量、视觉变化面积占比和关联源码文件，支持在「红框新版 / 原版 / 卷帘 / 差异图 / 隐藏红框」之间自由切换。
- **勾选或手画红框派单**：可以直接勾选自动识别出的差异区域，也可以拿鼠标在页面任意位置手动拉框，写几句修改意见一键转成 Codex 任务。
- **一键生成 PR 描述**：点击右上角「生成 PR 描述」，自动把改动摘要、受影响路由和视觉比对结果整理成可直接贴进 GitHub PR 的 Markdown 草稿。

---

### 4. 多 Agent 任务协同、跨 Agent 赛马与自动验收

![多 Agent 任务方案确认与自动视觉验收](https://github.com/AlgernonStephen/branch-lens/raw/main/docs/images/codex-task-plan.png)

无论是从页面点选元素、红框批注，还是从分支树或开发历程节点发起任务，枝镜都把整个 AI 改代码流程做成了透明可控、合规优先的多 Agent 工作流：

- **五大官方编程助手自由切换**：统一接入 **Codex CLI**、**Antigravity CLI（`agy`）**、**Gemini CLI**、**OpenCode CLI** 与 **Claude Code**，全部仅以 `shell: false` 参数数组调用本机未修改官方 CLI，不读取任何 OAuth Token / Cookie / Keychain，不在主工作区直改代码，事件日志落盘自动脱敏；非 Codex 写任务需在「设置 → 编程助手」显式开启隔离 `bl/task-*` worktree 写入授权（Claude Code 另附 `ANTHROPIC_API_KEY` 按量计费合规建议）。
- **先看方案再动手**：任务创建后先进入只读分析阶段（结束后强校验 worktree 无任何脏改），在右侧任务抽屉里给出分步修改计划、计划改动文件清单、潜在风险以及待你确认的澄清问题；你可以先回答问题、手动编辑修改计划或打回重写，点「确认执行」后它才会真正写代码。
- **跨 Agent 多方案赛马（Race Mode）**：对拿不准的交互或视觉改法，可以基于同一个需求同时跑多条候选方案分支，甚至让方案 A / B / C 分别由不同 Agent（如 Codex vs OpenCode vs Claude Code）并行实现，改完在对比条里直接横向 PK 效果，挑最顺眼的一版一键 squash 采纳，其余分支顺手清理。
- **会话续接与自动视觉回归验收**：支持按对应官方 CLI 能力续接/分叉会话（Codex 任务同步可见于 Codex Desktop），代码写完后自动重跑预览并截图验收（同时检查是否误伤其他关联页面）；觉得还有小瑕疵，直接在当前任务里发追问（Follow-up）继续微调，直到满意再点采纳。

---

### 5. 代码对比与 AI 解读：页面没变化，也能一眼看懂改了啥

![代码差异与右侧 AI 对应讲解](https://github.com/AlgernonStephen/branch-lens/raw/main/docs/images/code-diff.png)

碰到纯后端分支，或者前端页面肉眼看不出视觉差异的改动，工作台会自动切到「代码对比 + AI 讲解」视图：

- **AI 通俗总结与代码差异双视图**：默认可以先看「AI 通俗总结」快速掌握这次改动的业务目标和核心变化，需要细审时切到「代码差异」，左侧看按前/后端/配置分组的文件树与 Split / Unified Diff，右侧针对当前选中的文件逐个讲清「改前逻辑、现处理逻辑、影响面和审查要点」。
- **优先信任原开发 Agent 的交代**：设置里提供三种解读来源策略——优先展示原写代码的 Agent 通过 MCP/CLI 提交的一手说明（默认），或者完全不调外部 API 仅看原 Agent 与本地静态分析，也可以强制由你配置的大模型或本机只读 Codex 重新解读。

---

### 6. 开发历程画布：按分支、按每一轮对话回看项目演进

![开发历程画布 · 按分支视图与详情抽屉](https://github.com/AlgernonStephen/branch-lens/raw/main/docs/images/chronicle-branch-light.png)

项目迭代久了，翻 `git log` 很难还原来龙去脉。「开发历程」把分散的 Git 拓扑、AI 对话和任务交付铺在一张可自由平移缩放的画布上（画布交互、视口虚拟化以及抽屉避让等体验参考了开源项目 [dsh-synapse](https://github.com/liangmianya/dsh-synapse) 的「会话地图」设计），同时也提供适合汇报阅读的「纵向编年」视图。

- **三种粒度随时切换**：
  - **按分支**（默认）：只保留主干上的关键分叉/合并里程碑和各条功能分支，一眼看懂大块能力是怎么演进和汇合的。
  - **按对话需求**：纯本地只读统一聚合你电脑上关联该仓库的 **9 大主流 AI 编程工具**对话记录（**Codex、DeepSeek Harness、Claude Code、Antigravity、Gemini CLI、Cursor、T3 Code、OpenCode、Orca**）与枝镜任务记录（早期没会话记录的部分自动按 Git 历史归并），不读任何账号凭证/Token、不联网，支持在「设置 → 本机环境」按来源独立启停与查看本机探测状态，把每一轮真实对话需求、执行轨迹与落地分支连成时间线。
  - **完整提交**：细看主干上的每一步提交，中间平淡的连续提交默认收进 `··· N 个提交` 的小胶囊里，点一下原位展开。

![开发历程画布 · 按对话需求演进视图](https://github.com/AlgernonStephen/branch-lens/raw/main/docs/images/chronicle-requirement.png)

- **节点全量人话化 + 本地增量缓存**：没人想在画布上看满屏 `perf(tree): ...` 代码腔。配置好 AI 后，三种视图都会在后台异步把节点润色成通俗中文标题和简明改动说明（首屏秒开不阻塞，已润色节点按语义指纹持久化缓存在本地，后续只对新增节点调 AI）；点开抽屉依然保留原始标题与精确 Git SHA 供查证。
- **像用设计工具一样顺手**：
  - 点开右侧详情抽屉时，如果抽屉会盖住当前选中的卡片，画布会自动往左做最小平移把卡片完整露出来（关抽屉若未手动拖画布则平滑复原）。
  - 顶栏按 `/` 可直接搜标题、原始提交、分支名、短 SHA 或需求号，回车自动展开折叠祖先并跳到目标节点，`Esc` 复原原视角；右下角点 `?` 随时查看全部快捷键。
  - 支持按阶段、来源、状态、前后端类型四维筛选；任意父节点可一键「聚焦子树」或「收起后代分支」；支持拖拽卡片微调排版并记住位置，也可以随时在「更多」里一键自动整理、复制或导出整份 Markdown 开发历程报告。
  - **划选文字直接派新任务**：在详情抽屉里用鼠标选中任意一段描述，会弹出浮动条和可自定义的快捷补充词条，一键带着该节点的 `ref / SHA` 上下文发起继续迭代或从该历史节点 Fork 新分支。

---

### 7. 外观定制、多仓切换与运行日志

- **四套内置视觉主题**：右上角调色板一键切换「浅色玻璃」「深色玻璃」「浅色图纸」「深色图纸」，兼顾柔和通透和高密度瑞士工程图纸风格。
- **多仓库秒切与实时日志**：顶栏下拉随时切换本机不同 Git 仓库，全页面状态与开发历程即时刷新不串仓；右上角「日志」面板实时输出预览服务启动、Git 操作与任务执行过程，排查报错不用切回终端翻滚屏。
- **灵活的 AI 与模型配置**：支持 OpenAI 兼容接口、Anthropic、Gemini 等常见模型预设，也可以直接选用本机已登录的 Codex 只读 Agent 做分支与历程解读，不强制额外购买 API Key。

---

## 怎么安装和使用？

枝镜提供三种形态，底层共享同一个本机单实例服务和 `~/.branch-lens` 数据目录，随时可以混着用。

### 方式一：终端命令行（最直接）

电脑上有 Node.js 20+ 和 Git 即可。进入任意 Git 项目目录运行：

```bash
npx branch-lens
```

默认会在 `http://127.0.0.1:4950` 启动并自动打开浏览器。如果后台已经开着枝镜，你在另一个仓库运行 `npx branch-lens /path/to/other-repo`，它会直接连上已有服务并切换过去，不会重复占端口。

日常用得多可以全局安装：

```bash
npm i -g branch-lens
branch-lens                  # 在当前仓库启动
branch-lens doctor           # 7 项本机环境体检（Node / Git / Chrome / Codex / AI 等）
branch-lens --help           # 查看全部启动参数与子命令
```

![欢迎与本机环境自检页面](https://github.com/AlgernonStephen/branch-lens/raw/main/docs/images/welcome-doctor.png)

---

### 方式二：作为 DeepSeek Harness 插件使用

如果你平时主要在 DeepSeek Harness（DSH）里写代码，可以安装 `branch-lens-dsh` 插件，直接在 DSH 窗口里展开全屏枝镜工作台：

```bash
dsh plugin --profile web add branch-lens-dsh
dsh --profile web
```

![DeepSeek Harness 顶栏双样式入口与设置面板](https://github.com/AlgernonStephen/branch-lens/raw/main/docs/images/dsh-plugin-workbench.png)

装好重开 DSH，窗口顶部会出现枝镜入口（快捷键 `Alt+Shift+B`）。入口准备了两种外观，直接在上面点右键，或者在枝镜「设置 → 本机环境」里点选就能实时切换：

- **极简单键**（默认）：聊天时只显示一枚「打开枝镜 `⌥⇧B`」，点开后变成「`←` 返回对话」。如果你同时装了 `dsh-synapse`，两边排在一起不会出现两个重复的黑色「对话」按钮。
- **内凹白键**（含分支角标）：浅灰底槽配白色按键，右边会实时显示当前仓库有几个分支。

入口按住就能拖走，双击复位；和 `dsh-synapse` 同时装时会自动避让位置，切换时也会自动收起另一方的页面；在 DSH 里切换不同工作区时，枝镜还会自动同步切换到对应的 Git 仓库。聊天框里也支持 `/bl-open`、`/bl-compare`、`/bl-diff`、`/bl-chronicle` 四个快捷命令，完整说明见 [packages/dsh-plugin 文档](https://github.com/AlgernonStephen/branch-lens/tree/main/packages/dsh-plugin#readme)。

---

### 方式三：macOS 原生 Chrome 轻壳桌面客户端（约 12 MB）

不想常驻终端窗口的话，可以在 [GitHub Releases](https://github.com/AlgernonStephen/branch-lens/releases) 下载原生 Swift 6 超轻桌面客户端 `BranchLens-0.6.3-arm64.dmg`（Apple Silicon，安装包约 **12 MB**、解压仅约 **29 MB**，体积较旧版 Electron 瘦身超 **90%**），或者按 [packages/desktop 说明](https://github.com/AlgernonStephen/branch-lens/tree/main/packages/desktop#readme) 本地构建打包。

- **复用本机 Chrome 与 Node.js 20+**：以 Chrome（兼容 Chrome Canary / Edge / Brave / Arc）独立应用窗口运行，配合原生 macOS 菜单栏常驻托盘、原生文件夹选择器和「打开数据目录」，告别冗余内嵌浏览器与高 GPU 占用；未检测到 Chromium 浏览器时自动降级打开系统默认浏览器，开箱引导第一步也会直观提示并附下载与安装指引。
- **应用内一键远程更新**：支持启动静默检查新版本与「设置 → 关于」一键下载更新，严格校验 SHA-256 与应用签名身份、原子目录互换并支持失败自动回滚。

---

## 接入 Codex / Claude Code / Cursor（MCP）

枝镜内置了 MCP Server（`branch-lens mcp`）。把它加进你的 AI 编程工具后，AI 就能直接读取你在页面上画的红框批注、自己调截图接口做视觉自查，并在干完活后把分支说明和开发历程写回工作台。

<details>
<summary><b>查看 Codex / Claude Code / Cursor 接入命令、9 个 MCP 工具与 AGENTS.md 约定</b></summary>

#### 1. 接入命令
先确保枝镜主服务在运行（若自定义了 `BRANCH_LENS_HOME`，两端保持一致）：

```bash
# Codex CLI（枝镜内部派发的 Codex 任务已自动挂载，无需手动加）
codex mcp add branch-lens -- npx -y branch-lens mcp

# Claude Code
claude mcp add branch-lens -- npx -y branch-lens mcp
```

Cursor 写入项目的 `.cursor/mcp.json`：
```json
{
  "mcpServers": {
    "branch-lens": {
      "command": "npx",
      "args": ["-y", "branch-lens", "mcp"]
    }
  }
}
```

#### 2. 提供的 9 个 MCP 工具
- 读取任务与批注：`list_tasks`、`get_task`、`get_annotation`
- 视觉自查：`capture_preview`、`compare_visual`
- 上报进度与交付：`report_progress`、`complete_task`
- 沉淀分支说明与开发历程：`submit_branch_report`、`submit_project_chronicle`

#### 3. 在 `AGENTS.md` 里让干活的 Agent 顺手交份说明
与其事后让别的模型对着 Diff 猜意图，不如在项目的 `AGENTS.md` 里加一句约定，让写代码的 Agent 收工时自己留一份说明：

> 完成功能或修复后，用简体中文记录本次目标、主要改动、验证结果和未决问题，并对应到当前分支与提交；里程碑完成时可同步提交项目开发历程。

用命令行也可以直接提交（同时支持 `--stdin`，也支持在仓库里放只读 `.branch-lens/chronicle.md`）：
```bash
npx branch-lens report submit --file ./branch-report.md --ref feature/review
npx branch-lens chronicle submit --file ./chronicle.md --format md
```

</details>

<details>
<summary><b>可选进阶：Vite 源码定位插件 & Node.js 编程启动接口</b></summary>

#### Vite 源码定位插件
在业务项目安装 `npm i -D branch-lens typescript`，把插件加入 `vite.config.ts`，在预览页面里点选任意元素就能直接指回对应的 `.tsx / .jsx` 文件路径、行号和列号：

```ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import branchLensSourcePlugin from 'branch-lens/vite';

export default defineConfig({
  plugins: [branchLensSourcePlugin(), react()],
});
```

#### 用代码启动或复用本机单实例服务
```ts
import { connectOrStart, IncompatibleRuntimeError } from 'branch-lens/launcher';

try {
  const instance = await connectOrStart({
    repo: process.cwd(),
    host: 'desktop',
    open: false,
  });
  console.log(instance.url, instance.health.version);
} catch (error) {
  if (error instanceof IncompatibleRuntimeError) console.error(error.message);
  else throw error;
}
```

服务提供 `GET /api/health` 查看运行版本、PID 与端口，提供 `GET /api/doctor` 返回环境体检结果。

</details>

---

## 几个常见问题

#### 我的代码和 API Key 会写进仓库或传到外网吗？
不会。枝镜主服务只绑 `127.0.0.1`，你的 API Key 和所有缓存都只存在你自己电脑的 `~/.branch-lens` 目录里（仅当前系统用户可读），绝对不会写进你的项目仓库。只有当你主动开启 AI 解读或派发 Codex 任务时，相关的改动片段才会发给你自己配好的模型接口。

#### 电脑上没装 Chrome 能用吗？
大部分功能都能用：分支树、代码 Diff、AI 解读、开发历程画布和左右实时预览都不依赖 Chrome。只有「macOS 原生轻壳独立应用窗口」「自动后台截图」「响应式矩阵批量截屏」和「红框像素差异比对」需要本机有 Chrome / Chrome Canary / Edge / Brave / Arc 或 Chromium（桌面轻壳未检测到时会自动降级到系统默认浏览器，也可通过 `BRANCH_LENS_CHROME_PATH` 指定路径）。

#### 不配 AI API Key 能用吗？
能用。不填 Key 也能看分支图谱、并排跑预览、看代码 Diff 和本地整理的开发历程；如果你电脑上已经装了并登录过 Codex，也可以在设置里直接选本地只读 Codex 来做解读，不用另外掏 API Key。

#### 业务项目没用 TypeScript 怎么办？
完全不影响。基础模块依赖、目录约定和静态 HTML 页面照样能识别；装有 TypeScript 时，AST 路由分析和可选的 Vite 源码定位插件会更精准。

---

## 许可与致谢

本项目基于 [MIT License](https://github.com/AlgernonStephen/branch-lens/blob/main/LICENSE) 开源，版本更新记录见 [CHANGELOG.md](https://github.com/AlgernonStephen/branch-lens/blob/main/CHANGELOG.md)。用着遇到 Bug 或者有想加的顺手小功能，欢迎直接提 [Issue](https://github.com/AlgernonStephen/branch-lens/issues)。

「开发历程」画布的交互形态、空间索引与视口虚拟化、以及 DeepSeek Harness 顶栏入口与双插件共存避让机制，参考了同样基于 MIT 协议开源的 [dsh-synapse](https://github.com/liangmianya/dsh-synapse)，特此致谢。

---

## English Overview

BranchLens is a local-first Git branch review, side-by-side live preview, visual annotation, Codex task workflow, and interactive development chronicle workbench for AI-assisted coding. It brings together branch topology with safe cleanup, 5 live comparison modes (split, swipe, diff, overlay, single), full-repo route discovery, mock/synced login helpers, live DOM element picking, responsive breakpoint matrices, red-box visual diffing with PR draft export, Codex plan approval / fork-resume session binding / multi-branch race comparison, plain-language backend diff explanations, and an interactive chronicle canvas grouped by branch, conversation requirement, or commit. Run `npx branch-lens` (Node.js 20+), install `branch-lens-dsh` inside DeepSeek Harness, or launch the ~12 MB macOS native Swift 6 Chrome light-shell desktop app with built-in SHA-256 verified auto-update—all strictly bound to `127.0.0.1` with private config under `~/.branch-lens`.
