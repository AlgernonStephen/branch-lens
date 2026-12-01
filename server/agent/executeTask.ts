import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { saveBranchReport } from '../store/branchReportStore.js';
import { renderBranchReportMarkdown } from '../store/branchReportMarkdown.js';
import { chooseBaseBranch, git, inspectRepo } from '../git/tree.js';
import { isCurrentProcessRuntimeLive } from '../mcp/runtime.js';
import type { AgentEventBrief, AgentTask, BranchChangeReport, CodexSessionMode, PickedElement, TaskCompletionIntent, TaskStatus, TaskVerification } from '../types.js';
import type { TaskRunnerOptions } from './taskRunner.js';
import type { CodexRunOutcome, CodexStructuredResult } from './adapters/codex.js';
import { CANCELLABLE_TASK_STATUSES } from './stateMachine.js';
import { generateContextBundle } from './contextBundle.js';
import { getPromptFilePath } from './prompts/loader.js';
import { buildTaskPrompt, existingImages, formatPlanMarkdown, type ExecutionStage } from './taskPrompts.js';
import {
    commitFollowUpWorkspace, commitTaskWorkspace, createTaskWorktree, TaskWorkspaceError, verifyWorktreeReadOnlyAndDiscard
} from './taskWorkspace.js';
import { skippedVerification, verifyTask } from './verify.js';

export interface QueuedTaskEntry {
    stage: ExecutionStage;
    repoPath: string;
    repoHash: string;
    taskId: string;
    annotationCacheKey?: string;
    pickedElements?: PickedElement[];
    followUpMessage?: string;
    attachVerification?: boolean;
    expectedOldBranchSha?: string;
}

function sessionForStage(task: AgentTask, stage: ExecutionStage): { sessionAction: CodexSessionMode; resumeSessionId?: string } {
    if (task.codexSessionId && (stage === 'execute' || stage === 'follow-up'
        || (stage === 'plan' && (task.sessionMode === 'fork' || task.sessionMode === 'resume')))) {
        return { sessionAction: 'resume', resumeSessionId: task.codexSessionId };
    }
    if ((stage === 'plan' || stage === 'direct') && !task.codexSessionId && !task.usedSessionMode
        && (task.sessionMode === 'fork' || task.sessionMode === 'resume') && task.baseSessionId) {
        return { sessionAction: task.sessionMode, resumeSessionId: task.baseSessionId };
    }
    return { sessionAction: 'new' };
}

function sessionAfterRun(task: AgentTask, action: CodexSessionMode, outcome: CodexRunOutcome) {
    // 回退后旧线程不再代表任务当前会话，即使新 CLI 没有输出线程 ID。
    if (outcome.fallbackReason) {
        return { usedSessionMode: 'new' as const, codexSessionId: outcome.codexSessionId };
    }
    return {
        usedSessionMode: action === 'resume' && task.codexSessionId
            ? task.usedSessionMode ?? outcome.usedSessionMode
            : outcome.usedSessionMode,
        codexSessionId: outcome.codexSessionId ?? (action === 'resume' ? task.codexSessionId : undefined)
    };
}

interface TaskLifecycle {
    lock<T>(action: () => Promise<T>): Promise<T>;
    update(patch: Partial<AgentTask>, message?: string): Promise<AgentTask>;
    cleanup(worktree: string): Promise<{ worktreePath: string | null; cleanupError: string | null }>;
    isCancelling(): boolean;
}

async function detectTypecheckCommand(repoPath: string): Promise<string> {
    try {
        const pkg = JSON.parse(await fs.readFile(path.join(repoPath, 'package.json'), 'utf8')) as {
            scripts?: Record<string, string>;
        };
        if (pkg.scripts?.typecheck)
            return 'npm run typecheck';
        if (pkg.scripts?.build)
            return 'npm run build';
    }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return 'npm run typecheck';
}

/**
 * 优先采用当前轮次的结构化结果，缺失的字段由 MCP `complete_task` 补充。
 */
function mergeTaskOutcome(
    structured?: CodexStructuredResult,
    intent?: TaskCompletionIntent | null
): { summary: string | null; notes: string | null; needsHuman: string | null } {
    const structuredSummary = structured?.summary?.trim() ?? '';
    const intentSummary = intent?.summary?.trim() ?? '';
    const summary = structuredSummary || intentSummary || null;

    const structuredNotes = structured?.notes?.trim() ?? '';
    const noteParts: string[] = [];
    if (structuredNotes) {
        noteParts.push(structuredNotes);
    }
    if (structuredSummary && intentSummary && !structuredSummary.includes(intentSummary)) {
        noteParts.push(`MCP 完成补充：${intentSummary}`);
    }
    const notes = noteParts.length > 0 ? noteParts.join('\n\n') : null;

    const structuredNeedsHuman = structured?.needsHuman?.trim() ?? '';
    const intentNeedsHuman = intent?.needsHuman?.trim() ?? '';
    let needsHuman: string | null = null;
    if (
        structuredNeedsHuman
        && intentNeedsHuman
        && !structuredNeedsHuman.includes(intentNeedsHuman)
    ) {
        needsHuman = `${structuredNeedsHuman}\n（MCP 补充：${intentNeedsHuman}）`;
    }
    else {
        needsHuman = structuredNeedsHuman || intentNeedsHuman || null;
    }

    return { summary, notes, needsHuman };
}

async function runAutoVerification(
    options: TaskRunnerOptions,
    repoPath: string,
    hash: string,
    taskId: string,
    verifyingTask: AgentTask
): Promise<TaskVerification> {
    if (!options.pool && !options.verifyAnnotateFn && (verifyingTask.context.regions?.length ?? 0) > 0) {
        return skippedVerification('预览实例池未初始化，已跳过自动视觉验收');
    }
    try {
        return await verifyTask(repoPath, verifyingTask, {
            pool: options.pool!,
            store: options.store,
            sessionStore: options.sessionStore,
            annotateFn: options.verifyAnnotateFn,
            discoverRoutesFn: options.verifyDiscoverRoutesFn,
            checkOtherRoutes: options.verifyCheckOtherRoutes,
            onProgress: (message) => {
                void options.taskStore.appendEvent(
                    hash,
                    taskId,
                    JSON.stringify({ type: 'branch_lens.verify', message }),
                    { ts: new Date().toISOString(), kind: 'status', text: message }
                ).then((stored) => {
                    options.bus.emit({ type: 'task:log', data: { taskId, event: stored } });
                }).catch(error => console.error('记录验收进度失败：', error));
            }
        });
    }
    catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        return skippedVerification(`自动视觉验收执行失败：${detail}`, false);
    }
}

export async function executeTask(entry: QueuedTaskEntry, options: TaskRunnerOptions, lifecycle: TaskLifecycle) {
    const { taskStore, createWorktreeFn: createWorkspace = createTaskWorktree } = options;
    const { stage, repoPath, repoHash: hash, taskId, annotationCacheKey } = entry;
    let worktreePath: string | null = null;
    let currentCodexPid: number | null = null;
    let processExitConfirmed = true;
    let untrackedCopiedFiles: string[] = [];
    // 追问阶段失败时如果原任务分支已存在，切勿删除仍被后续采纳/拒绝使用的 worktree
    const preserveWorktreeOnFailure = stage === 'follow-up';

    const save = (patch: Partial<AgentTask>, message?: string) => lifecycle.lock(() => lifecycle.update(patch, message));
    const finishEarly = async (
        status: 'failed' | 'cancelled', error = '任务已取消', patch: Partial<AgentTask> = {}, timeline?: string
    ) => {
        let cleanup: { worktreePath: string | null; cleanupError: string | null } = { worktreePath, cleanupError: null };
        if (worktreePath && !processExitConfirmed) {
            cleanup.cleanupError = `进程退出状态未确认，已保留临时工作区：${error}`;
        }
        else if (worktreePath && !preserveWorktreeOnFailure) {
            cleanup = await lifecycle.cleanup(worktreePath);
        }
        await save({ ...cleanup, status, error, codexPid: currentCodexPid, processExitConfirmed, ...patch },
            timeline ?? (status === 'cancelled' ? '任务已取消' : undefined));
    };

    const emitEvent = async (rawLine: string, brief: AgentEventBrief) => {
        const stored = await taskStore.appendEvent(hash, taskId, rawLine, brief);
        options.bus.emit({
            type: 'task:log',
            data: { taskId, event: stored }
        });
    };

    try {
        // 1. 进入活跃状态（在 task:<id> 锁内完成状态迁移检查）
        const targetActiveStatus: TaskStatus = stage === 'plan' ? 'planning' : 'running';
        const started = await lifecycle.lock(async () => {
            const current = await taskStore.get(hash, taskId);
            if (!current || lifecycle.isCancelling() || current.status === 'cancelled') {
                if (current && current.status !== 'cancelled' && CANCELLABLE_TASK_STATUSES.has(current.status)) {
                    await lifecycle.update({
                        status: 'cancelled',
                        processExitConfirmed: true,
                        error: '任务已取消'
                    }, '任务已取消');
                }
                return null;
            }
            return lifecycle.update(
                {
                    status: targetActiveStatus,
                    error: null,
                    cleanupError: null,
                    processExitConfirmed: true,
                    ...(targetActiveStatus === 'running' ? { completionIntent: null } : {})
                },
                current.status === targetActiveStatus ? undefined : (targetActiveStatus === 'planning' ? '开始生成修改方案' : '开始执行任务')
            );
        });
        if (!started) {
            return;
        }
        let task = started;
        worktreePath = task.worktreePath;
        untrackedCopiedFiles = task.untrackedCopiedFiles || [];

        const pubConfig = await options.store.public();
        const agentConfig = pubConfig.agent;
        const enableMcp = agentConfig.enableMcp !== false && await isCurrentProcessRuntimeLive();
        if (!enableMcp && agentConfig.enableMcp !== false) {
            await emitEvent(
                JSON.stringify({ type: 'branch_lens.mcp_skipped', reason: 'runtime_not_listening' }),
                { ts: new Date().toISOString(), kind: 'status', text: 'MCP 未启用：主服务未监听' }
            );
        }

        // 2. 确保独立 detached worktree 存在（plan/direct 创建，approve/reject-plan/follow-up 复用）
        if (!worktreePath) {
            const workspace = await createWorkspace(
                repoPath,
                taskId,
                task.sourceRef,
                pubConfig.repoConfig.copyFiles,
                { sourceSha: task.sourceSha }
            );
            worktreePath = workspace.worktreePath;
            untrackedCopiedFiles = workspace.untrackedCopiedFiles;
            task = await save({
                worktreePath,
                sourceSha: workspace.sourceSha,
                untrackedCopiedFiles
            });
        }

        if (lifecycle.isCancelling()) {
            await finishEarly('cancelled');
            return;
        }

        // 3. 确保 context.md 与批注图片就绪（仅写入 <taskDir>，不污染 worktree）
        const typecheckCommand = await detectTypecheckCommand(repoPath);
        const taskDir = taskStore.taskDir(hash, taskId);
        const contextMdPath = path.join(taskDir, 'context.md');
        let screenshots = await existingImages(task.context.screenshots);

        const hasContextFile = existsSync(contextMdPath);
        const needsContextBundle = !hasContextFile || stage === 'direct' || (stage === 'plan' && !task.plan);
        let baseBranch: string;
        if (needsContextBundle) {
            const treeInfo = await inspectRepo(repoPath, pubConfig.repoConfig.baseBranch);
            baseBranch = treeInfo.baseBranch;
            const sourceNode = treeInfo.branches.find(b => b.ref === task.sourceRef);
            const bundle = await generateContextBundle({
                task,
                taskDir,
                repoPath,
                sourceShortSha: (task.sourceSha || '').slice(0, 7) || 'HEAD',
                framework: treeInfo.framework,
                packageManager: treeInfo.packageManager,
                devCommand: pubConfig.repoConfig.devCommand || treeInfo.detectedDevCommand,
                typecheckCommand,
                changedFiles: sourceNode?.changedFiles || [],
                pickedElements: entry.pickedElements,
                annotationCacheKey
            });
            screenshots = bundle.screenshots;
            task = await save({
                context: {
                    ...task.context,
                    regions: bundle.regions,
                    screenshots: bundle.screenshots,
                    ...(task.context.pickedElements !== undefined
                        ? { pickedElements: bundle.pickedElements }
                        : {})
                }
            });
        }

        else {
            const [branches, current] = await Promise.all([
                git(repoPath, 'for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads'),
                git(repoPath, 'branch', '--show-current')
            ]);
            baseBranch = chooseBaseBranch(branches.split('\n').filter(Boolean), current, pubConfig.repoConfig.baseBranch);
        }

        const session = sessionForStage(task, stage);
        const prompt = await buildTaskPrompt({
            stage, task, contextMdPath, screenshots, typecheckCommand, baseBranch,
            followUpMessage: entry.followUpMessage, attachVerification: entry.attachVerification, enableMcp
        });
        const planning = stage === 'plan';
        const schemaPath = await getPromptFilePath(planning ? 'plan.schema.json' : 'result.schema.json');
        if (lifecycle.isCancelling()) {
            await finishEarly('cancelled');
            return;
        }

        const outcome = await options.adapter.run({
            ...prompt,
            ...session,
            fallbackPrompt: prompt.fallbackPrompt ?? (session.resumeSessionId ? prompt.prompt : undefined),
            fallbackImages: prompt.fallbackImages ?? (session.resumeSessionId ? prompt.images : undefined),
            taskId, repoPath, title: task.title, worktreePath, enableMcp, schemaPath,
            sandbox: planning || task.kind === 'review' ? 'read-only' : 'workspace-write',
            model: task.modelOverride || agentConfig.codexModel,
            reasoningEffort: task.reasoningEffortOverride || agentConfig.codexReasoningEffort,
            resultPath: planning ? taskStore.planFilePath(hash, taskId) : taskStore.resultFilePath(hash, taskId),
            timeoutMs: options.timeoutMs ?? (agentConfig.timeoutMinutes ?? 20) * 60_000,
            cancelGraceMs: options.cancelGraceMs,
            onPid: async pid => {
                currentCodexPid = pid;
                processExitConfirmed = false;
                await save({ codexPid: pid, processExitConfirmed: false });
            },
            onSessionId: async codexSessionId => {
                await save({ codexSessionId });
            },
            onEvent: emitEvent
        });
        currentCodexPid = outcome.codexPid ?? currentCodexPid;
        processExitConfirmed = outcome.processExitConfirmed;
        const sessionUpdate = sessionAfterRun(task, session.sessionAction, outcome);
        task = await save(sessionUpdate);
        const processInfo = {
            codexPid: currentCodexPid,
            processExitConfirmed,
            ...sessionUpdate
        };
        if (!processExitConfirmed || outcome.terminationFailed) {
            const error = outcome.error || '终止 Codex 进程树失败，已保留临时工作区';
            await save({
                ...processInfo, status: 'failed', worktreePath, error, cleanupError: error, processExitConfirmed: false
            });
            return;
        }
        if (outcome.status === 'cancelled' || lifecycle.isCancelling()) {
            await finishEarly('cancelled', undefined, processInfo);
            return;
        }
        if (outcome.status === 'failed') {
            await finishEarly('failed', outcome.error || (planning ? '方案生成失败' : 'Codex 执行失败'), processInfo);
            return;
        }

        if (planning) {
            // 强制只读约束断言：方案阶段结束后 worktree 必须保持干净，否则丢弃改动并判定失败
            const roCheck = await verifyWorktreeReadOnlyAndDiscard(worktreePath, untrackedCopiedFiles);
            if (!roCheck.clean) {
                const fileSummary = roCheck.dirtyFiles.slice(0, 8).join('、');
                const violationMsg = `方案阶段违反只读约束：Codex 在分析阶段修改了工作区文件（${fileSummary || '存在未提交改动'}），已丢弃全部改动并中止任务，请重新发起。`;
                await emitEvent(
                    JSON.stringify({ type: 'branch_lens.readonly_violation', files: roCheck.dirtyFiles }),
                    { ts: new Date().toISOString(), kind: 'error', text: violationMsg }
                );
                await finishEarly('failed', violationMsg, processInfo, '方案阶段违反只读约束');
                return;
            }

            const planMarkdown = formatPlanMarkdown(
                outcome.planStructured,
                outcome.structured?.summary
            );

            // 在 task:<id> 锁内做最终取消边界检查后再进入 awaiting
            const finalAwaiting = await lifecycle.lock(async () => {
                const latest = await taskStore.get(hash, taskId);
                if (lifecycle.isCancelling() || latest?.status === 'cancelled') {
                    return null;
                }
                return lifecycle.update(
                    {
                        status: 'awaiting',
                        plan: planMarkdown,
                        planStructured: outcome.planStructured,
                        ...processInfo,
                        error: null
                    },
                    '方案已生成，等待用户确认'
                );
            });
            if (!finalAwaiting) {
                await finishEarly('cancelled');
            }
            return;
        }

        // 确认 Codex 进程退出后，读取运行期经由 MCP complete_task 记录的 completionIntent 并与 -o 结构化结果合并
        const latestAfterExec = await taskStore.get(hash, taskId);
        const merged = mergeTaskOutcome(outcome.structured, latestAfterExec?.completionIntent);

        // 审查期间可取消，清理完成后再持锁写入最终状态。
        if (task.kind === 'review') {
            const cleanup = await lifecycle.cleanup(worktreePath);
            await lifecycle.lock(async () => {
                const latest = await taskStore.get(hash, taskId);
                if (latest?.status === 'cancelled') return;
                const cancelled = lifecycle.isCancelling();
                await lifecycle.update({
                    ...cleanup, ...processInfo, taskBranch: '',
                    ...(cancelled ? { status: 'cancelled', error: '任务已取消' } : {
                        status: 'done', resultSummary: merged.summary || '审查已完成',
                        notes: merged.notes, needsHuman: merged.needsHuman
                    })
                }, cancelled ? '审查任务已取消' : '只读审查完成');
            });
            return;
        }

        // 持仓库锁进入 committing 后，取消请求将得到 409。
        const commitHooks = {
            beforeLockCheck: async () => options.commitHooks?.beforeLockCheck?.(taskId),
            tryBeginCommit: () => lifecycle.lock(async () => {
                const latest = await taskStore.get(hash, taskId);
                if (lifecycle.isCancelling() || latest?.status === 'cancelled') {
                    return false;
                }
                await lifecycle.update({
                    status: 'committing',
                    codexPid: currentCodexPid,
                    processExitConfirmed: true
                }, '正在提交修改到任务分支');
                return true;
            }),
            duringCommit: async () => options.commitHooks?.duringCommit?.(taskId)
        };

        const commitRes = stage === 'follow-up'
            ? await commitFollowUpWorkspace(
                repoPath,
                worktreePath,
                task.taskBranch,
                entry.expectedOldBranchSha || task.taskBranchSha || '',
                task.sourceRef,
                entry.followUpMessage || task.title,
                untrackedCopiedFiles,
                commitHooks
            )
            : await commitTaskWorkspace(
                repoPath,
                worktreePath,
                task.taskBranch,
                task.title,
                untrackedCopiedFiles,
                commitHooks
            );

        if (commitRes.cancelledBeforeCommit) {
            await finishEarly('cancelled', undefined, {
                ...processInfo, ...(stage === 'follow-up' ? {} : { taskBranch: '' })
            });
            return;
        }

        if (!commitRes.hasChanges && stage !== 'follow-up') {
            const cleanup = await lifecycle.cleanup(worktreePath);
            const skipReason = '未产生代码改动，已跳过视觉验收';
            await save({
                status: 'done',
                ...cleanup, ...processInfo,
                taskBranch: '',
                taskBranchSha: null,
                changedFiles: [],
                resultSummary: merged.summary
                    ? `${merged.summary}（未产生代码改动）`
                    : '未产生代码改动',
                verification: skippedVerification(skipReason),
                notes: merged.notes,
                needsHuman: merged.needsHuman
            }, '未产生代码改动');
            return;
        }

        if (commitRes.commitSha && commitRes.taskBranch) {
            try {
                const paths = commitRes.changedFiles.map(file => file.path);
                const overview = merged.summary || `已更新 ${paths.length} 个文件。`;
                const content = {
                    headline: task.title, overview,
                    plainChanges: [{ title: task.title, whatChanged: overview, userImpact: task.planStructured?.summary || overview,
                        category: task.kind === 'visual-fix' ? '问题修复' : '体验与逻辑优化', relatedFiles: paths }],
                    contractChanges: [], risks: task.planStructured?.risks ?? [],
                    attentionPoints: [merged.notes, merged.needsHuman].filter(note => note !== null),
                    affectedRoutes: task.context.route ? [task.context.route] : []
                } satisfies Partial<BranchChangeReport>;
                const files = commitRes.changedFiles.map(f => `- ${f.path}（+${f.additions} / -${f.deletions}）`);
                const markdown = [renderBranchReportMarkdown(content), '## 已提交文件', '', ...files,
                    ...(task.planStructured ? ['', '## 任务方案', '', formatPlanMarkdown(task.planStructured)] : [])].join('\n');
                await saveBranchReport(repoPath, {
                    ...content, markdown, source: 'task', agentName: 'Codex (BranchLens)', ref: commitRes.taskBranch,
                    headSha: commitRes.commitSha, baseRef: task.sourceRef, baseSha: task.sourceSha
                });
            } catch (error) {
                console.error(`任务 ${taskId} 已提交，分支说明保存失败`, error);
            }
        }

        // 提交完成后释放仓库锁，再执行自动视觉验收。
        const followUps = stage === 'follow-up' && task.followUps?.length ? [...task.followUps] : undefined;
        if (followUps) {
            followUps[followUps.length - 1] = {
                ...followUps[followUps.length - 1], outcomeSummary: merged.summary ?? undefined,
                commitSha: commitRes.hasChanges ? commitRes.commitSha : undefined
            };
        }
        const verifyingTask = await save({
            status: 'verifying',
            taskBranch: commitRes.taskBranch || task.taskBranch,
            taskBranchSha: commitRes.commitSha || task.taskBranchSha || null,
            changedFiles: commitRes.changedFiles,
            ...processInfo,
            ...(followUps ? { followUps } : {}),
            cleanupError: null,
            resultSummary: merged.summary || `已完成修改并更新任务分支 ${commitRes.taskBranch || task.taskBranch}`,
            notes: merged.notes,
            needsHuman: merged.needsHuman
        }, '开始自动视觉验收');

        const verification = await runAutoVerification(options, repoPath, hash, taskId, verifyingTask);

        await lifecycle.lock(async () => {
            const latest = await taskStore.get(hash, taskId);
            if (lifecycle.isCancelling() || latest?.status === 'cancelled') {
                if (latest && latest.status !== 'cancelled') {
                    await lifecycle.update({
                        status: 'cancelled',
                        verification,
                        error: '任务已取消'
                    }, '验收阶段任务已取消');
                }
                return;
            }
            await lifecycle.update({
                status: 'done',
                verification
            }, verification.skipped ? '已完成（已跳过视觉验收）' : verification.passed ? '视觉验收通过' : '视觉验收发现待改进项');
        });

        await options.commitHooks?.beforeRepoMutated?.(taskId);

        try {
            await options.onRepoMutated?.(repoPath);
        }
        catch (error) {
            console.error('任务完成后广播 repo:update 失败：', error);
        }
    }
    catch (error) {
        const status = lifecycle.isCancelling() ? 'cancelled' : 'failed';
        const message = status === 'cancelled' ? '任务已取消' : (error instanceof Error ? error.message : String(error));
        if (error instanceof TaskWorkspaceError && error.worktreePath) {
            await save({ status, error: message, worktreePath: error.worktreePath, cleanupError: error.cleanupError || error.message,
                codexPid: currentCodexPid, processExitConfirmed });
            return;
        }
        await finishEarly(status, message);
    }
}
