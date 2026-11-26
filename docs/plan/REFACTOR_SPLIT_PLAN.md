# BranchLens 拆分稿（重构计划）

> [!IMPORTANT]
> **原则：每一步都只改结构、不改行为。** 每步单独提交、单独验收；任何一步验收失败都可以单独回滚，不影响后面的步骤。拆分完成之前不加任何新功能。

## 0. 现状盘点

| 文件 | 行数 | 主要问题 |
|---|---|---|
| `web/src/App.tsx` | 836 | 约 35 个 `useState`，集中了所有业务状态和约 30 个 handler（仓库、对比、批注、快照、分析、Diff、设置……），外加 SSE 订阅。是一个"上帝组件" |
| `web/src/components/CompareStage.tsx` | 1028 | 同一个组件里混着：iframe 通信、DOM 快照 diff 算法、滚动同步、登录态捕获并保存、5 种视图模式的渲染 |
| `web/src/components/BranchTree.tsx` | 932 | 主干分段算法（约 120 行 `useMemo`）、节点卡片、分析面板、搜索、缩略图开关全部混在一起 |
| `web/src/components/AiAnnotator.tsx` | 764 | 画布的 4 种子模式、区域叠层、右侧两个 Tab 混在一起 |
| `web/src/components/SettingsModal.tsx` | 504 | 3 个 Tab 的表单状态全部平铺在一个组件里 |
| `web/src/components/TopBar.tsx` | 426 | 仓库切换菜单、模式 Tab 动画、路由输入、视口选择混在一起 |
| `web/src/index.css` | 1810 | 单文件，包含两套视觉风格（glass / sheet） |
| `server/app.ts` | 417 | 约 20 个路由加上 SSE 都写在一个函数里；没有事件总线，后面加任务系统会更挤 |

**做得好的地方，要保留**：`web/src/types.ts` 直接 re-export `server/types.ts`，类型契约只有一份；`api.ts` 已经集中封装了接口请求。

---

## 1. 目标结构

### 1.1 前端 `web/src/`

```
web/src/
├── main.tsx
├── app/
│   ├── App.tsx                 ← 只负责布局和模式路由（目标 < 150 行）
│   └── useBootstrap.ts         ← 首次加载：配置 + 仓库树
├── api/
│   ├── client.ts               ← request() 底层封装、统一中文错误
│   ├── repo.ts  instances.ts  annotate.ts  analysis.ts  snapshots.ts  config.ts
│   ├── events.ts               ← subscribeEvents（SSE 自动重连）
│   └── index.ts                ← 继续导出 `api` 对象，兼容现有调用
├── stores/                     ← zustand，每个领域一个 store
│   ├── uiStore.ts              ← theme / visualStyle / mode / 弹窗开关 / globalError
│   ├── repoStore.ts            ← config / repo / instances / booting / refreshing
│   ├── compareStore.ts         ← base/target / route / viewport / compareTargets / session
│   ├── annotationStore.ts      ← annotation / annotating / progress / error
│   ├── snapshotStore.ts        ← 批量/单个快照状态
│   ├── analysisStore.ts        ← 分支分析状态
│   ├── diffStore.ts            ← DiffModal 状态
│   └── (taskStore.ts)          ← 预留：Agent 任务
├── hooks/
│   └── useServerEvents.ts      ← SSE → 按 type 分发到各个 store
├── features/
│   ├── shell/       TopBar.tsx  RepoSwitcher.tsx  ModeTabs.tsx  RouteBar.tsx  ViewportPicker.tsx
│   ├── tree/        BranchTree.tsx  TrunkSpine.tsx  BranchNodeCard.tsx  BranchAnalysisPanel.tsx
│   │                TreeToolbar.tsx  lib/trunkSegments.ts  lib/treeIndex.ts
│   ├── compare/     CompareStage.tsx  CompareToolbar.tsx  LiveDiffPanel.tsx
│   │                views/{SplitView,SliderView,BlendView,OnionView,SingleView}.tsx
│   │                hooks/{useFrameBridge,useScrollSync,useSessionCapture}.ts
│   │                lib/{computeLiveDiffs,buildFrameUrl}.ts
│   ├── annotate/    AiAnnotator.tsx  AnnotatorCanvas.tsx  RegionOverlay.tsx
│   │                RegionList.tsx  ChangedFilesList.tsx  SubModeSwitch.tsx
│   ├── settings/    SettingsModal.tsx  AiSettingsTab.tsx  RepoSettingsTab.tsx  EnvTab.tsx  presets.ts
│   ├── diff/        DiffModal.tsx
│   ├── logs/        LogDrawer.tsx
│   └── tasks/       (预留：TaskPanel / TaskComposer / TaskTimeline)
├── ui/              TiltGlass.tsx  AmbientBackdrop.tsx  Modal.tsx  ConfirmDialog.tsx
└── styles/
    ├── index.css               ← 只负责 @import
    ├── tokens.css  base.css
    ├── themes/glass.css  themes/sheet.css
    └── features/{shell,tree,compare,annotate,settings,logs}.css
```

**依赖方向（单向）**：`app → features → (stores, hooks, ui) → api → types`。`features` 之间不能互相 import，需要共享的状态放到 store 里。

### 1.2 后端 `server/`

```
server/
├── app.ts                      ← 只负责组装：创建依赖 → 注册路由（目标 < 80 行）
├── context.ts                  ← AppContext（store / pool / events / repo() / tree()）
├── events/bus.ts               ← 类型化事件总线；SSE 和后面的任务系统都用它
├── http/routes/
│   ├── config.ts  events.ts  repo.ts  session.ts  instances.ts
│   ├── annotate.ts  analysis.ts  snapshots.ts  assets.ts  static.ts
├── core/repoLock.ts            ← 仓库级 git 写操作互斥锁（为分支卫生和任务系统准备）
├── git/ ai/ runner/ store/     ← 保持不变
├── (git/hygiene.ts)            ← 预留：M1 分支卫生
├── (agent/)                    ← 预留：任务系统
└── (mcp/)                      ← 预留：MCP Server
```

---

## 2. 分步执行（按顺序）

每一步的通用验收标准（下文称 **G**）：
- `npm run typecheck` 0 错误，`npm test` 全部通过，`npm run build` 成功；
- **用 BranchLens 自己验收**：用 BranchLens 对比"重构分支"和 `main`，在 tree / compare / annotate 三个模式下截图，视觉 diff 应该接近 0（只有动态内容可以不同）；
- 按手动检查清单（第 3 节）过一遍。

### 步骤 0：建立基线
- 打 tag `pre-refactor`。
- 给前端引入 `vitest`（只用于测试纯函数），新增 `npm run test:web`。
- 用 BranchLens 对本仓库拍一组基线截图并存档。
- **验收**：G。

### 步骤 1：拆 API 层（风险低）
- 把 `api.ts` 按领域拆成 `api/*.ts`，`api/index.ts` 继续导出同名的 `api` 对象和 `subscribeEvents`，**调用方一行都不用改**。
- **验收**：G。

### 步骤 2：引入 stores，给 App 瘦身（核心步骤）
1. 安装 `zustand`。
2. 按 1.1 节，把 App 里的 `useState` 按领域搬进 7 个 store；对应的 handler 一起搬过去成为 store 的 action（例如 `handleAnalyzeBranch` → `analysisStore.analyze(ref, force)`）。
3. 把 SSE 订阅抽成 `hooks/useServerEvents.ts`，按事件类型分发：`instance:*` → repoStore，`ai:progress` → annotationStore，`snapshot:update` → snapshotStore，`analysis:update` → analysisStore，`repo:update` → repoStore。
4. 子组件改为直接从 store 读取，**props 透传尽量砍掉**。但 `BranchTree` / `CompareStage` 先保留它们现有的 props 接口，在外面包一个连接 store 的容器组件，降低一次改动的范围。
5. `theme`、`visualStyle` 继续存在 localStorage（用 zustand 的 `persist` 中间件，**key 保持不变**）。
- **验收**：G；App.tsx 少于 200 行；切换仓库、启动/停止实例、批注、批量快照、批量分析、Diff 弹窗、设置保存全部正常。

### 步骤 3：拆 CompareStage
1. 纯函数：`computeLiveDiffs`、`buildFrameUrl` 移到 `lib/`，**补单元测试**（新增、删除、文本变化、空快照这几种情况）。
2. `useFrameBridge(slot)`：封装 `postToFrame`、`message` 事件监听、DOM 重扫，对外返回 `{ snapshot, post, rescan }`。
3. `useScrollSync(enabled, frames)`：同步两侧滚动。
4. `useSessionCapture()`：从 iframe 捕获 localStorage 和 sessionStorage 并保存（现在 276–335 行的那段 effect）。
5. 5 种视图模式各拆成一个组件，`CompareToolbar` 和 `LiveDiffPanel` 也单独拆出来。
- **验收**：G；5 种视图模式、滑杆拖动、按住看原图、滚动同步、DOM 差异聚光灯、登录态共享逐项检查。

### 步骤 4：拆 BranchTree
1. 主干分段算法（`segments` 的 useMemo）→ `lib/trunkSegments.ts` 纯函数，**补单元测试**（只有主干、多层子分支、已合并分支、工作区节点这几种情况）。
2. `indexMap`、`branchByRef`、`childrenMap` → `lib/treeIndex.ts`。
3. `renderBranchNode` → `BranchNodeCard.tsx`（用 `React.memo` 包裹，分支多时能少重渲染）。
4. 分析展开面板 → `BranchAnalysisPanel.tsx`；搜索框和缩略图开关 → `TreeToolbar.tsx`。
- **验收**：G；分支树在左、中、右三种对齐下的截图和基线一致；搜索、缩略图开关（localStorage key 不变）、展开分析都正常。

### 步骤 5：拆 AiAnnotator / SettingsModal / TopBar
- AiAnnotator：画布（4 种子模式）、区域叠层、区域列表、文件列表各自成组件；`selectedId` / `hoveredId` 留在 AiAnnotator 内部，通过 props 下发。
- SettingsModal：每个 Tab 自己管理表单状态；`PROVIDER_DEFAULTS` 和模型预设移到 `presets.ts`。
- TopBar：拆出 `RepoSwitcher`（含切换出错时的展示）、`ModeTabs`（含滑块动画）、`RouteBar`、`ViewportPicker`。
- **验收**：G；设置保存、测试 AI 连接、切换仓库、模式 Tab 滑块动画都正常。

### 步骤 6：拆 CSS
- 先按 `index.css` 现有的注释分段机械地切开，**不改选择器、不改顺序**（顺序会影响层叠优先级），`index.css` 只保留按原顺序排列的 `@import`。
- glass 和 sheet 两套风格的规则分别放进 `themes/`。
- **验收**：G，并且**两套风格 × 明暗两种主题，共 4 种组合都要截图对比**。

### 步骤 7：拆后端路由，加事件总线（交给 Codex）
1. `events/bus.ts`：`emit(type, data)` / `subscribe(fn)`，类型复用 `SseEventPayload`。
2. 把 `app.ts` 里的路由按 1.2 节搬到 `http/routes/*.ts`，每个文件导出 `register(app, ctx)`。
3. 新增 `core/repoLock.ts`：`withRepoLock(repoPath, fn)`，现有的 `worktrees/clean` 先接入。
4. **路由路径、请求和响应结构完全不变**；补充覆盖全部路由的冒烟测试（参考现有的 `git/app.test.ts`）。
- **验收**：G；前端代码零改动也能正常工作。

---

## 3. 手动检查清单（每一步都过一遍）

- [ ] 首次启动没有仓库 → 输入路径初始化
- [ ] 切换最近打开的仓库、输入自定义路径
- [ ] 分支树：搜索、缩略图开关、展开 AI 分析、单个/批量分析、单个/批量快照
- [ ] 快速和主干对比 → 进入 compare：5 种视图、滚动同步、DOM 差异聚光灯、切换路由和视口
- [ ] 登录态捕获后，另一个分支自动带上登录态；清除登录态
- [ ] annotate：运行批注、4 种子模式、选中区域、查看文件 Diff
- [ ] 启动/停止单个实例、全部停止、清理 worktree、日志抽屉
- [ ] 设置：AI 配置的保存和测试、仓库配置、自动分析开关
- [ ] glass / sheet 两套风格 × 明 / 暗两种主题

## 4. 风险与对策

| 风险 | 对策 |
|---|---|
| 拆 store 后 SSE 事件和 handler 之间出现竞态 | 步骤 2 只搬代码、不改逻辑；store action 内部保持原来的 await 顺序 |
| CSS 切分后层叠顺序变了 | 机械切分，按原顺序 import，用 4 种风格组合截图对比把关 |
| 拆组件导致 iframe 重新挂载（预览刷新、登录态丢失） | 拆分时保持 iframe 所在节点的层级和 `key` 不变 |
| 一次改动太大不好审查 | 每一步对应一个提交或 PR，控制在 800 行 diff 以内 |

## 5. 完成后对新功能的好处
- 任务系统只需要新增 `taskStore` 和 `features/tasks/`，再在 `useServerEvents` 里加 `task:*` 分发，**不用碰现有功能的代码**。
- "派任务"按钮可以直接复用 `annotationStore` 里的当前批注作为上下文。
- 元素点选可以直接复用 `useFrameBridge` 的 iframe 通信通道。
