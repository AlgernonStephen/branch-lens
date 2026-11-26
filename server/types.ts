// BranchLens（枝镜）前后端共享类型契约（Single Source of Truth）

export interface ChangedFileStat {
  path: string;
  status: string; // 'A' | 'M' | 'D' | 'R' | ...
  additions: number;
  deletions: number;
  isFrontend: boolean;
}

export interface CommitBrief {
  sha: string;
  shortSha: string;
  subject: string;
  author: string;
  date: string;
  relativeDate: string;
}

export interface BranchAnalysis {
  ref: string;
  sha: string;
  comparedToRef: string;
  comparedToSha: string;
  comparedToLabel: string;
  summary: string;
  highlights: string[];
  tags: string[];
  aiPowered: boolean;
  aiProvider?: string;
  aiModel?: string;
  usedScreenshots: boolean;
  fallbackReason?: string;
  createdAt: string;
}

export interface BranchNode {
  /** 分支名；特殊值 '__working__' 表示当前工作区（含未提交改动） */
  ref: string;
  /** 中文展示名 */
  label: string;
  sha: string;
  shortSha: string;
  subject: string;
  author: string;
  date: string;
  relativeDate: string;
  isWorkingTree: boolean;
  isCurrent: boolean;
  isBase: boolean;
  /** 竖向树父分支名；主干为 null */
  parentBranch: string | null;
  /** 与父分支/主干的分叉点 SHA */
  mergeBaseSha: string | null;
  mergeBaseShortSha: string | null;
  ahead: number;
  behind: number;
  aheadOfParent: number;
  /** 竖向树轨道编号：0 为主干，>=1 为子轨道 */
  lane: number;
  colorIndex: number;
  changedFilesCount: number;
  changedFrontendFilesCount: number;
  changedFiles: ChangedFileStat[];
  recentCommits: CommitBrief[];
  dirtyFilesCount?: number;
  thumbnailUrl?: string | null;
  aiSummary?: string | null;
  aiAnalysis?: BranchAnalysis | null;
}

export type InstanceStatus =
  | 'idle'
  | 'preparing'
  | 'installing'
  | 'starting'
  | 'ready'
  | 'error'
  | 'stopped';

export interface PreviewInstance {
  id: string;
  ref: string;
  sha: string;
  label: string;
  status: InstanceStatus;
  statusMessage: string;
  upstreamPort: number | null;
  proxyPort: number | null;
  previewUrl: string | null;
  worktreePath: string | null;
  startedAt: number;
  lastUsedAt: number;
  error?: string | null;
  logs: string[];
}

export interface RepoTreeResponse {
  repoPath: string;
  repoHash: string;
  repoName: string;
  baseBranch: string;
  currentBranch: string;
  framework: 'vite' | 'nextjs' | 'nuxt' | 'unknown';
  packageManager: 'pnpm' | 'npm' | 'yarn' | 'bun';
  detectedDevCommand: string;
  /** 主干分支的一级父提交列表（按时间由新到旧），用于竖向主线分叉段定位 */
  trunkCommits?: CommitBrief[];
  branches: BranchNode[];
  instances: Record<string, PreviewInstance>;
}

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type AnnotationCategory =
  | '新增'
  | '样式调整'
  | '文案变更'
  | '布局移动'
  | '删除'
  | '综合改动';

export interface AnnotatedRegion {
  id: number;
  box: BoundingBox;
  /** 0..1 归一化坐标，供前端响应式叠层渲染 */
  normBox: BoundingBox;
  diffPixels: number;
  diffRatio: number;
  category: AnnotationCategory;
  title: string;
  description: string;
  beforeDesc?: string;
  afterDesc?: string;
  relatedFiles: string[];
  domHints: string[];
}

export interface AnnotationResult {
  cacheKey: string;
  cached: boolean;
  aiPowered: boolean;
  aiProvider?: string;
  aiFallbackReason?: string;
  baseRef: string;
  baseSha: string;
  targetRef: string;
  targetSha: string;
  route: string;
  viewport: { width: number; height: number };
  imageSize: { width: number; height: number };
  baseImageUrl: string;
  targetImageUrl: string;
  diffImageUrl: string;
  annotatedImageUrl: string;
  totalDiffRatio: number;
  summary: string;
  highlights: string[];
  regions: AnnotatedRegion[];
  changedFiles: ChangedFileStat[];
  createdAt: string;
}

export type AiProviderType = 'openai' | 'gemini' | 'anthropic' | 'none';

export interface AiConfigInput {
  provider: AiProviderType;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  autoAnalyzeNewBranches?: boolean;
}

export interface AiConfigPublic {
  provider: AiProviderType;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  autoAnalyzeNewBranches: boolean;
}

export interface RepoOverrideConfig {
  devCommand?: string;
  installCommand?: string;
  copyFiles?: string[];
  baseBranch?: string;
  defaultRoute?: string;
  maxConcurrentInstances?: number;
}

export interface RecentRepoItem {
  path: string;
  name: string;
  lastOpenedAt: string;
}

export interface AgentConfig {
  codexModel: string;
  maxConcurrentTasks?: number;
  timeoutMinutes?: number;
}

export interface AppConfigResponse {
  activeRepoPath: string | null;
  recentRepos: RecentRepoItem[];
  repoConfig: RepoOverrideConfig;
  ai: AiConfigPublic;
  chromePath: string | null;
  agent?: AgentConfig;
}

export interface BranchDiffResponse {
  baseRef: string;
  targetRef: string;
  files: ChangedFileStat[];
  selectedFile?: string;
  patch: string;
}

export interface CompareTarget {
  route: string;
  label: string;
  reason: string;
  noLogin: boolean;
  changedFiles: string[];
  score: number;
}

export interface CompareTargetsResponse {
  baseRef: string;
  targetRef: string;
  recommendedRoute: string;
  targets: CompareTarget[];
  hasSavedSession: boolean;
}

export interface RepoSessionData {
  cookies: Record<string, string>;
  localStorage: Record<string, string>;
  sessionStorage: Record<string, string>;
  updatedAt: string;
}

export interface BatchSnapshotItem {
  ref: string;
  sha: string;
  status: 'ok' | 'error';
  thumbnailUrl?: string;
  error?: string;
}

export interface SseEventPayload {
  type:
    | 'instance:update'
    | 'instance:log'
    | 'ai:progress'
    | 'snapshot:update'
    | 'analysis:update'
    | 'repo:update'
    | 'task:update'
    | 'task:log';
  data: unknown;
}

export interface BranchDeletePlan {
  ref: string;
  sha: string;
  isMerged: boolean;
  hasRemote: boolean;
  remoteRef?: string;
  worktrees: string[];
  cacheDirs: string[];
  runningInstance: boolean;
  warnings: string[];
}

export interface BranchDeleteRequest {
  ref: string;
  deleteRemote?: boolean;
  force?: boolean;
}

export interface BranchDeleteResult {
  ref: string;
  sha: string;
  deleted: string[];
  undoToken: string;
  warnings?: string[];
}

export interface BranchUndoDeleteResult {
  ref: string;
  sha: string;
  restored: true;
  remoteRef?: string;
  remoteSha?: string;
  suggestedPushCommand?: string;
  note?: string;
}

export interface StaleBranchItem {
  ref: string;
  reason: '已合并' | '长期未更新' | '严重落后主干';
  detail: string;
  lastCommitDate: string;
}

export type TaskKind = 'visual-fix' | 'code-change' | 'cleanup' | 'review';

export type TaskStatus =
  | 'draft'
  | 'planning'
  | 'awaiting'
  | 'running'
  | 'committing'
  | 'verifying'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'interrupted'
  | 'accepted'
  | 'rejected';

export interface PickedElement {
  selector: string;
  domPath: string;
  tag: string;
  text: string;
  rect: BoundingBox;
  styles: Record<string, string>;
  source?: {
    file: string;
    line: number;
    column?: number;
    component?: string;
  };
}

export interface TaskContext {
  route?: string;
  viewport?: { width: number; height: number };
  regions?: AnnotatedRegion[];
  screenshots?: string[];
  pickedElements?: PickedElement[];
  relatedFiles?: string[];
  compareWith?: string;
}

export interface AgentTask {
  id: string;
  repoHash: string;
  kind: TaskKind;
  title: string;
  instruction: string;
  sourceRef: string;
  sourceSha?: string;
  taskBranch: string;
  worktreePath: string | null;
  context: TaskContext;
  mode: 'plan-first' | 'direct';
  agent: 'codex';
  status: TaskStatus;
  codexSessionId?: string;
  codexPid?: number | null;
  processExitConfirmed?: boolean;
  plan?: string;
  resultSummary?: string;
  changedFiles?: ChangedFileStat[];
  verification?: AnnotationResult;
  error?: string | null;
  cleanupError?: string | null;
  notes?: string | null;
  needsHuman?: string | null;
  /** 单调递增持久化版本号，每次落盘 +1（向后兼容旧数据） */
  version?: number;
  createdAt: string;
  updatedAt: string;
}

export interface AgentEventBrief {
  /** 单任务内单调递增事件序号，写入 events.jsonl 时分配（向后兼容旧数据） */
  seq?: number;
  ts: string;
  kind: 'thinking' | 'command' | 'file_change' | 'message' | 'error' | 'status';
  text: string;
}

export interface CreateTaskRequest {
  kind: TaskKind;
  title?: string;
  instruction: string;
  sourceRef: string;
  mode?: 'plan-first' | 'direct';
  context?: Partial<TaskContext>;
  annotationCacheKey?: string;
}

export interface AgentStatusResponse {
  codex: {
    installed: boolean;
    version?: string;
    model: string;
  };
}
