import { loadCommitGraph, type CommitGraph } from './commitGraph.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createReadStream, promises as fs, type Stats } from 'node:fs';
import { classifyFile, summarizeFileChanges } from './fileClassifier.js';
import { packageDependencies, readPackageManifest } from '../core/packageManifest.js';
import type { BranchNode, BranchDiffResponse, ChangedFileStat, CommitBrief, RepoTreeResponse } from '../types.js';
const exec = promisify(execFile);
export async function gitRaw(repo: string, ...args: string[]) {
    return (await exec('git', ['-C', repo, ...args], { maxBuffer: 20 * 1024 * 1024 })).stdout;
}
export async function git(repo: string, ...args: string[]) {
    return (await gitRaw(repo, ...args)).trimEnd();
}

export async function mergeBase(repo: string, left: string, right: string, graph?: CommitGraph | null) {
    if (graph?.has(left) && graph.has(right)) {
        const bases = graph.mergeBases(left, right);
        // Git 在多个等价合并基点中有自己的选择顺序。
        if (bases.length < 2) return bases[0] ?? '';
    }
    return git(repo, 'merge-base', left, right).catch(error => {
        if (error.code === 1) return '';
        throw error;
    });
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
export const safeRefName = (ref: string) => ref.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
export function refFileStem(ref: string): string {
    return `${safeRefName(ref)}_${createHash('sha256').update(ref).digest('hex').slice(0, 8)}`;
}
export function snapshotFolder(ref: string, sha: string): string {
    return `${refFileStem(ref)}_${sha.startsWith('working-') ? sha : sha.slice(0, 7)}`;
}

export function validRef(ref: string) {
    if (!ref || ref.startsWith('-') || /[\x00-\x20~^:?*\[\\]/.test(ref) || ref.includes('..') || ref.includes('@{'))
        throw new Error('无效的 Git 引用');
}

const workingDigests = new Map<string, { statKey: string; digest: string }>();

async function workingFileDigest(repo: string, file: string) {
    const fullPath = path.join(repo, file);
    const stat = await fs.lstat(fullPath, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
    });
    if (stat?.isSymbolicLink()) return fs.readlink(fullPath);
    if (!stat?.isFile()) return '';
    const statKey = `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
    const hit = workingDigests.get(fullPath);
    workingDigests.delete(fullPath);
    if (hit?.statKey === statKey) {
        workingDigests.set(fullPath, hit);
        return hit.digest;
    }
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(fullPath)) digest.update(chunk);
    const hex = digest.digest('hex');
    workingDigests.set(fullPath, { statKey, digest: hex });
    if (workingDigests.size > 2000) workingDigests.delete(workingDigests.keys().next().value!);
    return hex;
}

export class GitRefNotFoundError extends Error {}

export async function resolveRefToSha(repo: string, ref: string) {
    if (ref === '__working__') {
        const [head, status, raw, paths] = await Promise.all([
            git(repo, 'rev-parse', 'HEAD'),
            git(repo, '--no-optional-locks', 'status', '--porcelain=v1', '-z'),
            git(repo, '--no-optional-locks', 'diff', '--raw', '--no-abbrev', '-z', 'HEAD'),
            git(repo, 'ls-files', '--modified', '--others', '--deduplicate', '--exclude-standard', '-z')
        ]);
        // 未暂存的工作区内容在 --raw 中只有零 OID，须把实际内容计入缓存标识。
        const hash = createHash('sha256').update(head).update(status).update(raw);
        const names = paths.split('\0').filter(Boolean);
        const digests = await mapLimit(names, 6, name => workingFileDigest(repo, name));
        names.forEach((name, i) => hash.update('\0').update(name).update('\0').update(digests[i]));
        return `working-${hash.digest('hex').slice(0, 16)}`;
    }
    validRef(ref);
    return git(repo, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`).catch(error => {
        if (error.code === 1) throw new GitRefNotFoundError(`Git 引用不存在或未指向提交：${ref}`);
        throw error;
    });
}

function relative(date: string) {
    const s = Math.max(0, (Date.now() - Date.parse(date)) / 1000);
    return s < 60 ? '刚刚' : s < 3600 ? `${Math.floor(s / 60)} 分钟前` : s < 86400 ? `${Math.floor(s / 3600)} 小时前` : `${Math.floor(s / 86400)} 天前`;
}

function fileStat(filePath: string, status: string, additions = 0, deletions = 0): ChangedFileStat {
    const category = classifyFile(filePath);
    return { path: filePath, status, additions, deletions, category, isFrontend: category === 'frontend' };
}

async function fastChangedFiles(repo: string, range: string) {
    const names = await git(repo, 'diff', '--name-only', '-z', '--no-renames', range, '--');
    return names.split('\0').filter(Boolean).map(p => fileStat(p, 'M'));
}

async function files(repo: string, args: string[]) {
    // --raw 与 --numstat 共用一次比较。先读状态/路径对，再读行数，纯增行也能正确标为 M。
    const raw = await git(repo, 'diff', '--raw', '--numstat', '-z', '--no-renames', ...args, '--');
    const records = raw.split('\0');
    const statuses = new Map<string, string>();
    let i = 0;
    while (records[i].startsWith(':')) {
        statuses.set(records[i + 1], records[i].slice(-1));
        i += 2;
    }
    return records.slice(i, -1).map(row => {
        const [added, deleted, ...name] = row.split('\t');
        const p = name.join('\t');
        return fileStat(p, statuses.get(p)!, Number(added) || 0, Number(deleted) || 0);
    });
}

function diffArgs(base: string, target: string) {
    validRef(base);
    validRef(target);
    if (base === '__working__') return ['-R', target];
    return target === '__working__' ? [base] : [`${base}...${target}`];
}

async function readBranchDiff<T>(repo: string, base: string, target: string, read: (args: string[]) => Promise<T>) {
    try {
        return await read(diffArgs(base, target));
    } catch (error) {
        if ((error as { code?: number }).code !== 128) throw error;
        const [left, right] = await Promise.all([base, target].map(ref => ref === '__working__' ? undefined : resolveRefToSha(repo, ref)))
            .catch(cause => {
                if (!(cause instanceof GitRefNotFoundError)) throw cause;
                throw new GitRefNotFoundError(`找不到对比目标分支或提交（${base} / ${target}），请刷新分支列表后重试`);
            });
        // 两棵独立提交树没有三点比较所需的共同祖先。
        if (left && right && !(await mergeBase(repo, left, right))) return read([left, right]);
        throw error;
    }
}

async function untrackedPaths(repo: string, base: string, target: string, file?: string) {
    if (base !== '__working__' && target !== '__working__') return [];
    const raw = await git(repo, '--literal-pathspecs', 'ls-files', '--others', '--exclude-standard', '-z', '--', ...(file ? [file] : []));
    return raw.split('\0').filter(p => p && !p.endsWith('/'));
}

const filePatchLimit = 512 * 1024;
const fullPatchLimit = 60 * 1024;

function decodePatch(bytes: Buffer, truncated: boolean) {
    return { patch: new TextDecoder().decode(bytes, { stream: truncated }), truncated };
}

function readGitDiff(repo: string, args: string[], limit: number, noIndex = false): Promise<{ patch: string; truncated: boolean }> {
    const cmd = ['-C', repo, '--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', ...args];
    return new Promise((resolve, reject) => {
        execFile('git', cmd, { encoding: 'buffer', maxBuffer: limit }, (error, stdout, stderr) => {
            const truncated = error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && stdout.length === limit;
            // --no-index 以 1 表示存在差异，空输出时仍须区分 Git 报错。
            const differs = noIndex && error?.code === 1 && (stdout.length > 0 || stderr.length === 0);
            if (error && !truncated && !differs) return reject(error);
            resolve(decodePatch(stdout, truncated));
        });
    });
}

async function withUntrackedFile<T>(repo: string, file: string, regular: (fullPath: string, stat: Stats) => Promise<T>, symlink: (target: string) => T) {
    const fullPath = path.join(repo, file);
    try {
        const stat = await fs.lstat(fullPath);
        if (stat.isSymbolicLink()) return symlink(await fs.readlink(fullPath));
        if (stat.isFile()) return await regular(fullPath, stat);
        return null;
    }
    catch (error) {
        const { code, path: failedPath } = error as NodeJS.ErrnoException;
        if ((code === 'ENOENT' || code === 'ENOTDIR') && failedPath === fullPath) return null;
        throw error;
    }
}

async function countUntrackedLines(fullPath: string, stat: Stats) {
    if (stat.size > 2 * 1024 * 1024) return 0;
    let lines = 0;
    // 与 Git 的二进制探测窗口一致（8000 字节）。
    let probeBytes = 8000;
    let lastByte = 0x0a;
    for await (const chunk of createReadStream(fullPath)) {
        if (probeBytes > 0) {
            const probe = chunk.subarray(0, probeBytes);
            if (probe.includes(0)) return 0;
            probeBytes -= probe.length;
        }
        for (let i = 0; i < chunk.length; i++) {
            if (chunk[i] === 0x0a) lines++;
        }
        lastByte = chunk[chunk.length - 1];
    }
    return lines + Number(lastByte !== 0x0a);
}

async function untrackedStat(repo: string, p: string, reverse: boolean) {
    const lines = await withUntrackedFile(repo, p, countUntrackedLines, () => 1);
    return lines === null ? null : fileStat(p, 'A', reverse ? 0 : lines, reverse ? lines : 0);
}

function quotePatchPath(file: string) {
    const escapes: Record<string, string> = { '\x07': 'a', '\b': 'b', '\t': 't', '\n': 'n', '\v': 'v', '\f': 'f', '\r': 'r', '"': '"', '\\': '\\' };
    const escaped = file.replace(/[\x00-\x1f\x7f"\\]/g, char => `\\${escapes[char] ?? char.charCodeAt(0).toString(8).padStart(3, '0')}`);
    return escaped === file ? file : `"${escaped}"`;
}

function symlinkPatch(file: string, target: string, reverse: boolean, limit: number) {
    const oldPath = quotePatchPath(`a/${file}`);
    const newPath = quotePatchPath(`b/${file}`);
    const lines = target.split('\n');
    const hasFinalNewline = target.endsWith('\n');
    if (hasFinalNewline) lines.pop();
    const range = lines.length === 1 ? '1' : `1,${lines.length}`;
    const patch = Buffer.from([
        `diff --git ${oldPath} ${newPath}`,
        reverse ? 'deleted file mode 120000' : 'new file mode 120000',
        `--- ${reverse ? oldPath : '/dev/null'}`,
        `+++ ${reverse ? '/dev/null' : newPath}`,
        reverse ? `@@ -${range} +0,0 @@` : `@@ -0,0 +${range} @@`,
        ...lines.map(line => `${reverse ? '-' : '+'}${line}`),
        ...(hasFinalNewline ? [] : ['\\ No newline at end of file']),
        ''
    ].join('\n'));
    return decodePatch(patch.subarray(0, limit), patch.length > limit);
}

async function readPatch(repo: string, args: string[], file: string | undefined, untracked: boolean, limit: number) {
    if (!file || !untracked) return readGitDiff(repo, [...args, '--', ...(file ? [file] : [])], limit);
    const reverse = args[0] === '-R';
    const result = await withUntrackedFile(repo, file, fullPath => {
        const patchArgs = ['--no-index', ...(reverse ? ['-R'] : []), '--', '/dev/null', file === '-' ? './-' : file];
        return readGitDiff(repo, patchArgs, limit, true).catch(async error => {
            // Git 可能在 lstat 之后才打开文件。路径仍存在时保留原始 Git 错误。
            await fs.lstat(fullPath);
            throw error;
        });
    }, target => symlinkPatch(file, target, reverse, limit));
    return result ?? { patch: '', truncated: false };
}

// 逐文件分析只读取指定路径的补丁，避免反复对全仓执行 numstat。
export async function getFilePatch(repo: string, base: string, target: string, file: string, limit = filePatchLimit) {
    if (base === '__working__' && target === base) return { patch: '', truncated: false };
    return readBranchDiff(repo, base, target, async args => {
        const untracked = await untrackedPaths(repo, base, target, file);
        return readPatch(repo, args, file, untracked.includes(file), limit);
    });
}

async function readChangedFiles(repo: string, args: string[], baseRef: string, targetRef: string) {
    const [tracked, untracked] = await Promise.all([files(repo, args), untrackedPaths(repo, baseRef, targetRef)]);
    const added = (await mapLimit(untracked, 6, p => untrackedStat(repo, p, baseRef === '__working__'))).filter(f => f !== null);
    const byPath = new Map([...tracked, ...added].map(f => [f.path, f]));
    return { changedFiles: [...byPath.values()], untracked: added.map(f => f.path) };
}

function tryResolveDiffCacheKey(repo: string, ref: string) {
    const resolved = ref === '__working__' ? resolveRefToSha(repo, ref)
        : git(repo, 'rev-parse', '--verify', '--quiet', ref);
    return resolved.catch(() => null);
}

const changedFilesCache = new Map<string, Awaited<ReturnType<typeof readChangedFiles>>>();

async function branchFileStats(repo: string, baseRef: string, targetRef: string) {
    validRef(baseRef);
    validRef(targetRef);
    const [baseKey, targetKey] = await Promise.all([tryResolveDiffCacheKey(repo, baseRef), tryResolveDiffCacheKey(repo, targetRef)]);
    const key = baseKey && targetKey ? `${repoHash(repo)}\0${baseKey}\0${targetKey}` : null;
    if (key) {
        const hit = changedFilesCache.get(key);
        if (hit) {
            changedFilesCache.delete(key);
            changedFilesCache.set(key, hit);
            return hit;
        }
    }
    // 将统计与解析出的对象绑定，避免引用移动时把新提交的统计缓存到旧提交。
    const base = key && baseRef !== '__working__' ? baseKey! : baseRef;
    const target = key && targetRef !== '__working__' ? targetKey! : targetRef;
    const stats = await readBranchDiff(repo, base, target, args => readChangedFiles(repo, args, baseRef, targetRef));
    if (key) {
        changedFilesCache.set(key, stats);
        if (changedFilesCache.size > 64) changedFilesCache.delete(changedFilesCache.keys().next().value!);
    }
    return stats;
}

export async function getBranchChangedFiles(repo: string, baseRef: string, targetRef: string): Promise<ChangedFileStat[]> {
    if (baseRef === '__working__' && targetRef === baseRef) return [];
    return (await branchFileStats(repo, baseRef, targetRef)).changedFiles.map(file => ({ ...file }));
}

export async function getBranchDiff(repo: string, baseRef: string, targetRef: string, filePath?: string): Promise<BranchDiffResponse> {
    const refs = { baseRef, targetRef, selectedFile: filePath };
    if (baseRef === '__working__' && targetRef === baseRef) return { ...refs, files: [], patch: '', truncated: false };
    const { changedFiles, untracked } = await branchFileStats(repo, baseRef, targetRef);
    const result = filePath ? await getFilePatch(repo, baseRef, targetRef, filePath)
        : await readBranchDiff(repo, baseRef, targetRef, async args => {
            const result = await readPatch(repo, args, undefined, false, fullPatchLimit);
            for (const p of untracked) {
                const remaining = fullPatchLimit - Buffer.byteLength(result.patch);
                if (result.truncated || !remaining) { result.truncated = true; break; }
                const next = await readPatch(repo, args, p, true, remaining);
                result.patch += next.patch;
                result.truncated = next.truncated;
            }
            return result;
        });
    return { ...refs, files: changedFiles.map(file => ({ ...file })), ...result };
}

function nodeChanges(changedFiles: ChangedFileStat[]) {
    const { totalFiles, frontendFiles, backendFiles } = summarizeFileChanges(changedFiles);
    const changeKind: BranchNode['changeKind'] = frontendFiles && backendFiles ? 'mixed' : frontendFiles ? 'frontend'
        : backendFiles ? 'backend' : totalFiles ? 'other' : 'none';
    return { changedFiles, changedFilesCount: totalFiles, changedFrontendFilesCount: frontendFiles, changedBackendFilesCount: backendFiles, changeKind };
}

export function branchHeadsSignature(branches: ReadonlyArray<{ ref: string; sha: string }>, current: string) {
    return branches.map(({ ref, sha }) => `${ref}\0${sha}\0${ref === current ? '*' : ' '}\0`).sort().join('\n');
}

export function chooseBaseBranch(branches: string[], current: string, override?: string): string {
    return [override, 'main', 'master', current].find((ref): ref is string => !!ref && branches.includes(ref)) ?? branches[0];
}

export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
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
    taskBranchMap?: ReadonlyMap<string, TaskBranchLink>,
    graphOptions?: Parameters<typeof loadCommitGraph>[1]
): Promise<RepoTreeResponse> {
    const root = await git(repoPath, 'rev-parse', '--show-toplevel');
    const raw = await git(root, 'for-each-ref', '--format=%(refname:lstrip=2)%00%(objectname)%00%(subject)%00%(authorname)%00%(committerdate:iso-strict)', 'refs/heads');
    const records = raw.split('\n').filter(Boolean).map(l => l.split('\0'));
    if (!records.length)
        throw new Error('仓库没有本地分支或提交');
    const [current, graph] = await Promise.all([
        git(root, 'branch', '--show-current'), loadCommitGraph(root, graphOptions)
    ]);
    const base = chooseBaseBranch(records.map(([ref]) => ref), current, overrideBaseBranch);
    const baseSha = records.find(([ref]) => ref === base)![1];
    const deps = packageDependencies(await readPackageManifest(root));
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
        let mb = sha, behind = 0, ahead = 0;
        if (!isBaseRef) {
            if (graph?.has(baseSha) && graph.has(sha)) {
                mb = await mergeBase(root, baseSha, sha, graph);
                ({ behind, ahead } = graph.leftRightCount(baseSha, sha));
            } else {
                const [baseCommit, counts] = await Promise.all([
                    mergeBase(root, baseSha, sha),
                    git(root, 'rev-list', '--left-right', '--count', `${baseSha}...${sha}`)
                ]);
                mb = baseCommit;
                [behind, ahead] = counts.split(/\s+/).map(Number);
            }
        }
        // 仅在相对主干存在增量提交时用 `--name-only` 快速统计改动文件（不解析文件正文）
        const changed = isBaseRef || ahead === 0 ? [] : mb ? await fastChangedFiles(root, `${mb}..${sha}`) :
            (await git(root, 'ls-tree', '-r', '--name-only', '-z', sha)).split('\0').filter(Boolean).map(file => fileStat(file, 'A'));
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
            mergeBaseSha: mb || null,
            mergeBaseShortSha: mb ? mb.slice(0, 7) : null,
            ahead,
            behind,
            aheadOfParent: ahead,
            lane: 0,
            colorIndex: 0,
            ...nodeChanges(changed),
            recentCommits: [],
            ...meta
        };
    });
    const baseNode = nodes.find(x => x.isBase)!;
    const nodeByRef = new Map(nodes.map(x => [x.ref, x]));
    const minAhead = nodes.reduce((min, n) => !n.isBase && n.ahead > 0 ? Math.min(min, n.ahead) : min, Infinity);
    const ordered = [...nodes].sort((a, b) => a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0);
    // 更近的真祖先必须有相对主干的独有提交，且其数量必须少于子分支。
    await mapLimit(nodes.filter(n => !n.isBase && n.ahead > 1 && minAhead < n.ahead), 6, async (n) => {
        const eligible = ordered.filter(c => !c.isBase && c.sha !== n.sha && c.ahead > 0 && c.ahead < n.ahead);
        const inMemory = graph?.has(n.sha) && eligible.every(c => graph.has(c.sha)) ? graph : null;
        const merged = inMemory ? null : new Set((await git(root, 'for-each-ref', `--merged=${n.sha}`,
            '--format=%(refname:lstrip=2)', 'refs/heads')).split('\n'));
        const candidates = eligible.filter(c => inMemory ? inMemory.isAncestor(c.sha, n.sha) : merged!.has(c.ref));
        let best = baseNode;
        let bestDistance = n.ahead;
        const distances = await mapLimit(candidates, 4, async (c) => ({
            c,
            distance: inMemory ? inMemory.countExclusive(c.sha, n.sha)
                : Number(await git(root, 'rev-list', '--count', `${c.sha}..${n.sha}`))
        }));
        for (const { c, distance } of distances) {
            if (distance < bestDistance) {
                best = c;
                bestDistance = distance;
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
                        const inMemory = graph?.has(sourceNode.sha) && graph.has(n.sha) ? graph : null;
                        const mb = await mergeBase(root, sourceNode.sha, n.sha, inMemory);
                        if (!mb) return;
                        n.mergeBaseSha = mb;
                        n.mergeBaseShortSha = mb.slice(0, 7);
                        n.aheadOfParent = inMemory ? inMemory.countExclusive(mb, n.sha)
                            : Number(await git(root, 'rev-list', '--count', `${mb}..${n.sha}`)) || 0;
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
    const detached = current ? undefined : await git(root, 'log', '-1', '--format=%H%x00%h%x00%s%x00%an%x00%cI', 'HEAD')
        .then(raw => {
            const [sha, shortSha, subject, author, date] = raw.split('\0');
            return { sha, shortSha, subject, author, date, relativeDate: relative(date) };
        });
    const head = detached
        ? (baseNode.sha === detached.sha ? baseNode : nodes.find(node => node.sha === detached.sha))
        : nodeByRef.get(current) ?? baseNode;
    const workingHead = detached ?? head!;
    const trunkLogs = await git(root, 'log', '--first-parent', '-120', '--format=%H%x00%h%x00%s%x00%an%x00%aI', baseSha);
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
    const status = await git(root, '--no-optional-locks', 'status', '--porcelain=v1', '--untracked-files=all', '--no-renames', '-z');
    const dirty = status.split('\0').filter(Boolean).map(row => {
        const flag = row.slice(0, 2).trim();
        return fileStat(row.slice(3), flag === '??' ? 'A' : flag);
    });
    const working: BranchNode = {
        ...(head ?? {
            mergeBaseSha: null, mergeBaseShortSha: null, ahead: 0, behind: 0, aheadOfParent: 0, lane: 0, colorIndex: 0, recentCommits: []
        }),
        sha: workingHead.sha,
        shortSha: workingHead.shortSha,
        subject: workingHead.subject,
        author: workingHead.author,
        date: workingHead.date,
        relativeDate: workingHead.relativeDate,
        ref: '__working__',
        label: '当前工作区（实时）',
        isWorkingTree: true,
        isCurrent: true,
        isBase: false,
        parentBranch: current || head?.ref || null,
        ...nodeChanges(dirty),
        dirtyFilesCount: dirty.length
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
