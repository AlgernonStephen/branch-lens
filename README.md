# BranchLens（枝镜）

在同一个工作台查看 Git 分支、并排预览页面、核对代码和视觉差异，并把批注交给 Codex 或其他支持 MCP 的开发助手。

![枝镜分支图谱](https://github.com/Darlinginthe02/branch-lens/raw/main/docs/images/branch-tree.png)
![枝镜双预览与视觉批注](https://github.com/Darlinginthe02/branch-lens/raw/main/docs/images/visual-review.png)

## 安装与启动

| 形态 | 启动方式 |
| --- | --- |
| 浏览器工作台 | 在 Git 仓库中运行 `npx branch-lens`。 |
| DeepSeek Harness 插件 | 安装 [`branch-lens-dsh`](https://github.com/Darlinginthe02/branch-lens/tree/main/packages/dsh-plugin#readme)，在 DSH 顶部打开枝镜全窗口工作台。 |
| Electron 桌面客户端 | 在 [GitHub Releases](https://github.com/Darlinginthe02/branch-lens/releases) 查找安装包，或按[桌面端指南](https://github.com/Darlinginthe02/branch-lens/tree/main/packages/desktop#readme)从源码构建。 |

### 终端快速开始

在装有 Node.js 20 或更新版本及 Git 的终端中，进入要评审的仓库并运行：

```bash
npx branch-lens
```

也可以指定仓库路径。默认从本机端口 4950 开始查找可用端口，成功启动时会打印访问地址并打开浏览器。同一数据目录已有兼容服务时，命令会连接该服务，指定仓库时会切换到该仓库。

```bash
npx branch-lens /path/to/repo --port 4950 --no-open
npx branch-lens doctor
npx branch-lens --help
```

执行环境自检可查看 Node.js、Git、包管理器、Chrome、Codex、AI 配置和仓库状态。经常使用时可执行 `npm i -g branch-lens`，随后直接运行 `branch-lens`。

## 工作台里可以做什么

- **分支图谱与代码差异** · 查看本地分支、提交和变更文件。按改动页直达对应预览，纯后端改动可以直接查看逐文件差异和解读。
- **双预览与视觉评审** · 并排运行两个分支，在页面中点选元素、对比像素、检查响应式断点，并导出带视觉证据的 PR 草稿。
- **Codex 任务** · 从批注创建任务，审核计划，追踪执行与视觉验收，也可以为同一目标比较多个方案。
- **开发历程** · 在可平移和缩放的画布上串联 Git 提交、枝镜任务和交付说明，支持「按分支」「按对话需求」「完整提交」三种视图。配置 AI 后，三种视图都能在后台生成通俗中文标题和摘要，原始记录可在详情抽屉追溯。抽屉打开时画布会自动避让，按 `/` 可搜索定位节点，点击 `?` 可查看画布快捷键。

在 [更新日志](https://github.com/Darlinginthe02/branch-lens/blob/main/CHANGELOG.md) 查看版本变化，在 [GitHub Issues](https://github.com/Darlinginthe02/branch-lens/issues) 反馈问题。

## 连接开发助手

先启动枝镜主服务，再使用 `branch-lens mcp` 通过 stdio 接入。若使用自定义 `BRANCH_LENS_HOME`，主服务与 MCP 客户端应使用同一个值。

### Codex

枝镜界面启动的 Codex 任务默认带有枝镜 MCP。要在自己的 Codex CLI 会话中接入，可以执行：

```bash
codex mcp add branch-lens -- npx -y branch-lens mcp
```

### Claude Code

```bash
claude mcp add branch-lens -- npx -y branch-lens mcp
```

### Cursor

将下面的内容合并到项目的 `.cursor/mcp.json`：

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

MCP 提供九个工具。任务与批注读取用 `list_tasks`、`get_task`、`get_annotation`，视觉自查用 `capture_preview`、`compare_visual`，任务进度用 `report_progress`、`complete_task`，交付记录用 `submit_branch_report`、`submit_project_chronicle`。

### 在仓库的 `AGENTS.md` 约定交付说明

可加入下面的约定，让负责实际改动的助手把一手信息交给枝镜：

> 完成任务后，用简体中文记录本次目标、主要改动、验证结果和未决问题。说明应对应当前分支和提交。里程碑交付时，可提交项目历程，注明阶段目标、相关 Git SHA 及产物。

从目标仓库运行以下命令，也可以加 `--repo <仓库路径>`：

```bash
npx branch-lens report submit --file ./branch-report.md --ref feature/review
npx branch-lens chronicle submit --file ./chronicle.md --format md
```

两条命令均支持 `--stdin`。完整字段和参数可用相应子命令的 `--help` 查看。

## 可选的 Vite 源码定位插件

在业务项目中安装 `npm i -D branch-lens typescript`，然后将插件加入 `vite.config.ts`。插件在 Vite 开发服务器中为 JSX 和 TSX 元素附上相对文件路径、行号和列号，方便从页面点选跳到源码。

```ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import branchLensSourcePlugin from 'branch-lens/vite';

export default defineConfig({
  plugins: [branchLensSourcePlugin(), react()],
});
```

## 编程启动

```ts
import { connectOrStart, IncompatibleRuntimeError } from 'branch-lens/launcher';

try {
  const instance = await connectOrStart({
    repo: process.cwd(),
    host: 'desktop',
    open: false,
  });
  console.log(instance.url, instance.health.version);
  // 在宿主关闭且持有 stop 时，调用 await instance.stop?.();
} catch (error) {
  if (error instanceof IncompatibleRuntimeError) console.error(error.message);
  else throw error;
}
```

包根和 `branch-lens/launcher` 提供同一组导出。`connectOrStart` 复用兼容实例，`startBranchLensServer` 用于明确启动自己的实例。启动时可指定 `webRootDir` 和本机 `extraOrigins`，复用时沿用运行中的服务配置。通过 `GET /api/health` 核对服务版本、进程、端口与 `apiLevel`，用 `GET /api/doctor` 获取结构化自检。

## 本地数据与常见问题

- **数据在哪？** 枝镜主服务只监听 `127.0.0.1`。配置、预览缓存、任务和报告写入 `~/.branch-lens`，可用 `BRANCH_LENS_HOME` 指定目录。启用外部 AI 或 Codex 后，相关任务上下文可能由这些服务处理。
- **没有 Chrome 怎么办？** 代码差异、AI 总结、开发历程和实时双预览仍可用。截图和视觉批注需要 Chrome、Chromium 或兼容浏览器，可用 `BRANCH_LENS_CHROME_PATH` 指定可执行文件。
- **没有 AI API Key 怎么办？** 可查看静态图谱和代码差异，也可在设置中选用已配置的 Codex，或稍后添加 API Key。
- **业务项目没有 TypeScript 怎么办？** 基础模块依赖和目录约定、静态 HTML 页面可继续识别。装有 TypeScript 时可获得精确的语法树分析，可选的 JSX/TSX 源码定位插件也需要它。
- **预览能否直接跑起来？** 双预览会启动业务项目自己的开发服务器，需要该项目使用的运行环境、包管理器及依赖。

## English Overview

BranchLens is a local Git branch review workspace for frontend teams. Compare two live previews, inspect code and visual changes, and hand off review notes to Codex or another MCP client. Explore project history by branch, conversation requirement, or commit. Run `npx branch-lens` in a Git repository with Node.js 20+, install `branch-lens-dsh` in DeepSeek Harness, or use the Electron desktop app.
