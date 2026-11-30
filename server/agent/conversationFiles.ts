import { createReadStream } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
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
    turnIndex?: number;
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

const userRequest = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/iu;
const metadataBlock = /<(ADDITIONAL_METADATA|CONTEXT_SUMMARY|SYSTEM_MESSAGE|environment_context|INSTRUCTIONS|attached_file)\b[^>]*>[\s\S]*?<\/\1\s*>/giu;
const uploadedFile = /(?:file:\/\/)?\/Users\/[^\s<>"'`()[\]]*?\/\.user_uploaded\/[^\s<>"'`()[\]，。！？；、]+/gu;

function removeCodeFences(value: string): string {
    let fence = '';
    const lines: string[] = [];
    for (const line of value.split(/\r?\n/u)) {
        const marker = /^[ \t]*(`{3,}|~{3,})(.*)$/u.exec(line);
        if (fence) {
            if (marker?.[1].startsWith(fence) && !marker[2].trim()) fence = '';
        } else if (marker && !marker[2].includes(marker[1][0])) {
            fence = marker[1];
        } else {
            lines.push(line);
        }
    }
    return lines.join('\n');
}

export function cleanUserPrompt(value: unknown, limit = 400): string {
    if (typeof value !== 'string') return '';
    const clean = removeCodeFences((userRequest.exec(value)?.[1] ?? value).replace(metadataBlock, '\n'))
        .replace(/!\[[^\]\n]*\]\((?:[^()\n]|\([^()\n]*\))*\)/gu, ' ')
        .replace(/\[[^\]\n]*\]\((?:file:\/\/)?\/Users\/[^)\n]*\/\.user_uploaded\/[^)\n]*\)/gu, ' ')
        .replace(/(["'`])(?:file:\/\/)?\/Users\/[^\n"'`]*\/\.user_uploaded\/[^\n"'`]+\1/gu, ' ')
        .replace(uploadedFile, ' ')
        .replace(/<<ImageDisplayed>>|\[Image #\d+\]/gu, ' ')
        .replace(/<\/?[a-z][\w:-]*(?:\s+[^<>]*)?\s*\/?>/giu, '')
        .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+\.)[ \t]+/gmu, '')
        .replace(/(`+)([^`\n]+)\1/gu, '$2')
        .replace(/`+/gu, '')
        .replace(/(\*\*|__|~~)([^\n]+?)\1/gu, '$2')
        .replace(/(^|\s)\*([^*\n]+)\*(?=$|[\s，。！？、])/gu, '$1$2');
    return limit === Infinity ? clean.trim().replace(/\s+/gu, ' ') : excerpt(clean, limit);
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

export async function repoConversationMatcher(repo: string, workspaceOnly = false) {
    const commonDir = async (cwd: string) => path.resolve(cwd, await git(cwd, 'rev-parse', '--git-common-dir'));
    const common = !workspaceOnly && await commonDir(repo).catch((error: { code?: number }) => {
        if (error.code !== 128) throw error;
    });
    if (!common) {
        const root = await canonicalFile(repo) ?? repo;
        return async (cwd: unknown) => validConversationCwd(cwd) && containsPath(root, await canonicalFile(cwd) ?? cwd);
    }
    const worktrees = await git(repo, 'worktree', 'list', '--porcelain', '-z');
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
        if (!validConversationCwd(cwd)) return Promise.resolve(false);
        if (!matched.has(cwd)) matched.set(cwd, match(cwd));
        return matched.get(cwd)!;
    };
}

export function validConversationCwd(cwd: unknown): cwd is string {
    return typeof cwd === 'string' && path.isAbsolute(cwd) && !cwd.includes('\0');
}

export const traceReadLimits = { input: 24 * MiB, output: 24 * MiB, line: 24 * MiB };
export const traceCompressedLimits = { ...traceReadLimits, input: 16 * MiB };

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

export class ConversationLimitError extends Error {}

export function unavailableConversation(error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    return error instanceof SyntaxError || error instanceof ConversationLimitError ||
        code === 'ENOENT' || code === 'ENOTDIR' || code === 'Z_BUF_ERROR' || code === 'ERR_BUFFER_TOO_LARGE' ||
        code?.startsWith('ZSTD_') || code === 'ERR_ZSTD_ERROR';
}

// Zstd 的块头给出压缩字节长度。按格式定界，帧内出现魔数也不会误切。
async function* zstdFrames(input: AsyncIterable<Buffer>) {
    const reader = input[Symbol.asyncIterator]();
    let chunk: Buffer = Buffer.alloc(0);
    let position = 0;
    async function take(size: number, allowEof = false) {
        if (size <= chunk.length - position) {
            position += size;
            return chunk.subarray(position - size, position);
        }
        const parts = [chunk.subarray(position)];
        let remaining = size - parts[0].length;
        while (remaining > 0) {
            const next = await reader.next();
            if (next.done) {
                if (allowEof && remaining === size) return;
                throw new SyntaxError('Zstd 帧不完整');
            }
            chunk = next.value;
            position = Math.min(remaining, chunk.length);
            parts.push(chunk.subarray(0, position));
            remaining -= position;
        }
        return Buffer.concat(parts, size);
    }

    for (;;) {
        const magic = await take(4, true);
        if (!magic) return;
        const tag = magic.readUInt32LE();
        if (tag >= 0x184d2a50 && tag <= 0x184d2a5f) {
            let remaining = (await take(4))!.readUInt32LE();
            while (remaining > 0) {
                const size = Math.min(remaining, 64 * 1024);
                await take(size);
                remaining -= size;
            }
            continue;
        }
        if (tag !== 0xfd2fb528) throw new SyntaxError('无效的 Zstd 帧');
        const descriptor = (await take(1))!;
        const singleSegment = (descriptor[0] & 32) !== 0;
        const sizeFlag = descriptor[0] >> 6;
        const headerSize = (singleSegment ? 0 : 1) + [0, 1, 2, 4][descriptor[0] & 3] +
            (sizeFlag === 0 ? Number(singleSegment) : 1 << sizeFlag);
        const parts = [magic, descriptor, (await take(headerSize))!];
        for (;;) {
            const header = (await take(3))!;
            const block = header.readUIntLE(0, 3);
            const type = (block >> 1) & 3;
            if (type === 3) throw new SyntaxError('无效的 Zstd 数据块');
            parts.push(header, (await take(type === 1 ? 1 : block >> 3))!);
            if (block & 1) break;
        }
        if (descriptor[0] & 4) parts.push((await take(4))!);
        yield Buffer.concat(parts);
    }
}

async function* zstdChunks(input: AsyncIterable<Buffer>, limit: number) {
    let remaining = limit;
    const params = { [zlib.constants.ZSTD_d_windowLogMax]: Math.max(10, Math.ceil(Math.log2(limit))) };
    for await (const frame of zstdFrames(input)) {
        const chunk = zlib.zstdDecompressSync(frame, { params, maxOutputLength: Math.max(1, remaining) });
        remaining -= chunk.length;
        if (remaining < 0) throw new ConversationLimitError();
        yield chunk;
    }
}

export async function* conversationLines(info: ConversationFile, limits: { input: number; output: number; line: number },
    compressed = false) {
    if (info.size > limits.input) throw new ConversationLimitError();
    if (compressed && !zlib.zstdDecompressSync) return;
    const input = createReadStream(info.file, { end: limits.input });
    const stream = compressed ? zstdChunks(input, limits.output) : input as AsyncIterable<Buffer>;
    let total = 0;
    let pending: Buffer[] = [];
    let pendingBytes = 0;
    try {
        for await (const chunk of stream) {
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
        if (input.bytesRead > limits.input) throw new ConversationLimitError();
        if (pendingBytes) yield { text: Buffer.concat(pending, pendingBytes).toString('utf8'), terminated: false };
    } finally {
        input.destroy();
    }
}
