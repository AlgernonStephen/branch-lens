import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { findChrome } from '../ai/capture.js';
import { aiTransportCacheParts, isAiConfigured } from '../ai/apiConfig.js';
import type { AgentAdapterInput } from '../agent/adapters/types.js';
import type { AppContext } from '../context.js';
import { git } from '../git/tree.js';
import type { DoctorCheck, DoctorResponse } from '../types.js';
import { APP_VERSION } from '../version.js';

const exec = promisify(execFile);
type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';
const doctorCache = new WeakMap<object, Map<string, { report: DoctorResponse; expiresAt: number }>>();

async function detectPackageManager(dir: string): Promise<PackageManager> {
    for (const [file, manager] of [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun']] as const) {
        if (await fs.access(path.join(dir, file)).then(() => true, (error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
            throw error;
        })) return manager;
    }
    return 'npm';
}

export interface DoctorProbes {
    platform?: NodeJS.Platform;
    nodeVersion?: string;
    commandVersion?: (command: 'git' | PackageManager) => Promise<string | null>;
    gitRoot?: (cwd: string) => Promise<string | null>;
    gitHasCommits?: (repoRoot: string) => Promise<boolean>;
    chrome?: () => Promise<string | null>;
}

export async function buildDoctorReport(
    ctx: Pick<AppContext, 'cwd' | 'store'> & Partial<Pick<AppContext, 'agentRegistry'>> & {
        codexAdapter: AgentAdapterInput;
    },
    probes: DoctorProbes = {},
    opts?: { refresh?: boolean }
): Promise<DoctorResponse> {
    const platform = probes.platform ?? process.platform;
    const nodeVersion = probes.nodeVersion ?? process.versions.node;
    const { cwd, store, codexAdapter, agentRegistry } = ctx;
    const configuredChrome = process.env.BRANCH_LENS_CHROME_PATH;
    const cacheable = Object.keys(probes).length === 0;
    const [{ activeRepoPath, agent }, ai, chromeStat] = await Promise.all([
        store.read(), store.effectiveAi(), cacheable && configuredChrome ? fs.stat(configuredChrome).catch(() => undefined) : undefined
    ]);
    const cacheKey = JSON.stringify([cwd, activeRepoPath, platform, process.env.PATH,
        process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA, configuredChrome,
        chromeStat?.ino, chromeStat?.mode, chromeStat?.ctimeMs, ai.provider, isAiConfigured(ai), ...aiTransportCacheParts(ai),
        agent.defaultAgent, agent.agents, agent.codexModel, agent.codexReasoningEffort]);
    let cache = cacheable ? doctorCache.get(agentRegistry ?? codexAdapter) : undefined;
    if (cacheable && !cache) {
        cache = new Map();
        doctorCache.set(agentRegistry ?? codexAdapter, cache);
    }
    const hit = cache?.get(cacheKey);
    if (!opts?.refresh && hit && hit.expiresAt > Date.now()) return structuredClone(hit.report);

    const commandVersion = probes.commandVersion ?? (async command => {
        // Windows 的包管理器常通过 .cmd 启动，命令名来自固定白名单。
        const windowsWrapper = platform === 'win32' && command !== 'git' && command !== 'bun';
        try {
            const { stdout } = await exec(windowsWrapper ? 'cmd.exe' : command,
                windowsWrapper ? ['/d', '/c', command, '--version'] : ['--version'], { shell: false, timeout: 3000 });
            return stdout.trim();
        }
        catch {
            return null; // 命令不存在、无法执行或超时均表示环境检查未通过。
        }
    });
    const gitRoot = probes.gitRoot ?? (async cwd => {
        try {
            return await git(cwd, 'rev-parse', '--show-toplevel');
        }
        catch (error) {
            const { code } = error as { code?: number | string };
            if (code === 128 || code === 'ENOENT' || code === 'ENOTDIR') return null;
            throw error;
        }
    });
    const gitHasCommits = probes.gitHasCommits ?? (async repoRoot => {
        try {
            await git(repoRoot, 'rev-parse', '--verify', 'HEAD');
            return true;
        }
        catch (error) {
            const { code } = error as { code?: number | string };
            if (code === 128 || code === 'ENOENT' || code === 'ENOTDIR') return false;
            throw error;
        }
    });
    const gitAndManager = async () => {
        const gitVersion = await commandVersion('git');
        const [cwdRepoPath, activeGitRoot] = gitVersion
            ? await Promise.all([gitRoot(cwd), activeRepoPath === cwd || !activeRepoPath ? null : gitRoot(activeRepoPath)])
            : [null, null];
        const activeRepoValid = !!(activeRepoPath === cwd ? cwdRepoPath : activeGitRoot);
        const managerProbe = async () => {
            const manager = await detectPackageManager((activeRepoValid && activeRepoPath) || cwdRepoPath || cwd);
            return { manager, managerVersion: await commandVersion(manager) };
        };
        const [cwdHasGitCommits, manager] = await Promise.all([cwdRepoPath ? gitHasCommits(cwdRepoPath) : false, managerProbe()]);
        return { gitVersion, cwdRepoPath, cwdHasGitCommits, activeRepoValid, ...manager };
    };
    const [{ gitVersion, cwdRepoPath, cwdHasGitCommits, activeRepoValid, manager, managerVersion }, chrome, status] = await Promise.all([
        gitAndManager(),
        (probes.chrome ?? findChrome)(),
        agentRegistry ? agentRegistry.buildStatusResponse(agent)
            : codexAdapter.detect().then(codex => ({ codex }))
    ]);
    const { codex } = status;
    const nodeSupported = Number(nodeVersion.split('.')[0]) >= 20;
    const aiReady = isAiConfigured(ai) || (ai.provider === 'codex-agent' && codex.installed);
    const invalidChrome = !!configuredChrome && configuredChrome !== chrome;
    const chromeDetail = chrome ? `已找到浏览器，路径为 ${chrome}`
        : '未找到 Chrome 或 Chromium。代码差异、AI 总结、开发历程和双预览仍可使用。截图与视觉批注需要安装 Chrome 或 Chromium，也可设置 BRANCH_LENS_CHROME_PATH。';
    let repoCheck: DoctorCheck;
    if (activeRepoValid) {
        repoCheck = { id: 'repo', status: 'ok', detail: `当前仓库为 ${activeRepoPath}` };
    } else if (activeRepoPath) {
        let detail = '当前选中的路径不是可用的 Git 仓库，请重新选择。';
        if (cwdRepoPath) {
            detail += cwdHasGitCommits ? `可选用 ${cwdRepoPath}` : `启动目录 ${cwdRepoPath} 尚无提交。`;
        }
        repoCheck = { id: 'repo', status: 'warn', detail };
    } else if (cwdRepoPath && cwdHasGitCommits) {
        repoCheck = { id: 'repo', status: 'ok', detail: `启动目录位于 Git 仓库 ${cwdRepoPath}` };
    } else if (cwdRepoPath) {
        const fixCommand = 'git add . && git commit -m "init"';
        repoCheck = { id: 'repo', status: 'warn', fixCommand,
            detail: `启动目录 ${cwdRepoPath} 刚初始化 Git，还没有第一条提交。请先在该目录执行 ${fixCommand} 创建首次提交，然后就能读取分支。` };
    } else {
        repoCheck = { id: 'repo', status: 'warn',
            detail: '当前未选择 Git 仓库。请在界面中选择仓库，或进入 Git 仓库后运行 branch-lens。' };
    }
    const checks: DoctorCheck[] = [
        { id: 'node', status: nodeSupported ? 'ok' : 'missing',
            detail: nodeSupported ? `Node.js ${nodeVersion}` : `当前 Node.js 为 ${nodeVersion}，请升级到 Node.js 20 或更新版本。`,
            ...(!nodeSupported && { docsUrl: 'https://nodejs.org/download' }) },
        { id: 'git', status: gitVersion ? 'ok' : 'missing',
            detail: gitVersion || '无法运行 Git，请安装 Git 并确认它已加入 PATH。',
            ...(!gitVersion && { docsUrl: 'https://git-scm.com/downloads' }) },
        { id: 'packageManager', status: managerVersion ? 'ok' : 'missing',
            detail: managerVersion ? `${manager} ${managerVersion}` : `无法运行 ${manager}，请安装后重试分支预览。`,
            ...(!managerVersion && {
                fixCommand: manager === 'pnpm' ? 'npm i -g pnpm' : manager === 'yarn' ? 'npm i -g yarn' : undefined,
                docsUrl: { npm: 'https://nodejs.org/download', pnpm: 'https://pnpm.io/installation',
                    yarn: 'https://yarnpkg.com/getting-started/install', bun: 'https://bun.sh/docs/installation' }[manager]
            }) },
        { id: 'chrome', status: chrome && !invalidChrome ? 'ok' : 'warn',
            detail: invalidChrome ? `环境变量 BRANCH_LENS_CHROME_PATH 指向的路径无效：${configuredChrome}。 ${chromeDetail}` : chromeDetail,
            ...(!chrome && { ...(platform === 'darwin' && { fixCommand: 'brew install --cask google-chrome' }),
                docsUrl: 'https://www.google.com/chrome/' }) },
        { id: 'codex', status: codex.installed ? 'ok' : 'warn',
            detail: codex.installed ? `Codex CLI ${codex.version || '已安装'}` : '未找到 Codex CLI。安装后可使用 Codex 任务及 Codex 分析。',
            ...(!codex.installed && { fixCommand: 'npm i -g @openai/codex' }) },
        { id: 'ai', status: aiReady ? 'ok' : 'warn',
            detail: aiReady ? `AI 已配置，当前服务为 ${ai.provider}。`
                : '未配置可用的 AI。可使用静态图谱，或在设置中配置 API Key 或可用的 Codex。' },
        repoCheck
    ];
    const report = { ...('agents' in status ? status : {}), checks, platform, version: APP_VERSION, cwd, cwdIsGitRepo: !!cwdRepoPath, cwdHasGitCommits, cwdRepoPath, activeRepoPath };
    // 空仓库的首次提交须立即反映在自检和选仓流程中。
    if (cache && (!cwdRepoPath || cwdHasGitCommits)) {
        cache.set(cacheKey, { report: structuredClone(report), expiresAt: Date.now() + 60_000 });
        if (cache.size > 32) cache.delete(cache.keys().next().value!);
    } else {
        cache?.delete(cacheKey);
    }
    return report;
}
