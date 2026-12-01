import { constants, createReadStream } from 'node:fs';
import { copyFile, mkdtemp, open, readdir, realpath, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { git } from '../git/tree.js';
import type { CodexProjectInfo, CodexSessionInfo, CodexSessionsResponse } from '../types.js';

export interface ListCodexSessionsOptions {
    codexHome?: string;
    projectId?: string;
    includeAll?: boolean;
    limit?: number;
    workspaceOnly?: boolean;
}

type Project = Omit<CodexProjectInfo, 'matchedCurrentRepo'>;
type Session = Omit<CodexSessionInfo, 'matchedCurrentRepo' | 'projectName'>;
interface Index { projects: Project[]; sessions: Session[] }

const canonicalPath = (dir: string) => realpath(dir).catch(() => path.resolve(dir));

function contains(root: string, candidate: string) {
    const relative = path.relative(root, candidate);
    return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}
const related = (a: string, b: string) => contains(a, b) || contains(b, a);
const temporary = (dir: string) => ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders']
    .some(root => contains(root, dir));

function excerpt(text: string | null | undefined, limit: number) {
    return Array.from((text || '').trim().replace(/\s+/gu, ' ')).slice(0, limit).join('');
}

async function repoRoots(repo: string) {
    const roots = [repo];
    // .git/worktrees/<name> 和主工作区共享主仓库的 .git 目录。
    const common = await git(repo, 'rev-parse', '--git-common-dir').catch(() => '');
    if (common && path.basename(common) === '.git') {
        const main = await canonicalPath(path.resolve(repo, common, '..'));
        if (main !== repo) roots.push(main);
    }
    return roots;
}

function readDatabase(dbPath: string): Index {
    // node:sqlite 必须保留前缀，tsup 会从静态可解析的 import 中移除 node:。
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
        db.exec('BEGIN');
        const projects = db.prepare('SELECT id, name FROM projects ORDER BY position').all()
            .map(row => ({ id: String(row.id), name: String(row.name), roots: [] as string[] }));
        const byId = new Map(projects.map(project => [project.id, project]));
        for (const row of db.prepare('SELECT project_id, path FROM project_roots ORDER BY position').all()) {
            if (typeof row.path === 'string' && row.path) byId.get(String(row.project_id))?.roots.push(row.path);
        }
        const rows = db.prepare(`
            SELECT id, title, preview, first_user_message, cwd, project_id, git_branch, model, source,
                   COALESCE(updated_at_ms, updated_at * 1000) AS updated_ms
            FROM threads WHERE archived = 0 ORDER BY updated_ms DESC
        `).all();
        const sessions: Session[] = [];
        for (const row of rows) {
            const title = excerpt(row.title as string, 120);
            const preview = excerpt(row.preview as string, 180);
            if (!title && !preview) continue;
            sessions.push({
                id: String(row.id), cwd: String(row.cwd), title: title || excerpt(row.first_user_message as string, 120) || excerpt(preview, 120),
                preview: preview || undefined, updatedAt: new Date(Number(row.updated_ms)).toISOString(),
                projectId: row.project_id as string | null, gitBranch: row.git_branch as string | null,
                model: row.model as string | null, source: row.source as string || undefined
            });
        }
        return { projects, sessions };
    }
    finally {
        db.close();
    }
}

async function fileVersion(file: string) {
    const s = await stat(file, { bigint: true }).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') throw err;
        return undefined;
    });
    return s && `${s.ino}/${s.size}/${s.mtimeNs}/${s.ctimeNs}`;
}

export async function codexIndexVersion(dbPath: string) {
    const [db, wal] = await Promise.all([fileVersion(dbPath), fileVersion(dbPath + '-wal')]);
    return db ? JSON.stringify([db, wal]) : undefined;
}

export function cacheCodexIndex<T>(read: (dbPath: string) => Promise<T>) {
    const cache = new Map<string, { version: string; result: Promise<T> }>();
    return async (dbPath: string) => {
        const version = await codexIndexVersion(dbPath);
        const hit = cache.get(dbPath);
        cache.delete(dbPath);
        if (hit && hit.version === version) {
            cache.set(dbPath, hit);
            return hit.result;
        }
        if (!version) return read(dbPath);
        const entry = { version, result: read(dbPath) };
        cache.set(dbPath, entry);
        if (cache.size > 8) cache.delete(cache.keys().next().value!);
        try { return await entry.result; }
        catch (error) {
            if (cache.get(dbPath) === entry) cache.delete(dbPath);
            throw error;
        }
    };
}

export class CodexSnapshotUnavailable extends Error {}

function requireReadonlySqlite() {
    // 早期实验版 node:sqlite 会忽略 readOnly；只能使用 JSONL。
    const [major, minor] = process.versions.node.split('.').map(Number);
    if (major < 22 || (major === 22 && minor < 12) || (major === 23 && minor < 2))
        throw new CodexSnapshotUnavailable('当前 Node.js 不支持只读 SQLite 连接');
}

export async function withCodexSnapshot<T>(dbPath: string, read: (snapshot: string) => T): Promise<T> {
    requireReadonlySqlite();
    // WAL 模式即便只读打开也可能在原目录创建 -wal/-shm。仅读取源文件，
    // 在临时副本中重建共享索引，并保留尚未 checkpoint 的已提交会话。
    const dir = await mkdtemp(path.join(tmpdir(), 'branch-lens-codex-index-'));
    const snapshot = path.join(dir, 'state.sqlite');
    const wal = dbPath + '-wal';
    try {
        const dbBefore = await fileVersion(dbPath);
        const walBefore = await fileVersion(wal);
        await copyFile(dbPath, snapshot, constants.COPYFILE_FICLONE);
        if (walBefore) await copyFile(wal, snapshot + '-wal', constants.COPYFILE_FICLONE);
        if (dbBefore !== await fileVersion(dbPath) || walBefore !== await fileVersion(wal))
            throw new CodexSnapshotUnavailable('Codex 索引在读取期间发生变化');
        return read(snapshot);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
}

const readIndex = cacheCodexIndex(async (dbPath: string) => {
    requireReadonlySqlite();
    const file = await open(dbPath, 'r');
    const header = Buffer.alloc(20);
    try { await file.read(header, 0, header.length, 0); }
    finally { await file.close(); }
    // 会话选择接口保留对非 WAL 索引的读取行为，数据库独占时继续回退到 rollout。
    if (header[18] !== 2 && header[19] !== 2) return readDatabase(dbPath);
    return withCodexSnapshot(dbPath, readDatabase);
});

export async function codexStatePath(home: string) {
    const files = await readdir(home);
    const numbered = files.filter(name => /^state_\d+\.sqlite$/.test(name))
        .sort((a, b) => Number(b.slice(6, -7)) - Number(a.slice(6, -7)));
    return path.join(home, numbered[0] ?? 'state.sqlite');
}

async function readRollout(file: string): Promise<Session | undefined> {
    const input = createReadStream(file, { encoding: 'utf8' });
    const lines = createInterface({ input, crlfDelay: Infinity });
    try {
        let meta: { id: string; cwd: string; updatedAt: string; gitBranch?: string } | undefined;
        for await (const line of lines) {
            const { type, payload, timestamp } = JSON.parse(line);
            if (!meta) {
                if (type !== 'session_meta' || typeof payload?.id !== 'string' || typeof payload.cwd !== 'string') break;
                meta = {
                    id: payload.id, cwd: payload.cwd, gitBranch: payload.git?.branch,
                    updatedAt: new Date(payload.timestamp || timestamp).toISOString()
                };
                continue;
            }
            let message = '';
            if (type === 'event_msg' && payload?.type === 'user_message' && typeof payload.message === 'string') {
                message = payload.message;
            } else if (type === 'response_item' && payload?.role === 'user') {
                message = typeof payload.content === 'string' ? payload.content :
                    (Array.isArray(payload.content) ? payload.content.map((part: { text?: string }) => part?.text).join(' ') : '');
            }
            if (message.trim()) return { ...meta, title: excerpt(message, 120), preview: excerpt(message, 180) };
        }
    }
    finally {
        lines.close();
        input.destroy();
    }
}

async function scanRollouts(dir: string, sessions: Session[]): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) await scanRollouts(file, sessions);
        else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
            // 单个损坏、已移走或未写完的记录不影响其他会话。
            const session = await readRollout(file).catch(() => undefined);
            if (session) sessions.push(session);
        }
    }
}

export async function listCodexSessions(repoPath: string, opts: ListCodexSessionsOptions = {}): Promise<CodexSessionsResponse> {
    const repo = await canonicalPath(repoPath);
    const codexHome = path.resolve(opts.codexHome ?? (process.env.BRANCH_LENS_CODEX_HOME || process.env.CODEX_HOME || path.join(homedir(), '.codex')));
    const response: CodexSessionsResponse = {
        available: false, codexHome, repoPath: repo, allProjects: [], matchedProjects: [], sessions: []
    };

    let index: Index;
    try {
        index = await readIndex(await codexStatePath(codexHome));
    }
    catch {
        index = { projects: [], sessions: [] };
        try {
            await scanRollouts(path.join(codexHome, 'sessions'), index.sessions);
            response.warning = 'Codex 索引不可用，已从本地对话记录读取。';
        }
        catch {
            response.warning = '未能读取本地 Codex 项目与对话记录。';
            return response;
        }
    }

    response.available = true;
    const roots = opts.workspaceOnly ? [repo] : await repoRoots(repo);
    const paths = new Map<string, string>([[repo, repo]]);
    async function normalize(dir: string) {
        if (!paths.has(dir)) paths.set(dir, await canonicalPath(dir));
        return paths.get(dir)!;
    }
    const matchesRepo = (dir: string) => opts.workspaceOnly ? contains(repo, dir) : roots.some(root => related(root, dir));
    for (const project of index.projects) {
        const dirs = await Promise.all(project.roots.map(normalize));
        response.allProjects.push({ ...project, roots: dirs, matchedCurrentRepo: dirs.some(matchesRepo) });
    }
    response.matchedProjects = response.allProjects.filter(p => p.matchedCurrentRepo);
    const projects = new Map(response.allProjects.map(p => [p.id, p]));
    const selected = opts.projectId ? projects.get(opts.projectId) : undefined;
    const hideTemporary = !temporary(repo);
    for (const row of index.sessions) {
        const cwd = row.cwd && await normalize(row.cwd);
        if (opts.workspaceOnly && (!cwd || !matchesRepo(cwd))) continue;
        if (hideTemporary && cwd && temporary(cwd)) continue;
        const project = row.projectId ? projects.get(row.projectId) : undefined;
        const matchedCurrentRepo = !!project?.matchedCurrentRepo || (!!cwd && matchesRepo(cwd));
        if (opts.projectId) {
            if (row.projectId !== opts.projectId && !(cwd && selected?.roots.some(root => related(root, cwd)))) continue;
        } else if (!opts.includeAll && !matchedCurrentRepo) continue;
        response.sessions.push({ ...row, projectName: project?.name, matchedCurrentRepo });
    }
    response.sessions.sort((a, b) =>
        (opts.includeAll && !opts.projectId ? Number(b.matchedCurrentRepo) - Number(a.matchedCurrentRepo) : 0)
        || b.updatedAt.localeCompare(a.updatedAt));
    const limit = Math.min(100, Math.max(0, Math.trunc(opts.limit ?? 40)));
    response.sessions = response.sessions.slice(0, limit);
    return response;
}
