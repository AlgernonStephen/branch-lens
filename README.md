# 枝镜 · BranchLens

> 给 AI 结对编程时代准备的本机 Git 分支视觉评审与开发历程工作台。  
> **枝**，用来理清本地每一条分支与演进脉络；**镜**，用来把页面变化、代码差异和改动来由并排照清楚。

<p align="left">
  <a href="https://github.com/Darlinginthe02/branch-lens/releases"><img src="https://img.shields.io/badge/version-v0.3.0-2563eb?style=flat-square" alt="version v0.3.0" /></a>
  <a href="https://github.com/Darlinginthe02/branch-lens/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-10b981?style=flat-square" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20-334155?style=flat-square" alt="Node 20+" />
  <img src="https://img.shields.io/badge/local--first-127.0.0.1-0f172a?style=flat-square" alt="Local First" />
</p>

![枝镜分支图谱](https://github.com/Darlinginthe02/branch-lens/raw/main/docs/images/branch-tree.png)

---

## 为什么要写这个工具？

用 Codex、Claude Code、DeepSeek Harness 写代码久了，我发现一个挺真实的问题：**写代码本身越来越快，但“看懂改了啥”和“记住之前为什么这么改”越来越累。**

- 一个下午让 AI 并行拉出四五个分支试方案，过两小时就彻底忘了哪个分支长什么样；想对比，只能反复 `git checkout`、重启开发服务、切两个浏览器标签页肉眼找茬。
- 碰到纯后端改动或者逻辑重构，页面上根本看不出变化，对着几百行红绿 Diff 还是得自己拼上下文。
- 项目推进一两周后，当初提过的需求、追问的细节散落在 Codex 对话、DSH 会话和一堆 `fix(web): ...` 提交里，回头想复盘“这软件是怎么一步步长成现在这样的”，翻 Git 日志能翻到怀疑人生。

**枝镜（BranchLens）就是顺手把这些烦人的环节收进同一个本机工作台**——不侵入你的业务代码，也不把代码传到第三方服务器，就在你电脑 `127.0.0.1` 跑起来，专门帮你**看清、对比、批注、回溯**。

---

## 工作台里都能干什么？

### 1. 分支图谱：别再对着 `git branch` 盲猜了

打开工作台第一眼就是整个本地仓库的分支拓扑：每条分支改了哪些页面、属于纯前端 / 纯后端 / 全栈、最新一次提交干了什么，一目了然。

- **缩略图与改动页直达**：不用手动找路由，点进改动页直接看效果；
- **一键选中 A / B 两个版本**：点选任意两个分支（包括当前还没提交的工作区），直接进入双预览或红框批注；
- **顺手提醒清理**：已经合入主干、闲置太久的分支会给出清理建议，避免本地分支越攒越乱。

---

### 2. 双预览与红框视觉批注：像给设计师改稿一样给 AI 下单

![枝镜双预览与视觉批注](https://github.com/Darlinginthe02/branch-lens/raw/main/docs/images/visual-review.png)

写前端最怕口头描述“右上角那个按钮间距好像歪了 4 像素”。在枝镜里：

- **两个分支同屏跑起来**：原版和改动版并排实时预览，支持**卷帘对比、像素差异图、按住空格看原版**，还能一键扫一遍多尺寸响应式断点；
- **直接在页面上画红框**：觉得哪块不对劲，框出来写两句大白话，点一下直接交给 Codex（或接入 MCP 的其他 Agent）接着修；
- **多方案横向 PK + 自动验收**：同一处问题可以让 AI 开出不同分支做对比方案，修完自动跑视觉回归，满意后顺手导出一份带视觉证据的 PR 说明草稿。

---

### 3. 代码对比 + AI 大白话讲解：页面没变化，也能一眼看懂

![枝镜代码差异与 AI 对应讲解](https://github.com/Darlinginthe02/branch-lens/raw/main/docs/images/code-diff.png)

如果一个分支只动了接口、数据库或工具函数，或者前端视觉几乎没变化，枝镜会自动把你接到**「AI 通俗总结 / 代码差异」**双视图：

- 左边是精准的逐文件 Split / Unified Diff，右边直接用人话拆解**改前逻辑、改后逻辑、影响范围和审查要点**；
- 支持三种说明来源策略（`agent-first` / `agent-only` / `builtin`）：如果原本写代码的 Agent 已经提交过一手分支说明，优先展示原开发者的交代；没提交时，再由你配好的模型或本机只读 Codex 补上解读。

---

### 4. 60fps 开发历程画布：把提交和对话，拼成一张人能看懂的演进图

这是 `v0.3.0` 花了最多心思打磨的部分。很多时候我们想看的不是冰冷的 commit hash，而是**“这个项目经历过哪些阶段、每次改动是因为什么需求”**。

![枝镜开发历程泳道图](https://github.com/Darlinginthe02/branch-lens/raw/main/docs/images/chronicle-graph.png)

![枝镜暗色玻璃开发历程画布与快速定位](https://github.com/Darlinginthe02/branch-lens/raw/main/docs/images/chronicle-canvas-dark.png)

- **三种粒度随时切换**：
  - **按分支（默认）**：聚焦主干里程碑和各条功能/任务分支，视野最干净；
  - **按对话需求**：自动只读聚合你本机关联该仓库的 **DeepSeek Harness 会话、Codex 会话、枝镜任务和历史 Git 归纳**，一轮真实对话就是一张演进卡；
  - **完整提交**：细看主干每一步，常规提交默认折叠为简洁胶囊，点一下就能原位展开。
- **彻底说人话**：配置好 AI 后，三种视图都会在后台为节点润色出通俗中文标题和一两句大白话摘要（告别满屏 `perf(tree): ...` 和 `原始需求尚未记录`），首屏秒开不白屏，历史节点本地缓存不重复花 Token；点开抽屉照样保留原始标题和精确 Git SHA 供查证。
- **像用设计工具一样顺手**：60fps 丝滑平移缩放、按 `/` 搜索标题 / 分支 / SHA 秒定位、点 `?` 随时查快捷键、点开右侧抽屉时画布自动左移避让不盖住选中卡片；在抽屉里划选任意一句话，还能直接带入新任务继续迭代。

---

## 三种打开方式，按习惯挑一个

不管你是终端重度用户、DeepSeek Harness 用户，还是喜欢点图标开软件，背后跑的都是同一套本机引擎，数据目录互通：

| 形态 | 适合谁 | 怎么启动 |
| --- | --- | --- |
| **浏览器工作台（CLI）** | 日常待在终端里，想随时在任意仓库拉起 | 在 Git 仓库里直接跑 `npx branch-lens` |
| **DeepSeek Harness 插件** | 平时在 DSH 里写代码，不想来回切窗口 | 安装 [`branch-lens-dsh`](https://github.com/Darlinginthe02/branch-lens/tree/main/packages/dsh-plugin#readme)，在 DSH 顶栏一键展开全窗口枝镜 |
| **Electron 桌面客户端** | 不想总挂着命令行窗口，想当独立桌面软件用 | 去 [Releases](https://github.com/Darlinginthe02/branch-lens/releases) 下载，或看[桌面端指南](https://github.com/Darlinginthe02/branch-lens/tree/main/packages/desktop#readme)本地打包 |

### 终端 10 秒上手

确保电脑装有 **Node.js 20+** 和 **Git**，切到你要看的项目目录：

```bash
npx branch-lens
```

默认从 `127.0.0.1:4950` 起服务并自动帮你打开浏览器。如果你已经开着一个枝镜实例，再对别的仓库运行 `npx branch-lens /path/to/another-repo`，它会自动连上同一个实例并切过去，不会傻傻开一堆端口。

常用命令：

```bash
npx branch-lens /path/to/repo --port 4950 --no-open   # 指定仓库和端口，不自动弹窗
npx branch-lens doctor                                # 一键体检 Node / Git / Chrome / Codex / AI 配置
npm i -g branch-lens && branch-lens                   # 常用可以直接全局装
```

### 在 DeepSeek Harness 里用（双样式顶栏入口）

装好 [`branch-lens-dsh`](https://github.com/Darlinginthe02/branch-lens/tree/main/packages/dsh-plugin#readme) 后，不用敲任何命令，DSH 顶栏就会长出枝镜入口（也支持 `Alt+Shift+B` 随时切换，和 `dsh-synapse` 同屏共存、自动避让且切换互斥）。

顶栏入口提供两套外观，**右键点击入口**或在枝镜「设置 → 本机环境」里可以随时秒切：
- **极简单键（默认）**：聊天时只显示一枚清爽的 `打开枝镜 ⌥⇧B`，展开工作台后翻转为 `← 返回对话`，和 Synapse 并排不再重复出现两个黑色「对话」按钮；
- **内凹白键（含分支角标）**：浅灰内凹槽配立体白键，直接在顶栏实时显示当前仓库的活跃分支数。

对话里还顺带送了 4 个快捷命令（`/bl-open`、`/bl-compare`、`/bl-diff`、`/bl-chronicle`）和 9 个 MCP 工具，详见 [DSH 插件说明](https://github.com/Darlinginthe02/branch-lens/tree/main/packages/dsh-plugin#readme)。

---

## 接入你常用的 AI 编程助手（MCP）

如果你平时用 Codex、Claude Code 或 Cursor 干活，可以让它们直接连上本机枝镜，读你的红框批注、自己截图自查，干完活顺手把改动说明交回工作台。

先保证枝镜主服务在运行，再按你的工具执行对应接入（如果自定义了 `BRANCH_LENS_HOME`，两端保持一致即可）：

<details>
<summary><b>Codex / Claude Code / Cursor 接入配置（点此展开）</b></summary>

#### Codex
枝镜内部派发的 Codex 任务默认自带枝镜 MCP。如果你想在自己的 Codex CLI 会话里也连上：
```bash
codex mcp add branch-lens -- npx -y branch-lens mcp
```

#### Claude Code
```bash
claude mcp add branch-lens -- npx -y branch-lens mcp
```

#### Cursor
合并到项目的 `.cursor/mcp.json`：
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

接入后共有 **9 个 MCP 工具**可用：
- 读任务与批注：`list_tasks`、`get_task`、`get_annotation`
- 视觉自查：`capture_preview`、`compare_visual`
- 上报进度：`report_progress`、`complete_task`
- 沉淀交付说明：`submit_branch_report`、`submit_project_chronicle`

</details>

### 一个挺好用的小技巧：在 `AGENTS.md` 里定条规矩

与其事后让别的模型猜 Diff，不如让真正写代码的 Agent 干完活顺手留一张人话说明。你可以在项目的 `AGENTS.md` 里加一句：

> 完成功能或修复后，用简体中文记录本次目标、主要改动、验证结果和未决问题，并对应到当前分支和提交；阶段性里程碑交付时，可同步提交项目开发历程。

Agent（或你自己）随时可以用 CLI 提交：

```bash
npx branch-lens report submit --file ./branch-report.md --ref feature/review
npx branch-lens chronicle submit --file ./chronicle.md --format md
```

---

## 进阶集成（可选）

<details>
<summary><b>Vite 源码定位插件 & Node.js 编程启动 API（点此展开）</b></summary>

### 1. Vite JSX/TSX 源码定位插件
在业务项目安装 `npm i -D branch-lens typescript`，加入 `vite.config.ts` 后，页面上点选任何元素都能精准指回对应的源码文件与行列号：

```ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import branchLensSourcePlugin from 'branch-lens/vite';

export default defineConfig({
  plugins: [branchLensSourcePlugin(), react()],
});
```

### 2. 编程方式连接或启动单实例服务
```ts
import { connectOrStart, IncompatibleRuntimeError } from 'branch-lens/launcher';

try {
  const instance = await connectOrStart({
    repo: process.cwd(),
    host: 'desktop',
    open: false,
  });
  console.log(instance.url, instance.health.version);
  // 宿主退出且持有 stop 时：await instance.stop?.();
} catch (error) {
  if (error instanceof IncompatibleRuntimeError) console.error(error.message);
  else throw error;
}
```

可通过 `GET /api/health` 查看版本、PID、端口与协议层级，通过 `GET /api/doctor` 获取结构化环境自检结果。

</details>

---

## 隐私、边界与坦诚 Q&A

- **我的代码和 API Key 安全吗？**  
  安全。枝镜主服务**只监听 `127.0.0.1`**，没有云端后端。你的配置、API Key、预览缓存和任务记录全部只存在你电脑自己的 `~/.branch-lens` 目录（私有文件权限，可用 `BRANCH_LENS_HOME` 修改位置），**绝对不会写进 Git 仓库**。只有当你主动配置外部 AI API 或启用本机 Codex 解读时，对应改动上下文才会发给你选定的模型服务。
- **没装 Chrome 能用吗？**  
  能用大部分功能：分支图谱、代码差异、AI 解读、开发历程和实时双预览都正常；只有自动截图和红框像素比对需要本机 Chrome / Chromium（可用 `BRANCH_LENS_CHROME_PATH` 指定路径）。
- **没有 AI API Key 能用吗？**  
  可以。不填 Key 照样能看图谱、做视觉对比和本地清洗版开发历程；如果电脑上装了 Codex，也可以在设置里直接切到本机只读 Codex 做解读。
- **项目没用 TypeScript 怎么办？**  
  完全不影响。目录约定、基础模块依赖和静态 HTML 页面照样能识别；装有 TypeScript 时 AST 路由分析和可选的 Vite 源码定位会更精准。
- **为什么双预览有时候起不来？**  
  双预览本质上是帮你在独立 worktree 里拉起业务项目自己的 dev server，所以需要该项目本身的依赖和运行环境在本机是能跑通的。

---

## 开源与致谢

- 许可协议：[MIT License](https://github.com/Darlinginthe02/branch-lens/blob/main/LICENSE)
- 更新记录：[CHANGELOG.md](https://github.com/Darlinginthe02/branch-lens/blob/main/CHANGELOG.md)
- 问题与想法：欢迎直接在 [GitHub Issues](https://github.com/Darlinginthe02/branch-lens/issues) 提 Bug 或聊聊你的工作流需求
- 致谢：开发历程画布的空间虚拟化与 DSH 顶栏双插件共存设计，从 MIT 开源项目 `dsh-synapse` 中获得了不少启发，特此致谢。

---

## English Summary

**BranchLens (枝镜)** is a local-first Git branch visual review and development chronicle workbench built for AI-assisted coding workflows. When coding agents spin up multiple branches in an afternoon, BranchLens helps you see what changed, inspect live side-by-side previews, draw visual review annotations, hand fixes back to Codex / Claude Code / Cursor via MCP, and trace project evolution on a 60fps canvas—grouped by **branch**, **conversation requirement** (aggregating local DSH/Codex sessions, tasks, and Git history), or **commit**, with plain-language AI summaries.

Run `npx branch-lens` in any Git repo (Node.js 20+), install `branch-lens-dsh` inside DeepSeek Harness, or use the Electron desktop client. Everything binds strictly to `127.0.0.1` and stores your keys privately under `~/.branch-lens`.
