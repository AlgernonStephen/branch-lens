import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import type { BranchNode, BranchDiffResponse, ChangedFileStat, CommitBrief, RepoTreeResponse } from '../types.js';
const exec = promisify(execFile);
export async function git(repo: string, ...args: string[]) {
    return (await exec('git', ['-C', repo, ...args], { maxBuffer: 20 * 1024 * 1024 })).stdout.trimEnd();
}

export async function localBranchExists(repo: string, ref: string): Promise<boolean> {
    try {
        await git(repo, 'show-ref', '--verify', '--quiet', `refs/heads/${ref}`);
        return true;
    }
    catch (error) {
        if ((error as { code?: number }).code === 1) return false;
        throw error;
    }
}

export const repoHash = (repo: string) => createHash('sha1').update(repo).digest('hex').slice(0, 12);
export function validRef(ref: string) {
    if (!ref || ref.startsWith('-') || /[\x00-\x20~^:?*\[\\]/.test(ref) || ref.includes('..') || ref.includes('@{'))
        throw new Error('无效的 Git 引用');
}

export async function resolveRefToSha(repo: string, ref: string) {
    if (ref === '__working__') {
        const [headSha, status, diffStat, untracked] = await Promise.all([
            git(repo, 'rev-parse', 'HEAD'),
            git(repo, 'status', '--porcelain=v1', '-z'),
            git(repo, 'diff', '--raw', 'HEAD'),
            git(repo, 'ls-files', '--others', '--exclude-standard', '-z')
        ]);
        const hash = createHash('sha256').update(headSha).update(status).update(diffStat);
        const filesList = untracked.split('\0').filter(Boolean).slice(0, 500);
        const entries = await Promise.all(filesList.map(async (file) => {
            const fullPath = path.join(repo, file);
            try {
                const stat = await fs.lstat(fullPath);
                return `${file}:${stat.size}:${Math.floor(stat.mtimeMs)}`;
            }
            catch {
                return file;
            }
        }));
        for (const entry of entries) hash.update(entry);
        return `working-${hash.digest('hex').slice(0, 16)}`;
    }
    validRef(ref);
    return git(repo, 'rev-parse', '--verify', `${ref}^{commit}`);
}

function relative(date: string) {
    const s = Math.max(0, (Date.now() - Date.parse(date)) / 1000);
    return s < 60 ? '刚刚' : s < 3600 ? `${Math.floor(s / 60)} 分钟前` : s < 86400 ? `${Math.floor(s / 3600)} 小时前` : `${Math.floor(s / 86400)} 天前`;
}

const frontend = (p: string) => /\.(tsx?|jsx?|vue|svelte|css|scss|less|html|svg)$/i.test(p);
async function fastChangedFiles(repo: string, range: string): Promise<ChangedFileStat[]> {
    // `--name-only` only compares Git tree OIDs (zero blob diffing), ~20-50x faster than `--numstat`
    const names = await git(repo, 'diff', '--name-only', '--no-renames', range);
    return names.split('\n').filter(Boolean).map(p => ({
        path: p,
        status: 'M',
        additions: 0,
        deletions: 0,
        isFrontend: frontend(p)
    }));
}

async function files(repo: string, args: string[]): Promise<ChangedFileStat[]> {
    const nums = await git(repo, 'diff', '--numstat', '--no-renames', ...args);
    return nums.split('\n').filter(Boolean).map(l => {
        const [a, d, ...parts] = l.split('\t');
        const p = parts.join('\t');
        const additions = Number(a) || 0;
        const deletions = Number(d) || 0;
        return {
            path: p,
            status: additions > 0 && deletions === 0 ? 'A' : deletions > 0 && additions === 0 ? 'D' : 'M',
            additions,
            deletions,
            isFrontend: frontend(p)
        };
    });
}

export async function getBranchDiff(repo: string, baseRef: string, targetRef: string, filePath?: string): Promise<BranchDiffResponse> {
    if (baseRef !== '__working__')
        validRef(baseRef);
    if (targetRef !== '__working__')
        validRef(targetRef);
    const args = baseRef === '__working__' && targetRef === '__working__' ? ['HEAD', 'HEAD'] : baseRef === '__working__' ? ['-R', targetRef] : targetRef === '__working__' ? [baseRef] : [`${baseRef}...${targetRef}`];
    const list = await files(repo, args);
    const patch = await git(repo, 'diff', '--no-ext-diff', ...args, '--', ...(filePath ? [filePath] : []));
    return {
        baseRef,
        targetRef,
        files: list,
        selectedFile: filePath,
        patch: Buffer.from(patch).subarray(0, 60 * 1024).toString()
    };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
    const out = new Array<R>(items.length);
    let idx = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (idx < items.length) {
            const cur = idx++;
            out[cur] = await fn(items[cur]);
        }
    });
    await Promise.all(workers);
    return out;
}

export interface TaskBranchLink {
    taskId: string;
    sourceRef: string;
}

export async function inspectRepo(
    repoPath: string,
    overrideBaseBranch?: string,
    cacheMetaLookup?: (ref: string, sha: string) => unknown,
    taskBranchMap?: ReadonlyMap<string, TaskBranchLink>
): Promise<RepoTreeResponse> {
    const root = await git(repoPath, 'rev-parse', '--show-toplevel');
    const raw = await git(root, 'for-each-ref', '--format=%(refname:short)%00%(objectname)%00%(subject)%00%(authorname)%00%(committerdate:iso-strict)', 'refs/heads');
    const records = raw.split('\n').filter(Boolean).map(l => l.split('\0'));
    if (!records.length)
        throw new Error('仓库没有本地分支或提交');
    const current = await git(root, 'branch', '--show-current');
    const base = overrideBaseBranch || ['main', 'master', current, records[0][0]].find(x => records.some(r => r[0] === x))!;
    if (!records.some(r => r[0] === base))
        throw new Error('基础分支不存在');
    let pkg: any = {};
    try {
        pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
    }
    catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
            throw e;
    }
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    const framework = deps.vite ? 'vite' : deps.next ? 'nextjs' : deps.nuxt ? 'nuxt' : 'unknown';
    let manager: RepoTreeResponse['packageManager'] = 'npm';
    for (const [f, m] of [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun']] as const) {
        try {
            await fs.access(path.join(root, f));
            manager = m;
            break;
        }
        catch {
        }
    }
    const nodes: BranchNode[] = await mapLimit(records, 6, async ([ref, sha, subject, author, date]) => {
        const isBaseRef = ref === base;
        const [mb, counts] = isBaseRef
            ? [sha, '0\t0']
            : await Promise.all([
                git(root, 'merge-base', base, ref),
                git(root, 'rev-list', '--left-right', '--count', `${base}...${ref}`)
            ]);
        const [behind, ahead] = counts.split(/\s+/).map(Number);
        // 仅在相对主干存在增量提交时用 `--name-only` 快速统计改动文件（不解析文件正文）
        const changed = !isBaseRef && ahead > 0 ? await fastChangedFiles(root, `${base}...${ref}`) : [];
        const meta = cacheMetaLookup?.(ref, sha) as {
            thumbnailUrl?: string;
        } | undefined;
        return {
            ref,
            label: ref,
            sha,
            shortSha: sha.slice(0, 7),
            subject,
            author,
            date,
            relativeDate: relative(date),
            isWorkingTree: false,
            isCurrent: ref === current,
            isBase: isBaseRef,
            parentBranch: isBaseRef ? null : base,
            mergeBaseSha: mb,
            mergeBaseShortSha: mb.slice(0, 7),
            ahead,
            behind,
            aheadOfParent: ahead,
            lane: 0,
            colorIndex: 0,
            changedFilesCount: changed.length,
            changedFrontendFilesCount: changed.filter(f => f.isFrontend).length,
            changedFiles: changed,
            recentCommits: [],
            ...meta
        };
    });
    // Bounded parallel ancestor detection using `for-each-ref --merged` (O(N) without saturating macOS fork queue).
    const baseNode = nodes.find(x => x.isBase)!;
    const nodeByRef = new Map(nodes.map(x => [x.ref, x]));
    await mapLimit(nodes.filter(n => !n.isBase), 6, async (n) => {
        const mergedRaw = await git(root, 'for-each-ref', `--merged=${n.sha}`, '--format=%(refname:short)', 'refs/heads');
        const candidates = mergedRaw
            .split('\n')
            .filter(Boolean)
            .map(ref => nodeByRef.get(ref))
            .filter((c): c is BranchNode => !!c && c !== n && !c.isBase && c.sha !== n.sha);
        let best = baseNode;
        let bestDistance = n.ahead;
        if (candidates.length > 0) {
            const distances = await Promise.all(candidates.map(async (c) => ({
                c,
                distance: Number(await git(root, 'rev-list', '--count', `${c.sha}..${n.sha}`))
            })));
            for (const { c, distance } of distances) {
                if (distance < bestDistance) {
                    best = c;
                    bestDistance = distance;
                }
            }
        }
        n.parentBranch = best.ref;
        n.aheadOfParent = bestDistance;
        if (best !== baseNode) {
            n.mergeBaseSha = best.sha;
            n.mergeBaseShortSha = best.sha.slice(0, 7);
        }
    });

    // 任务分支关联：bl/task-* 分支的 parentBranch 强制设为任务的 sourceRef，并写入 taskId
    if (taskBranchMap && taskBranchMap.size > 0) {
        await mapLimit(
            nodes.filter(n => !n.isBase && n.ref.startsWith('bl/task-')),
            6,
            async (n) => {
                const link = taskBranchMap.get(n.ref);
                if (!link)
                    return;
                n.taskId = link.taskId;
                const sourceNode = nodeByRef.get(link.sourceRef);
                if (sourceNode && sourceNode.ref !== n.ref) {
                    n.parentBranch = sourceNode.ref;
                    try {
                        const mb = await git(root, 'merge-base', sourceNode.sha, n.sha);
                        n.mergeBaseSha = mb;
                        n.mergeBaseShortSha = mb.slice(0, 7);
                        n.aheadOfParent = Number(await git(root, 'rev-list', '--count', `${mb}..${n.sha}`)) || 0;
                    }
                    catch {
                    }
                }
            }
        );
    }

    const sorted: BranchNode[] = [];
    const visited = new Set<string>();
    let lane = 0;
    function visit(n: BranchNode) {
        if (visited.has(n.ref))
            return;
        visited.add(n.ref);
        n.lane = n.isBase ? 0 : ++lane;
        n.colorIndex = n.lane % 8;
        sorted.push(n);
        nodes.filter(x => x.parentBranch === n.ref).sort((a, b) => a.date.localeCompare(b.date) || a.ref.localeCompare(b.ref)).forEach(visit);
    }
    visit(nodes.find(n => n.isBase)!);
    // 兜底：若某个任务分支的 parentBranch 构成环或指向已删除分支，仍确保它出现在树中
    for (const n of nodes) {
        if (!visited.has(n.ref)) {
            visit(n);
        }
    }
    const head = nodes.find(n => n.ref === current) || nodes[0];
    const trunkLogs = await git(root, 'log', '--first-parent', '-120', '--format=%H%x00%h%x00%s%x00%an%x00%aI', base);
    const trunkCommits: CommitBrief[] = trunkLogs.split('\n').filter(Boolean).map(l => {
        const [sha, shortSha, subject, author, date] = l.split('\0');
        return {
            sha,
            shortSha,
            subject,
            author,
            date,
            relativeDate: relative(date)
        };
    });
    const status = await git(root, 'status', '--porcelain=v1', '-z');
    const dirty = status ? status.split('\0').filter(Boolean).length : 0;
    const working: BranchNode = {
        ...head,
        ref: '__working__',
        label: '当前工作区（实时）',
        isWorkingTree: true,
        isCurrent: true,
        isBase: false,
        parentBranch: current || head.ref,
        dirtyFilesCount: dirty
    };
    return {
        repoPath: root,
        repoHash: repoHash(root),
        repoName: path.basename(root),
        baseBranch: base,
        currentBranch: current,
        framework,
        packageManager: manager,
        detectedDevCommand: framework === 'vite' ? './node_modules/.bin/vite --port {port} --host 127.0.0.1 --strictPort' : 'npm run dev',
        trunkCommits,
        branches: [working, ...sorted],
        instances: {}
    };
}
