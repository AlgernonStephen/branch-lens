# BranchLens 提示词稿件

本文分两部分：
- **A. 开发提示词**：交给 Codex 或反重力，用来**实现**这些功能。分工按照仓库里 `AGENTS.md` 的约定：Codex 负责 `server/`，反重力负责 `web/`、整体统筹和验收。
- **B. 运行时提示词模板**：BranchLens 做好以后，**由 BranchLens 自动发给 Codex** 的任务模板。

> [!NOTE]
> **默认决策**（你上一轮回复了"可以"，我按推荐方案定了，想改随时告诉我）：
> 1. 每个任务 = 独立的任务分支 `bl/task-<id>-<slug>` + 独立 worktree；
> 2. 默认先出方案、确认后再执行；`cleanup` 类任务**强制**先出方案；
> 3. 采纳时把任务分支 **squash** 合并到源分支；
> 4. 扩展功能的优先级：自动验收 → 元素点选 → 多方案赛马。

---

# A. 开发提示词

## A0. 公共头（每条开发提示词前面都先贴这一段）

```text
你在 BranchLens（枝镜）仓库中工作：一个面向 Vite/Next/Nuxt 前端的全中文多分支可视化对比与 AI 视觉批注工作台。
技术栈：Node>=20 ESM + TypeScript 严格模式；后端 Hono（server/），前端 React19 + Tailwind4 + Vite（web/）。

必须遵守：
1. 先阅读 AGENTS.md、docs/BACKEND_SPEC.md、server/types.ts。server/types.ts 是前后端唯一类型契约：只能向后兼容地新增类型或字段，不得修改、删除已有签名。
2. 所有面向用户的文案、报错、状态信息使用简体中文。
3. 数据存储一律走 dataHome()（BRANCH_LENS_HOME，默认 ~/.branch-lens）。测试使用临时目录，不得污染宿主目录。
4. git 调用一律使用 execFile 并传参数数组，禁止拼接 shell 字符串；ref 名称必须经过校验（禁止以 - 开头、禁止包含 .. 及控制字符）。
5. 本地服务只绑定 127.0.0.1。
6. 完成后运行 npm run typecheck && npm test（前端改动还要运行 npm run build），全部通过才算完成。
7. 交付时输出：改动文件清单、新增的接口或类型、测试覆盖说明、已知限制。不要输出大段重复代码。
```

---

## A1. 重构提示词（对应拆分稿的步骤 0～7）

### R0 + R1 · 基线与 API 层拆分（反重力）
```text
【任务】执行 refactor_split_plan.md 的步骤 0 和步骤 1。
1. 在 package.json 加入 vitest 开发依赖和 "test:web": "vitest run --root web" 脚本，新增 web/vitest.config.ts（环境 node 即可）。
2. 把 web/src/api.ts 拆分为 web/src/api/{client,repo,instances,annotate,analysis,snapshots,config,events,index}.ts：
   - client.ts 只放底层的 request() 和错误处理，行为与现在完全一致；
   - index.ts 继续导出同名的 `api` 对象和 `subscribeEvents`，所有现有调用方的 import 路径改成 './api'（或对应的相对路径），除此之外不改任何代码。
3. 删除旧的 api.ts。
【不许做】不改任何组件逻辑和样式；不改接口路径。
【验收】typecheck / build 通过；启动后 tree、compare、annotate 三个模式能正常加载数据。
```

### R2 · 引入 stores、给 App 瘦身（反重力）
```text
【任务】执行 refactor_split_plan.md 步骤 2：引入 zustand，把 web/src/App.tsx 的状态和 handler 按领域迁移。
【目标文件】web/src/stores/{uiStore,repoStore,compareStore,annotationStore,snapshotStore,analysisStore,diffStore}.ts、web/src/hooks/useServerEvents.ts、web/src/app/{App,useBootstrap}.ts(x)
【映射规则】
- uiStore：theme、visualStyle（persist，localStorage 的 key 与现在完全相同）、mode、logOpen、settingsOpen、globalError、initRepoInput
- repoStore：config、repo、booting、instances、refreshing、cleaning；actions：loadInitial、loadRepoTree、selectRepo、ensureStart、stopBranch、stopAll、cleanWorktrees、saveSettings、clearSession
- compareStore：compareBaseRef、compareTargetRef、route、viewport、compareTargets、hasSavedSession；actions：resolveTargetsForPair、selectBase、selectTarget、togglePick、enterCompare、quickCompareWithBase
- annotationStore：annotation、annotating、annotateProgress、annotateError；actions：runAnnotationPair、enterAnnotate
- snapshotStore / analysisStore / diffStore：对应现有的同名状态和 handler
- useServerEvents：把现有的 SSE useEffect 原样搬过来，按 event.type 调用对应 store 的 setter
【要求】
1. 只搬代码、不改逻辑：每个 action 内部的 await 顺序、错误处理、中文提示保持原样。
2. 跨 store 调用使用 useXStore.getState()，禁止循环 import（必要时把共享的辅助函数放到 stores/shared.ts）。
3. BranchTree、CompareStage、AiAnnotator 的 props 接口这一步不改，由 App 或容器组件从 store 取值后传入。
4. App.tsx 少于 200 行。
【验收】按 refactor_split_plan.md 第 3 节手动检查清单逐项通过；用 BranchLens 对比本分支和 main，三个模式截图无差异。
```

### R3 · 拆 CompareStage（反重力）
```text
【任务】执行 refactor_split_plan.md 步骤 3，拆分 web/src/components/CompareStage.tsx 到 web/src/features/compare/。
1. lib/computeLiveDiffs.ts、lib/buildFrameUrl.ts：原样移出，导出纯函数；新增 lib/computeLiveDiffs.test.ts，覆盖新增、删除、文本变化、空快照、空白字符归一化这几种情况。
2. hooks/useFrameBridge.ts：封装 postToFrame、window message 监听、DOM 重扫，签名为 useFrameBridge(iframeRef, slot) => { snapshot, post, rescan }。
3. hooks/useScrollSync.ts、hooks/useSessionCapture.ts：分别迁移滚动同步和登录态捕获（含 api.saveRepoSession 和 lastStorageHashRef 去重）。
4. views/{Split,Slider,Blend,Onion,Single}View.tsx、CompareToolbar.tsx、LiveDiffPanel.tsx。
5. CompareStage.tsx 只负责组合，少于 250 行。
【硬性要求】iframe 元素在 React 树中的层级和 key 不能变，切换视图时不能导致 iframe 重新挂载（否则预览会刷新、登录态会丢失）。
【验收】5 种视图、滑杆、按住看原图、滚动同步、聚光灯跳转、登录态共享逐项通过；npm run test:web 通过。
```

### R4 · 拆 BranchTree（反重力）
```text
【任务】执行 refactor_split_plan.md 步骤 4，拆分 BranchTree.tsx 到 web/src/features/tree/。
1. lib/trunkSegments.ts：把 segments 的 useMemo 计算原样改写成纯函数 buildTrunkSegments(branches, trunkCommits, ...)，并新增测试（只有主干、多层子分支、已合并分支、含工作区节点、长分支名）。
2. lib/treeIndex.ts：indexMap、branchByRef、childrenMap 的构建函数。
3. BranchNodeCard.tsx（React.memo）、BranchAnalysisPanel.tsx、TreeToolbar.tsx（搜索 + 缩略图开关，localStorage 的 key 不变）。
4. BranchTree.tsx 少于 250 行。
【验收】在 20 个以上分支的真实仓库里截图，和基线一致；搜索、展开分析、快照按钮正常。
```

### R5 · 拆 AiAnnotator / SettingsModal / TopBar（反重力）
```text
【任务】执行 refactor_split_plan.md 步骤 5。
- features/annotate/：AnnotatorCanvas（annotated/original/slider/heatmap 四种子模式）、RegionOverlay、RegionList、ChangedFilesList、SubModeSwitch；selectedId / hoveredId 留在 AiAnnotator 内部。
- features/settings/：AiSettingsTab、RepoSettingsTab、EnvTab 各自管理表单状态，统一由 SettingsModal 提交；常量移到 presets.ts。
- features/shell/：RepoSwitcher、ModeTabs（保留滑块测量和动画逻辑）、RouteBar、ViewportPicker。
- 把 TiltGlass、AmbientBackdrop 移到 web/src/ui/，并新增通用的 Modal.tsx 和 ConfirmDialog.tsx（后续删分支、合并任务分支会用到）。
- 每个文件少于 300 行。
【验收】设置保存和测试连接、切换仓库（含出错时的展示）、模式 Tab 动画、批注 4 种子模式全部正常。
```

### R6 · 拆 CSS（反重力）
```text
【任务】执行 refactor_split_plan.md 步骤 6：把 web/src/index.css（1810 行）机械拆分到 web/src/styles/。
规则：不改任何选择器、属性、值；index.css 只保留 @import，顺序与原文件中的段落顺序完全一致；Tailwind 的 @import/@theme 保持在最前面。
【验收】glass/sheet 两套风格 × 明/暗两种主题，共 4 种组合，在 tree/compare/annotate 三个模式下用 BranchLens 截图对比，和基线零差异。
```

### R7 · 拆后端路由 + 事件总线 + 仓库锁（Codex）
```text
【任务】重构 server/app.ts，不改变任何外部行为。
1. 新增 server/events/bus.ts：
   export type BusEvent = SseEventPayload;
   export interface EventBus { emit(e: BusEvent): void; subscribe(fn: (e: BusEvent) => void): () => void }
   现有的 SSE 推送全部改为经过 bus；/api/events 路由订阅 bus。
2. 新增 server/context.ts：AppContext = { store, pool, bus, repo(), tree(), ... }，即现在 app.ts 闭包里的共享依赖。
3. 把路由迁移到 server/http/routes/{config,events,repo,session,instances,annotate,analysis,snapshots,assets,static}.ts，每个文件导出 register(app: Hono, ctx: AppContext)。
4. 新增 server/core/repoLock.ts：withRepoLock<T>(repoPath, fn: () => Promise<T>): Promise<T>，同一仓库串行、不同仓库并行；/api/worktrees/clean 接入这个锁。
5. app.ts 只负责组装，少于 80 行。
【硬性要求】所有路由路径、HTTP 方法、请求和响应 JSON 结构、状态码、中文报错保持不变；web/ 目录零改动。
【测试】新增 server/http/routes.smoke.test.ts：用临时 git 仓库启动 app，逐个调用全部 GET 路由和安全的 POST 路由，断言状态码和响应结构；新增 repoLock.test.ts，验证串行执行和异常后能释放锁。
```

---

## A2. M1：分支卫生 + 任务基础 + Codex 推送

### M1-B1 · 分支卫生 API（Codex）
```text
【任务】新增确定性的分支管理能力（不依赖 AI），文件 server/git/hygiene.ts + server/http/routes/branches.ts。
【新增类型（追加到 server/types.ts）】
export interface BranchDeletePlan {
  ref: string; sha: string;
  isMerged: boolean;              // 是否已合并进 baseBranch
  hasRemote: boolean; remoteRef?: string;
  worktrees: string[];            // 正在使用该分支或其 SHA 的 BranchLens worktree
  cacheDirs: string[];            // cache/snapshots/analysis 中属于该分支的目录
  runningInstance: boolean;
  warnings: string[];             // 中文风险提示，如“该分支有 3 个提交未合并”
}
export interface BranchDeleteRequest { ref: string; deleteRemote?: boolean; force?: boolean }
export interface BranchDeleteResult { ref: string; sha: string; deleted: string[]; undoToken: string }
export interface StaleBranchItem { ref: string; reason: '已合并' | '长期未更新' | '严重落后主干'; detail: string; lastCommitDate: string }
【接口】
GET  /api/branches/:ref/delete-plan    → BranchDeletePlan（只读、不产生副作用）
POST /api/branches/delete              → BranchDeleteResult
POST /api/branches/undo-delete {undoToken} → 用记录的 SHA 恢复本地分支
GET  /api/branches/stale?days=30&behind=50 → StaleBranchItem[]
【删除流程】在 withRepoLock 内依次执行：停止该分支的预览实例 → 移除相关 worktree → git branch -d（未合并且 force=false 时返回 409，附中文说明；force=true 时改用 -D）→ 可选 git push <remote> --delete <branch> → 清理缓存目录 → 记录撤销信息到 <HOME>/projects/<repoHash>/undo.json（保留 7 天）→ 通过 bus 发出 repo:update。
【禁止】删除 baseBranch、当前检出的分支、'__working__'，一律返回 400 和中文原因。
【测试】临时仓库覆盖：已合并删除、未合并时被拒、force 删除、撤销恢复、禁止删除主干和当前分支、缓存目录被清理、stale 识别。
```

### M1-B2 · 任务模型 + 存储 + Codex 适配器（Codex）
```text
【任务】实现 Agent 任务系统的后端最小闭环（这一步只做 direct 模式，不做验收）。目录 server/agent/。
【类型】把 branchlens_agent_design.md 2.1 节的 AgentTask、TaskContext、TaskKind、TaskStatus 追加到 server/types.ts；另外新增：
export interface AgentEventBrief { ts: string; kind: 'thinking'|'command'|'file_change'|'message'|'error'|'status'; text: string }
export interface CreateTaskRequest { kind: TaskKind; title?: string; instruction: string; sourceRef: string; mode?: 'plan-first'|'direct'; context?: Partial<TaskContext>; annotationCacheKey?: string }
SseEventPayload.type 追加 'task:update' | 'task:log'。
【模块】
1. agent/taskStore.ts：任务持久化到 <HOME>/projects/<repoHash>/tasks/<id>/task.json；提供 list/get/create/update；服务启动时把状态为 running/planning 的任务改为 interrupted。
2. agent/contextBundle.ts：根据任务生成 tasks/<id>/context.md 和图片（按 annotationCacheKey 从批注缓存复制 annotatedImageUrl 对应的文件，并按区域 box 裁剪出 region-<n>.png，使用 pngjs）。context.md 的格式严格按照提示词稿件 B1 模板。
3. agent/taskWorkspace.ts：用现有 prepareWorktree 的思路，在 <HOME>/projects/<repoHash>/task-worktrees/<id> 创建 detached worktree（SHA 取 sourceRef 的 HEAD），复制 .env*。Codex 结束后由 BranchLens 执行 git add -A && git commit -m "bl: <title>"，然后 git branch bl/task-<id>-<slug> HEAD。整个过程不 checkout 分支名，在 withRepoLock 内完成。没有改动时不建分支，状态记为 done，并附说明“未产生代码改动”。
4. agent/adapters/codex.ts，实现 AgentAdapter：
   - detect()：执行 codex --version；
   - run()：spawn('codex', ['exec','--json','-C',wt,'-s',sandbox,...images.flatMap(i=>['-i',i]),'--output-schema',schemaPath,'-o',resultPath, prompt])，不经过 shell；
   - 逐行解析 stdout 的 JSONL 事件，映射为 AgentEventBrief，通过 bus 发出 task:log，同时追加到 tasks/<id>/events.jsonl；无法识别的事件原样保存，界面上显示为 kind='status'；
   - 从事件中提取会话 ID 存入 codexSessionId（找不到也不报错）；
   - cancel()：先发 SIGINT，5 秒后还没退出就发 SIGKILL，状态记为 cancelled；
   - 超时时间可配置（默认 20 分钟）。
   提示词和 schema 文件从 server/agent/prompts/ 读取（内容见稿件 B 部分），用 {{变量}} 做简单替换。
5. agent/taskRunner.ts：任务队列，全局并发上限默认 2；kind='cleanup' 时强制 mode='plan-first'（这一步先返回 501“即将支持”）。
【接口】GET /api/tasks、GET /api/tasks/:id、POST /api/tasks、POST /api/tasks/:id/cancel、GET /api/tasks/:id/events（历史事件）、GET /api/agent/status（codex 是否安装及版本）。
【安全】sandbox 固定为 workspace-write，禁止使用 --dangerously-bypass-approvals-and-sandbox；prompt 通过参数数组传递。
【测试】用 test/fixtures/fake-codex.mjs（读取环境变量指定的 JSONL 回放文件，并按要求写出 -o 文件和修改 worktree 中的文件）替代真实 codex，通过 PATH 注入。覆盖：成功并生成任务分支、无改动、失败退出码、取消、重启后变为 interrupted、并发上限。
```

### M1-F1 · 分支卫生 UI + 任务面板（反重力）
```text
【任务】前端接入 M1-B1 和 M1-B2。前提是拆分已经完成（R0～R6）。
1. features/tree：分支卡片的更多菜单里加“删除分支…”→ 调用 delete-plan → ConfirmDialog 展示影响清单（worktree、缓存、远程、warnings），支持勾选“同时删除远程分支”；未合并的分支需要输入分支名才能确认强制删除。删除成功后显示 Toast，Toast 上带“撤销”按钮（10 秒内有效）。
2. TreeToolbar 增加“分支清理建议”入口：列出 stale 分支，支持多选后批量走同样的删除流程。
3. stores/taskStore.ts + useServerEvents 处理 task:update 和 task:log。
4. features/tasks/：
   - TaskComposer：在 annotate 模式选中一个或多个区域后出现“交给 Codex”按钮；表单包含指令（预填区域标题和描述）、模式（先出方案 / 直接执行）、任务类型；提交后调用 POST /api/tasks（附带 annotationCacheKey 和选中的 regions）。
   - TaskPanel：右侧抽屉，列出任务和状态徽标；点开显示实时事件流（命令、文件改动、消息分别用不同图标），支持取消。
   - 任务完成后，分支树上出现的 bl/task-* 分支加上“Codex”徽标，并可以一键“和源分支对比”。
5. TopBar 显示 Codex 状态（未安装时显示安装提示）。
【风格】沿用现有的 glass/sheet 两套风格，文案全部使用中文。
【验收】用 fake 模式或真实 codex 跑通：批注 → 派任务 → 实时日志 → 生成任务分支 → 对比。
```

---

## A3. M2：先出方案 + 自动验收 + 追问 + 采纳

### M2-B1 · 后端（Codex）
```text
【任务】在 M1 基础上完成闭环。
1. 两阶段执行：mode='plan-first' 时先以 -s read-only 运行方案提示词（B2）和 plan.schema.json，结果写入 task.plan，状态变为 awaiting；POST /api/tasks/:id/approve {editedPlan?} 后进入执行阶段（B3）。
   执行阶段优先使用 codex exec resume <sessionId>。如果实测发现 resume 不支持 -s / --output-schema / -i 等参数，退回为新开一个会话，并在提示词中附上已确认的方案全文。在 adapter 中实现这个探测逻辑，并把结论写进代码注释。
   POST /api/tasks/:id/reject-plan {feedback} → 带着反馈重新出方案。
2. 自动验收 agent/verify.ts（状态 verifying）：
   - 启动任务分支的预览，路由和视口取 task.context，调用现有的 annotate()，以 sourceRef 为 base、任务分支为 target；
   - 判断规则：命中率 = 和原批注区域相交的 diff 区域面积占比；副作用 = 原批注区域以外 diffRatio > 0.5% 的区域；
   - 输出 TaskVerification { passed, hitRegions, sideEffects: AnnotatedRegion[], annotation: AnnotationResult, note }（追加到 types.ts，AgentTask.verification 改为这个类型）；
   - 可选：用 routeFinder 找出受影响的其他路由，对前 3 个各截图做 diff，结果记入 sideEffects。
3. 追问：POST /api/tasks/:id/follow-up {message, attachVerification?: boolean} → 用 B4 模板在同一个任务 worktree 中继续执行（resume），完成后重新提交 commit 并移动任务分支，再次验收。
4. 采纳 / 拒绝（都在 withRepoLock 内）：
   - POST /api/tasks/:id/accept {strategy:'squash'} → 在一个临时 detached worktree 中检出 sourceRef，执行 git merge --squash 任务分支，提交信息使用 task.title + resultSummary，然后用 git update-ref 前移 sourceRef（如果 sourceRef 是当前检出的分支，改为提示用户在主仓库手动合并，返回 409 和具体命令）；有冲突时返回 409 和冲突文件列表，不做任何修改；成功后删除任务分支和 worktree；
   - POST /api/tasks/:id/reject → 删除任务分支和 worktree（复用 hygiene 的删除逻辑），状态记为 rejected。
5. 分支树关联：inspectRepo 的结果里，bl/task-* 分支的 parentBranch 强制设为任务的 sourceRef（通过 taskStore 查询），BranchNode 追加可选字段 taskId?: string。
【测试】fake-codex 覆盖：方案→确认→执行、方案被拒后重新出方案、验收通过和不通过、追问、squash 合并成功、合并冲突、拒绝后清理干净、父分支关联。
```

### M2-F1 · 前端（反重力）
```text
【任务】前端接入 M2。
1. 方案确认卡片：Markdown 渲染方案中的步骤、计划修改的文件、风险；按钮包括“确认执行”“修改后执行”（可编辑文本）、“打回重写”（填写反馈）。
2. 验收视图：复用 AiAnnotator 展示 TaskVerification.annotation；原批注区域用实线框，命中的区域显示为绿色，副作用区域用红色虚线框，旁边列出受影响的其他路由。
3. 结果操作栏：采纳（squash 合并，带确认弹窗）、拒绝、追问（输入框，勾选“附上验收截图”）。409 冲突时展示冲突文件和建议的手动命令。
4. 任务时间线：分支卡片上显示该分支关联的任务数量，点击展开时间线（创建 → 方案 → 执行 → 验收 → 采纳/拒绝）。
【验收】完整跑通“批注 → 方案 → 确认 → 执行 → 验收不通过 → 追问 → 通过 → 采纳”，并确认源分支确实前移了一个 squash 提交。
```

---

## A4. M3：MCP Server + 元素点选

### M3-B1 · MCP Server（Codex）
```text
【任务】新增 CLI 子命令 `branch-lens mcp`，基于 stdio 的 MCP Server，使用官方 @modelcontextprotocol/sdk。目录 server/mcp/。
【架构】MCP 进程不直接访问存储，而是通过 HTTP 调用正在运行的 BranchLens 服务（地址从 <HOME>/runtime.json 读取，主服务启动时写入 {port, pid, token}）。主服务对 /api/mcp/* 校验 x-branch-lens-token。主服务没有运行时，工具返回中文错误“请先启动 BranchLens”。
【工具】名称和描述严格使用稿件 B7 的文案：
list_tasks、get_task（含 context.md 文本和图片，以 MCP image content 返回）、get_annotation、capture_preview(ref, route, viewport?)、compare_visual(baseRef, targetRef, route, viewport?)、report_progress(taskId, text)、complete_task(taskId, summary, needsHuman?)。
capture_preview 在 ref 为任务 worktree（参数 taskId）时，预览该 worktree 当前的未提交状态。这需要 pool 支持以“任意目录”作为实例来源，请在 pool 中新增 startFromDirectory(dir, label)。
【配置说明】在 README 中给出：codex mcp add branch-lens -- branch-lens mcp
【测试】用 SDK 的内存传输做集成测试：列出工具、get_task 返回图片、主服务未启动时报错、token 校验。
```

### M3-BF · 元素点选定位源码（后端 Codex + 前端反重力）
```text
【后端（Codex）】
1. 在 proxy 注入的脚本中增加“点选模式”：收到 postMessage {type:'bl:pick:start'} 后，鼠标悬停时高亮元素，点击时返回
   PickedElement { selector, domPath, tag, text(截断80字), rect: BoundingBox, styles: Record<string,string>(display/position/margin/padding/font-size/color/background/width/height/flex/grid 相关), source?: { file, line, column, component? } }。
2. 源码定位，按顺序尝试：
   a) 元素或其祖先上有 data-bl-source="file:line:col" 属性；
   b) React 开发模式下，从 DOM 节点的 __reactFiber$* 向上查找 _debugSource 或 _debugOwner（不同 React 版本字段不同，要做兼容，失败就跳过）；
   c) 找不到时 source 为 undefined，前端提示“未能定位源码，将以选择器描述”。
3. 新增 PickedElement 类型；TaskContext.pickedElements 已经预留。
4. 可选（单独开关）：提供 Vite 插件 branch-lens/vite，在开发模式下为 JSX 元素注入 data-bl-source，供用户手动在自己的项目中启用。BranchLens 不会自动修改用户项目的配置。
【前端（反重力）】
1. CompareStage 工具栏增加“点选元素”按钮，通过 useFrameBridge 发送 bl:pick:start；点选结果显示为卡片（选择器、源码位置、关键样式），可以多选。
2. 卡片上的“交给 Codex”按钮打开 TaskComposer，并把 pickedElements 带入 context；有源码位置时显示为可点击的 file:line。
```

---

## A5. M4：多方案赛马 / 响应式矩阵 / PR 产物

### M4-1 · 多方案赛马（Codex + 反重力）
```text
【后端】CreateTaskRequest 增加 attempts?: number（1～4）和 strategies?: string[]。attempts>1 时创建一个父任务和 N 个子任务（AgentTask 增加 parentTaskId?、attemptLabel?: 'A'|'B'|'C'|'D'），每个子任务有独立的 worktree 和分支 bl/task-<id>-a…；每个子任务的提示词末尾追加 B5 中对应的策略段；全部完成后对每个子任务跑自动验收，父任务汇总得分（命中率高、副作用少、改动行数少的优先）。POST /api/tasks/:parentId/pick {childId} 采纳一个，其余全部清理。
【前端】赛马视图：N 个子任务的预览并排显示（复用 CompareStage 的多实例能力），每列显示得分、改动行数、副作用数量；每列都有“选这个”按钮。
```

### M4-2 · 响应式矩阵（反重力为主，后端补一个批量接口）
```text
【后端】POST /api/snapshots/matrix {refs[], routes[], viewports[]} → 并发受限地批量截图，通过 snapshot:update 推送进度，结果按 ref×route×viewport 建索引缓存。
【前端】矩阵视图：行为分支，列为“路由×视口”；点击任意一格放大对比；框选一格可以直接派任务（context 带上该格对应的 viewport）。
```

### M4-3 · PR 产物（Codex）
```text
POST /api/tasks/:id/pr-draft → 用已配置的 AI provider，按照 B8 模板生成 PR 标题和正文（Markdown，图片使用本地 assets 链接，并提供一个“导出为 zip”的接口打包图片）；检测到 gh 命令可用时，额外返回建议执行的 gh pr create 命令（只返回命令文本，不自动执行）。
```

---

# B. 运行时提示词模板（BranchLens → Codex）

模板放在 `server/agent/prompts/`，变量使用 `{{name}}` 形式。

## B1. `context.md` 模板

```markdown
# BranchLens 任务 #{{taskId}}：{{title}}

## 你的工作环境
- 当前目录是一个**独立的临时 worktree**，基于分支 `{{sourceRef}}`（{{sourceShortSha}}）。
- 框架：{{framework}}；包管理器：{{packageManager}}；开发命令：`{{devCommand}}`。
- 你可以自由修改此目录内的文件。**不要**执行 git commit / branch / checkout / push / reset，版本管理由 BranchLens 负责。

## 用户的要求
{{instruction}}

## 视觉上下文
- 页面路由：`{{route}}`，视口：{{viewportWidth}}×{{viewportHeight}}
- 附图 1 为标注后的整页截图（编号框对应下面的区域），之后的附图依次为各区域的裁剪图。

{{#each regions}}
### 区域 {{id}}：{{title}}（{{category}}）
- 位置：x={{box.x}}, y={{box.y}}, w={{box.width}}, h={{box.height}}
- 描述：{{description}}
{{#if beforeDesc}}- 改前：{{beforeDesc}}{{/if}}
{{#if afterDesc}}- 改后：{{afterDesc}}{{/if}}
- 可能相关的文件：{{relatedFiles}}
- DOM 线索：{{domHints}}
{{/each}}

{{#each pickedElements}}
### 用户点选的元素 {{@index}}
- 选择器：`{{selector}}`
- 源码位置：{{#if source}}`{{source.file}}:{{source.line}}`（组件 {{source.component}}）{{else}}未定位到，请根据选择器和样式自行查找{{/if}}
- 关键计算样式：{{stylesInline}}
{{/each}}

{{#if compareWith}}
## 参考
请参考分支 `{{compareWith}}` 中相同位置的实现或样式（可以用 `git show {{compareWith}}:<path>` 查看文件内容，只读）。
{{/if}}

## 该分支相对主干改过的文件（供定位参考）
{{changedFilesList}}

## 验收标准
1. 只改动和上述区域相关的部分，**不要**顺带重构无关代码，也不要改变其他页面的视觉表现。
2. 改完后运行 `{{typecheckCommand}}`（如果存在），必须通过。
3. 完成后 BranchLens 会自动截图，和改前做视觉对比：区域内应该出现预期的变化，区域外应该保持不变。
```

## B2. 方案阶段提示词（`plan.prompt.md`，搭配 `-s read-only`）

```text
请先阅读当前目录下的 .branch-lens-task/context.md 和附图。

这一阶段**只做分析、不修改任何文件**。输出一份可执行的修改方案：
1. 先定位：找到每个区域或元素对应的源码位置（文件 + 大致行号 + 组件名）。不确定时列出候选项，并说明判断依据。
2. 再规划：针对每个区域写清楚“改什么、怎么改、为什么这样改”，优先选择改动最小、对其他页面影响最小的做法。
3. 评估风险：列出可能被波及的其他组件或页面。
4. 如果用户的要求有歧义或缺少信息，把问题写进 questions，不要自行假设。

{{#if rejectFeedback}}
用户否决了上一版方案，反馈如下，请据此修改：
{{rejectFeedback}}
{{/if}}

最终回复必须符合给定的 JSON Schema。
```

`plan.schema.json`：
```json
{
  "type": "object",
  "additionalProperties": false,
  "required": ["summary", "steps", "files", "risks", "questions", "confidence"],
  "properties": {
    "summary":   { "type": "string", "description": "一句话概述方案（中文）" },
    "steps": {
      "type": "array",
      "items": {
        "type": "object", "additionalProperties": false,
        "required": ["regionId", "action", "detail"],
        "properties": {
          "regionId": { "type": ["integer", "null"] },
          "action":   { "type": "string" },
          "detail":   { "type": "string" }
        }
      }
    },
    "files": {
      "type": "array",
      "items": {
        "type": "object", "additionalProperties": false,
        "required": ["path", "change"],
        "properties": {
          "path":   { "type": "string" },
          "change": { "type": "string", "enum": ["modify", "create", "delete"] }
        }
      }
    },
    "risks":      { "type": "array", "items": { "type": "string" } },
    "questions":  { "type": "array", "items": { "type": "string" } },
    "confidence": { "type": "string", "enum": ["high", "medium", "low"] }
  }
}
```
> 说明：严格结构化输出通常要求 `additionalProperties: false` 并且所有字段都列在 `required` 中，所以可选值用 `null` 表达。实现时用真实 codex 验证一次。

## B3. 执行阶段提示词（`execute.prompt.md`，搭配 `-s workspace-write`）

```text
{{#if resumed}}方案已获用户确认，请按方案执行。{{else}}请阅读 .branch-lens-task/context.md 和附图，然后按下面这份已获确认的方案执行：
{{approvedPlan}}{{/if}}

{{#if editedPlan}}用户对方案做了修改，以这一版为准：
{{editedPlan}}{{/if}}

执行要求：
1. 严格按方案修改；如果发现方案行不通，可以做最小幅度的调整，并在 deviations 中说明。
2. 不要执行任何 git 写操作（commit/branch/checkout/reset/push/stash）。
3. 不要安装新依赖，除非方案中明确写了；不要修改 lockfile。
4. 改完后运行 {{typecheckCommand}}；失败的话修复后重新运行，最多尝试 3 次。
5. 不要启动开发服务器，BranchLens 会负责预览和截图。

最终回复必须符合给定的 JSON Schema。
```

`result.schema.json`：
```json
{
  "type": "object",
  "additionalProperties": false,
  "required": ["summary", "changedFiles", "deviations", "checks", "needsHuman", "notes"],
  "properties": {
    "summary":      { "type": "string", "description": "中文，说明做了什么" },
    "changedFiles": { "type": "array", "items": { "type": "string" } },
    "deviations":   { "type": "array", "items": { "type": "string" }, "description": "与方案不一致的地方及原因" },
    "checks": {
      "type": "array",
      "items": {
        "type": "object", "additionalProperties": false,
        "required": ["command", "passed", "output"],
        "properties": {
          "command": { "type": "string" },
          "passed":  { "type": "boolean" },
          "output":  { "type": ["string", "null"], "description": "失败时的关键输出，截断到 500 字" }
        }
      }
    },
    "needsHuman": { "type": ["string", "null"], "description": "需要人工决定的事项；没有则为 null" },
    "notes":      { "type": ["string", "null"] }
  }
}
```

## B4. 追问 / 验收不通过提示词（`followup.prompt.md`）

```text
BranchLens 对你的修改做了视觉验收，结果如下（附图依次为：改前、改后、差异热力图）：

- 验收结论：{{passedText}}
- 命中的目标区域：{{hitRegionsText}}
{{#if sideEffects}}
- ⚠️ 目标区域以外出现了非预期的变化：
{{#each sideEffects}}  - {{title}}：位置 ({{box.x}},{{box.y}},{{box.width}}×{{box.height}})，变化占比 {{diffRatioPct}}%，{{description}}
{{/each}}
{{/if}}
{{#if otherRoutes}}- 受影响的其他路由：{{otherRoutes}}{{/if}}

{{#if userMessage}}用户补充说明：
{{userMessage}}{{/if}}

请在当前目录继续修改：保留已经达成的效果，消除非预期的变化。要求与之前相同（不做 git 写操作，改完运行 {{typecheckCommand}}）。
最终回复必须符合给定的 JSON Schema。
```

## B5. 赛马策略段（追加在 B3 末尾）

| 标签 | 追加文本 |
|---|---|
| A · 最小改动 | `策略：用尽可能少的代码行完成目标，优先只调整样式或属性，不改组件结构。` |
| B · 规范优先 | `策略：优先复用项目中已有的设计变量、工具类和组件；如果项目有设计规范（tokens、theme），必须遵守。` |
| C · 结构修正 | `策略：如果问题的根源在布局结构（例如 flex/grid 用法不当），可以适度调整结构来彻底解决，但不要扩散到区域以外。` |
| D · 自由发挥 | `策略：在满足要求的前提下，自行选择你认为最合理的方案，并在 notes 中说明理由。` |

## B6. 按任务类型追加的段落

- **`code-change`**（非视觉类的代码改动，例如“删掉某功能相关的组件和路由”）：
  ```text
  这是一个代码层面的改动任务。先通过搜索（rg）找出所有引用点，包括路由注册、导航菜单、i18n 文案、样式、测试、类型导出，在方案中逐条列出。删除代码时，要确认没有残留的 import 或引用，并保证 typecheck 和构建都能通过。
  ```
- **`cleanup`**（强制先出方案）：
  ```text
  这是一个清理任务，涉及删除文件。方案阶段必须列出每一个要删除的文件，以及判断它“可以删”的依据（例如没有任何引用）。不确定的文件放进 questions，不要删除。
  ```
- **`review`**（只读，`-s read-only`）：
  ```text
  对比当前目录（{{sourceRef}}）相对 {{baseRef}} 的改动，从视觉一致性、可访问性、响应式、性能这四个角度做审查，结合附图指出具体位置。不修改任何文件。
  ```

## B7. MCP 工具描述（直接写进工具注册代码）

| 工具 | description |
|---|---|
| `list_tasks` | 列出 BranchLens 中的 Agent 任务。可以按状态过滤（例如 `awaiting`、`running`）。用于查看用户在可视化界面中给你派了哪些任务。 |
| `get_task` | 获取单个任务的完整上下文：用户指令、视觉批注区域、点选的元素及源码位置、截图（以图片形式返回）。开始处理任务前**必须先调用**。 |
| `get_annotation` | 获取某次视觉批注的详细结果：每个差异区域的位置、类别、改前改后描述、相关文件。 |
| `capture_preview` | 在 BranchLens 中启动指定分支或任务工作区的预览，并对指定路由截图。**修改样式或布局后调用它来亲眼确认效果**，不要凭空猜测。 |
| `compare_visual` | 对两个分支（或源分支和任务工作区）在同一路由做像素级视觉对比，返回差异区域列表和差异图。可以用来自查是否引入了非预期的视觉变化。 |
| `report_progress` | 向 BranchLens 界面汇报阶段性进度（一句中文），用户会实时看到。 |
| `complete_task` | 标记任务完成并提交中文总结。BranchLens 随后会自动做视觉验收。如果需要用户做决定，填写 `needsHuman`。 |

## B8. PR 描述生成（由 BranchLens 已配置的 AI provider 执行，不经过 Codex）

```text
你是资深前端工程师，请根据以下信息生成一份中文 Pull Request 描述（Markdown）。
输入：任务标题 {{title}}；用户原始要求 {{instruction}}；Codex 执行总结 {{resultSummary}}；改动文件 {{changedFiles}}；视觉验收结论 {{verificationNote}}；改前和改后的截图链接 {{beforeUrl}} / {{afterUrl}}；差异图链接 {{diffUrl}}。
输出结构：
1. 标题（不超过 50 字，使用 动词+对象 的形式）
2. ## 背景（1～2 句）
3. ## 改动内容（列表，每条对应一个区域或一个文件）
4. ## 视觉对比（表格：改前 | 改后）
5. ## 验证（已运行的检查及结果；验收中发现的副作用及处理方式）
6. ## 风险与回滚
不要编造输入中没有的信息。
```
