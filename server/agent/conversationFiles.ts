import { createReadStream } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream';
import * as zlib from 'node:zlib';
import { git } from '../git/tree.js';

export const MiB = 1024 * 1024;
export const sessionLimit = 24;
export const turnLimit = 60;

export interface ConversationTurn {
    id: string;
    sessionId: string;
    sessionTitle?: string;
    parentSessionId?: string;
    parentTurnId?: string;
    eventIndex?: number;
    parentEventIndex?: number;
    branchLensPrompt?: 'initial' | 'follow-up';
    timestamp: string;
    endedAt?: string;
    userPrompt: string;
    outcomeSummary?: string;
    gitBranch?: string;
    gitSha?: string;
}

export function excerpt(value: unknown, limit: number) {
    if (typeof value !== 'string') return '';
    const normalized = value.trim().replace(/\s+/gu, ' ').slice(0, limit * 2);
    return Array.from(normalized).slice(0, limit).join('');
}

export function isoDate(value: string | number | undefined) {
    if (typeof value !== 'string' && typeof value !== 'number') return undefined;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

export function containsPath(root: string, file: string) {
    const relative = path.relative(root, file);
    return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

const missing = (error: NodeJS.ErrnoException) => error.code === 'ENOENT' || error.code === 'ENOTDIR';
export const fileStat = (file: string) => stat(file).catch((error: NodeJS.ErrnoException) => {
    if (!missing(error)) throw error;
});
export const canonicalFile = (file: string) => realpath(file).catch((error: NodeJS.ErrnoException) => {
    if (!missing(error)) throw error;
});

export async function repoConversationMatcher(repo: string) {
    const commonDir = async (cwd: string) => path.resolve(cwd, await git(cwd, 'rev-parse', '--git-common-dir'));
    const [common, worktrees] = await Promise.all([commonDir(repo), git(repo, 'worktree', 'list', '--porcelain', '-z')]);
    const canonicalCommon = await canonicalFile(common);
    const roots = [repo, ...worktrees.split('\0').filter(line => line.startsWith('worktree ')).map(line => line.slice(9))];
    const matched = new Map<string, Promise<boolean>>();
    async function match(cwd: string) {
        const canonical = await canonicalFile(cwd);
        if (!canonical) return roots.some(root => containsPath(root, cwd));
        if (roots.includes(canonical)) return true;
        // 现存子目录及外部 worktree 均以 Git common-dir 为准，排除嵌套仓库和无关临时仓库。
        const dir = await commonDir(canonical).catch((error: { code?: number }) => {
            if (error.code !== 128) throw error;
        });
        return !!dir && await canonicalFile(dir) === canonicalCommon;
    }
    return (cwd: unknown) => {
        if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || cwd.includes('\0')) return Promise.resolve(false);
        if (!matched.has(cwd)) matched.set(cwd, match(cwd));
        return matched.get(cwd)!;
    };
}

export interface ConversationFile {
    file: string;
    size: number;
    mtimeMs: number;
}

export async function conversationFile(file: string): Promise<ConversationFile | undefined> {
    const info = await fileStat(file);
    if (info?.isFile()) return { file, size: info.size, mtimeMs: info.mtimeMs };
}

export async function scanConversationFiles(root: string, pattern: RegExp) {
    const result: ConversationFile[] = [];
    async function scan(dir: string) {
        const entries = await readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
            if (missing(error)) return [];
            throw error;
        });
        for (const entry of entries) {
            const file = path.join(dir, entry.name);
            if (entry.isDirectory()) await scan(file);
            else if (entry.isFile() && pattern.test(entry.name)) {
                const info = await conversationFile(file);
                if (info) result.push(info);
            }
        }
    }
    await scan(root);
    return result.sort((a, b) => b.mtimeMs - a.mtimeMs || a.file.localeCompare(b.file));
}

class ConversationLimitError extends Error {}

export function unavailableConversation(error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    return error instanceof SyntaxError || error instanceof ConversationLimitError ||
        code === 'ENOENT' || code === 'ENOTDIR' || code === 'Z_BUF_ERROR' || code?.startsWith('ZSTD_') || code === 'ERR_ZSTD_ERROR';
}

export async function* conversationLines(info: ConversationFile, limits: { input: number; output: number; line: number },
    compressed = false) {
    if (info.size > limits.input) throw new ConversationLimitError();
    if (compressed && !zlib.createZstdDecompress) return;
    const input = createReadStream(info.file, { end: limits.input });
    const stream = compressed ? pipeline(input, zlib.createZstdDecompress({
        params: { [zlib.constants.ZSTD_d_windowLogMax]: Math.ceil(Math.log2(limits.output)) }
    }), () => { /* 流错误由下方异步迭代抛出。 */ }) : input;
    let total = 0;
    let pending: Buffer[] = [];
    let pendingBytes = 0;
    try {
        for await (const chunk of stream as AsyncIterable<Buffer>) {
            total += chunk.length;
            if (total > limits.output || input.bytesRead > limits.input) throw new ConversationLimitError();
            let offset = 0;
            while (offset < chunk.length) {
                const newline = chunk.indexOf(10, offset);
                const end = newline < 0 ? chunk.length : newline;
                if (pendingBytes + end - offset > limits.line) throw new ConversationLimitError();
                const part = chunk.subarray(offset, end);
                if (newline < 0) {
                    pending.push(part);
                    pendingBytes += part.length;
                    break;
                }
                const line = pending.length ? Buffer.concat([...pending, part], pendingBytes + part.length) : part;
                pending = [];
                pendingBytes = 0;
                offset = end + 1;
                yield { text: line.toString('utf8'), terminated: true };
            }
        }
        if (pendingBytes) yield { text: Buffer.concat(pending, pendingBytes).toString('utf8'), terminated: false };
    } finally {
        stream.destroy();
        input.destroy();
    }
}
