# BranchLens × Codex：功能扩展与设计方案（讨论稿）

> [!NOTE]
> 依据：已读当前代码（`server/types.ts`、目录结构、提交历史），并确认本机 `codex-cli 0.165.0` 支持的能力：`exec --json`（JSONL 事件流）、`-i` 附图、`-C` 指定工作目录、`-s` 沙箱级别、`--output-schema` 结构化输出、`-o` 输出最终消息、`exec resume` 续接会话。下面方案只用到这些参数。

---

## 一、产品定位升级

现在的 BranchLens：**"看"分支**，即多分支可视化对比 + AI 视觉批注。

接入 Agent 以后，BranchLens 可以升级成 **"视觉驱动的分支工作台"**，形成一个完整闭环：

```mermaid
flowchart LR
    A["看：多分支预览对比"] --> B["圈：视觉批注 / 点选元素"]
    B --> C["派：生成任务交给 Codex"]
    C --> D["做：Codex 在独立 worktree 修改"]
    D --> E["验：自动截图 + 视觉 diff 验收"]
    E -->|通过| F["收：合并回源分支"]
    E -->|不满意| B
    F --> A
```

**核心洞察**：Codex 改完的代码，本身就是一个新分支。BranchLens 最擅长的就是对比分支。所以 **Agent 的产出可以直接以"子分支"的形式出现在分支树上**，用你现有的对比能力去验收。这是别的工具很难复制的地方。

---

## 二、核心设计：任务（AgentTask）

### 2.1 数据模型（加到 `server/types.ts`）

```ts
export type TaskKind = 'visual-fix' | 'code-change' | 'cleanup' | 'review';
export type TaskStatus =
  | 'draft'        // 用户编辑中
  | 'planning'     // Codex 只读出方案（两阶段模式）
  | 'awaiting'     // 方案待用户确认
  | 'running'      // Codex 执行中
  | 'verifying'    // BranchLens 自动截图验收
  | 'done' | 'failed' | 'cancelled' | 'interrupted'
  | 'accepted' | 'rejected';

export interface AgentTask {
  id: string;
  repoHash: string;
  kind: TaskKind;
  title: string;
  instruction: string;          // 用户的自然语言要求
  sourceRef: string;            // 基于哪个分支
  taskBranch: string;           // 例如 bl/task-12-fix-header
  worktreePath: string | null;
  context: TaskContext;         // 见 2.2
  mode: 'plan-first' | 'direct';
  agent: 'codex';               // 预留 'antigravity'
  codexSessionId?: string;      // 用于 resume 追问
  plan?: string;
  resultSummary?: string;
  changedFiles?: ChangedFileStat[];
  verification?: AnnotationResult; // 改后 vs 改前 的视觉 diff
  createdAt: string; updatedAt: string;
}

export interface TaskContext {
  route?: string;
  viewport?: { width: number; height: number };
  regions?: AnnotatedRegion[];     // 复用现有批注结构
  screenshots?: string[];          // 本地图片路径，用 -i 传给 Codex
  pickedElements?: PickedElement[];// 见 3.1 元素点选
  relatedFiles?: string[];
  compareWith?: string;            // "参考 feat-b 的样式"
}
```

`SseEventPayload.type` 新增两种事件：`'task:update' | 'task:log'`，前端直接复用现有的 SSE 通道。

### 2.2 上下文包（Context Bundle）

每个任务在 `BRANCH_LENS_HOME/tasks/<id>/` 下生成：

```
context.md      ← 人类可读的任务说明（指令 + 区域描述 + 相关文件 + 验收标准）
before.png      ← 批注截图（带框）
region-1.png    ← 区域裁剪图
result.json     ← Codex --output-schema 的结构化结果
events.jsonl    ← codex --json 原始事件流（用于回放和排错）
```

**为什么落盘**：Codex 可以直接读取（`-i` 附图 + 读 `context.md`）；任务可以复盘；也方便以后接反重力。

### 2.3 推送：Codex 适配器（方案 C 中的"推"）

```ts
interface AgentAdapter {
  id: 'codex';
  detect(): Promise<{ installed: boolean; version?: string }>;
  run(task: AgentTask, phase: 'plan' | 'execute'): AsyncIterable<AgentEvent>;
  resume(task: AgentTask, followUp: string): AsyncIterable<AgentEvent>;
  cancel(taskId: string): void;
}
```

实际执行时调用的命令：

```bash
# 阶段一：只读出方案
codex exec --json -C <taskWorktree> -s read-only \
  -i before.png -i region-1.png \
  --output-schema plan.schema.json -o plan.json \
  "$(cat context.md) 只输出修改方案，不要改文件"

# 阶段二：用户确认后执行
codex exec resume <sessionId> --json -s workspace-write \
  --output-schema result.schema.json -o result.json \
  "方案已确认，请执行。完成后运行 typecheck。"
```

- `--json` 事件流 → 解析后通过 SSE 推到前端，实时显示 Codex 在读哪个文件、跑什么命令。
- `--output-schema` → 强制 Codex 返回 `{ summary, changedFiles, risks, needsHuman }`，前端不用去解析自由文本。

### 2.4 拉取：MCP Server（方案 C 中的"拉"）

新增 CLI 子命令 `branch-lens mcp`（stdio 模式），配置一次即可：`codex mcp add branch-lens -- branch-lens mcp`。

**关键设计**：MCP 进程**不直接读写存储**，而是通过 HTTP 调用正在运行的 BranchLens 服务。这样数据来源只有一个，前端也能实时收到更新。

| 工具 | 作用 |
|---|---|
| `list_tasks` / `get_task` | 获取任务及完整上下文（含图片） |
| `get_annotation` | 读取某次视觉批注的区域和描述 |
| `capture_preview(ref, route, viewport)` | **让 Codex 自己截图看效果**，这是视觉自检的关键 |
| `compare_visual(baseRef, targetRef, route)` | 让 Codex 自己跑视觉 diff |
| `report_progress` / `complete_task` | 回写进度和结果 |

有了 `capture_preview`，Codex 改完 CSS 可以自己截图确认，不用盲改。这是普通 Codex 用法做不到的。

---

## 三、建议扩展的功能（按价值排序）

### ⭐ 3.1 元素点选 → 精确定位源码
在预览里直接点一个元素，自动拿到：CSS 选择器、计算样式、DOM 路径，以及**对应的源码文件和行号**。
- 实现方式：在预览的 worktree 里通过现有的 proxy 注入脚本；源码定位用 Vite 插件或 React 开发模式下的 `_debugSource` / `data-source` 属性。
- 价值：给 Codex 的任务从"这个按钮歪了"变成"`src/components/Header.tsx:42` 的 `<Button>`，计算后 `margin-left: 13px`"。**准确率和速度都会大幅提升**。

### ⭐ 3.2 多方案赛马（Multi-attempt）
同一个任务同时派给 N 个 Codex（各自独立 worktree，也可以用不同模型或不同提示词），每个产出一个 `bl/task-12-a/b/c` 分支，**并排在对比舞台上直接看效果、选最好的那个**。
- 这正好用上你已有的多分支并行预览和 worktree 池，几乎是这个项目独有的能力。

### ⭐ 3.3 自动视觉验收
Codex 完成后，BranchLens 自动完成以下步骤：
1. 启动任务分支预览 → 截图 → 跟源分支做视觉 diff（复用 `annotate.ts`）；
2. **批注区域内**应该有变化 → 说明改到了；
3. **批注区域外**的变化 → 标红为"可能的副作用"；
4. 可选：对受影响的其他路由也跑一遍（复用 `routeFinder`）。

验收不通过时，一键"追问 Codex"（`exec resume`），自动附上新的 diff 图。

### 3.4 分支卫生（确定性操作，不需要 Agent）
- 删除分支：本地 / 远程（可选）+ worktree + BranchLens 截图和分析缓存，**一次清理干净**。删之前先展示影响清单。
- 识别已合并、长期未动、落后主干很多的分支，建议批量清理。
- 删除前自动打一个 tag 或记下 SHA，**提供"撤销删除"**（`git branch <name> <sha>`）。

### 3.5 响应式矩阵
分支 × 路由 × 视口（手机 / 平板 / 桌面）网格截图，一眼看出哪个断点坏了；也可以直接框选某个格子派任务。

### 3.6 PR 产物生成
任务被采纳后，自动生成 PR 描述：改动摘要、改前改后对比图、视觉 diff、改动文件。可以复制成 Markdown，以后也可以对接 `gh pr create`。

### 3.7 任务时间线
在分支树每个节点上显示它经历过的 Agent 任务（谁派的、改了什么、验收结果），分支历史一目了然。

---

## 四、安全与可靠性设计

| 层级 | 例子 | 策略 |
|---|---|---|
| L0 只读 | 分析、出方案、代码审查 | `-s read-only`，自动执行 |
| L1 隔离修改 | 在任务分支或 worktree 内改代码 | `-s workspace-write` + `-C <taskWorktree>`，**永远不碰你的真实分支** |
| L2 真实 git 操作 | 合并到源分支、删分支、推远程 | **只能由 BranchLens 自己执行，并且需要 UI 二次确认**，不交给 Codex |

- **不使用** `--dangerously-bypass-approvals-and-sandbox`。
- **仓库级锁**：所有 git 写操作串行执行，避免多个任务同时修改 refs。
- **崩溃恢复**：任务状态持久化；服务重启后，把 `running` 状态改为 `interrupted`，可以用 `resume` 续接。
- **资源上限**：并发 Codex 数量和预览实例共用一个上限（现有 `maxConcurrentInstances` 可以扩展）。

---

## 五、工程层面的改进建议

1. **先拆前端大文件**：`CompareStage.tsx`（1028 行）、`BranchTree.tsx`（932 行）、`App.tsx`（836 行）已经很重了，再加任务面板会更难维护。建议引入轻量状态管理（如 zustand），按领域拆成 `repo` / `compare` / `tasks` 几块。
2. **后端分层**：新增 `server/agent/`（adapter、taskStore、taskRunner、contextBundle）和 `server/mcp/`。`app.ts` 只负责路由注册。
3. **Adapter 接口先定好**：现在只实现 Codex，但把接口抽象出来，以后接反重力只需要再写一个 adapter。
4. **测试**：Codex 适配器用一个假的 `codex` 可执行文件（回放事先录好的 JSONL）做单元测试，不消耗真实额度。

---

## 六、建议路线图

```mermaid
flowchart LR
    M1["M1 基础<br/>分支卫生操作<br/>任务模型 + 存储<br/>Codex 推送 + 实时日志"] --> M2["M2 闭环<br/>两阶段方案确认<br/>任务分支进入分支树<br/>自动视觉验收 + 追问"]
    M2 --> M3["M3 增强<br/>MCP Server<br/>元素点选定位源码"]
    M3 --> M4["M4 进阶<br/>多方案赛马<br/>响应式矩阵<br/>PR 产物"]
```

---

## 七、需要你拍板的问题

1. **任务产出的形态**：同意"每个任务 = 一个独立任务分支 + worktree，采纳后再合并回源分支"吗？（另一种做法是直接改源分支的 worktree，更简单但不安全。）
2. **默认模式**：默认"先出方案再执行"，还是默认直接执行、只有删除类任务才需要确认？
3. **合并策略**：采纳时用 squash、普通 merge，还是 rebase 后快进？
4. **优先级**：上面的扩展功能里，你最想先要哪 2～3 个？我推荐 3.3 自动验收 + 3.1 元素点选 + 3.2 多方案赛马。
