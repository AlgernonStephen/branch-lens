import { readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { git } from '../git/tree.js';
import type { CodexProjectInfo, CodexSessionInfo, CodexSessionsResponse } from '../types.js';
import { conversationFile, conversationLines, excerpt, isoDate, traceReadLimits, unavailableConversation } from './conversationFiles.js';
import { redactedExcerpt, redactText } from './providers/redact.js';
import { sqliteVersion as codexIndexVersion, unavailableSqlite, withReadOnlySqlite, type ReadOnlySqliteDb } from './providers/sqliteReadOnly.js';
export { sqliteVersion as codexIndexVersion, SqliteSnapshotUnavailable as CodexSnapshotUnavailable, withSqliteSnapshot as withCodexSnapshot } from './providers/sqliteReadOnly.js';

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

function readDatabase(db: ReadOnlySqliteDb): Index {
    const projects = db.prepare('SELECT id, name FROM projects ORDER BY position').all()
        .map(row => ({ id: String(row.id), name: redactText(String(row.name)), roots: [] as string[] }));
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
        const title = redactedExcerpt(row.title, 120);
        const preview = redactedExcerpt(row.preview, 180);
        const updatedAt = isoDate(Number(row.updated_ms));
        if ((!title && !preview) || !updatedAt) continue;
        sessions.push({
            id: String(row.id), cwd: String(row.cwd), title: title || redactedExcerpt(row.first_user_message, 120) || excerpt(preview, 120),
            preview: preview || undefined, updatedAt,
            projectId: row.project_id as string | null, gitBranch: row.git_branch as string | null,
            model: row.model as string | null, source: row.source as string || undefined
        });
    }
    return { projects, sessions };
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
        try {
            const value = await entry.result;
            if (value === undefined && cache.get(dbPath) === entry) cache.delete(dbPath);
            return value;
        }
        catch (error) {
            if (cache.get(dbPath) === entry) cache.delete(dbPath);
            throw error;
        }
    };
}

const readIndex = cacheCodexIndex((file: string) => withReadOnlySqlite(file, readDatabase));

export async function codexStatePath(home: string) {
    const files = await readdir(home);
    const numbered = files.filter(name => /^state_\d+\.sqlite$/.test(name))
        .sort((a, b) => Number(b.slice(6, -7)) - Number(a.slice(6, -7)));
    return path.join(home, numbered[0] ?? 'state.sqlite');
}

async function readRollout(file: string): Promise<Session | undefined> {
    const info = await conversationFile(file);
    if (!info) return;
    let meta: { id: string; cwd: string; updatedAt: string; gitBranch?: string } | undefined;
    for await (const { text } of conversationLines(info, traceReadLimits)) {
        const record = JSON.parse(text);
        if (!record) continue;
        const { type, payload, timestamp } = record;
        if (!meta) {
            if (type !== 'session_meta' || typeof payload?.id !== 'string' || typeof payload.cwd !== 'string') break;
            const updatedAt = isoDate(payload.timestamp || timestamp);
            if (!updatedAt) break;
            meta = {
                id: payload.id, cwd: payload.cwd, gitBranch: payload.git?.branch,
                updatedAt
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
        if (message.trim()) return { ...meta, title: redactedExcerpt(message, 120), preview: redactedExcerpt(message, 180) };
    }
}

async function scanRollouts(dir: string, sessions: Session[]): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) await scanRollouts(file, sessions);
        else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
            // 单个损坏、已移走或未写完的记录不影响其他会话。
            const session = await readRollout(file).catch(error => {
                if (!unavailableConversation(error)) throw error;
                return undefined;
            });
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

    let index: Index | undefined;
    try { index = await readIndex(await codexStatePath(codexHome)); }
    catch (error) {
        // 旧版项目选择索引可能没有新版列，仍可从 rollout 读取首条消息。
        if (!unavailableConversation(error) && !unavailableSqlite(error) &&
            !((error as NodeJS.ErrnoException).code === 'ERR_SQLITE_ERROR' && /^no such column:/i.test((error as Error).message))) throw error;
    }
    if (!index) {
        index = { projects: [], sessions: [] };
        try {
            await scanRollouts(path.join(codexHome, 'sessions'), index.sessions);
            response.warning = 'Codex 索引不可用，已从本地对话记录读取。';
        }
        catch (error) {
            if (!unavailableConversation(error)) throw error;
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
