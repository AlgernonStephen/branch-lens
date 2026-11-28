import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { dataHome } from '../store/configStore.js';
import type { BranchLensHost } from '../types.js';

export interface RuntimeInfo {
    port: number;
    pid: number;
    token: string;
    startedAt: string;
    version?: string;
    host?: BranchLensHost;
    apiLevel?: number;
}

export const MCP_SERVER_NOT_RUNNING_ERROR = '请先启动 BranchLens';

export function runtimeFilePath(home = dataHome()): string {
    return path.join(home, 'runtime.json');
}

export function generateMcpToken(): string {
    return randomBytes(32).toString('hex');
}

/**
 * 使用常量时间比较（`crypto.timingSafeEqual`）校验 MCP 令牌。
 * 先对双方做 SHA-256 定长摘要，避免不同长度输入触发 RangeError 或暴露长度信息。
 */
export function verifyMcpToken(expected: string, provided: string | undefined | null): boolean {
    if (!expected || typeof provided !== 'string' || !provided) {
        return false;
    }
    const a = createHash('sha256').update(expected, 'utf8').digest();
    const b = createHash('sha256').update(provided, 'utf8').digest();
    return timingSafeEqual(a, b);
}

/**
 * 检查本机进程是否存活：使用 `process.kill(pid, 0)`。
 * - 成功返回或抛出 EPERM 表示进程存在；
 * - 抛出 ESRCH 或 PID 非法表示进程不存在。
 */
export function isProcessAlive(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0) {
        return false;
    }
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (err) {
        return (err as NodeJS.ErrnoException).code === 'EPERM';
    }
}

export async function writeRuntimeInfo(info: RuntimeInfo): Promise<string> {
    const file = runtimeFilePath();
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(info, null, 2)}\n`, { mode: 0o600 });
    await fs.chmod(tmp, 0o600).catch(() => {});
    try {
        await fs.rename(tmp, file);
    }
    catch (err) {
        await fs.rm(tmp, { force: true }).catch(() => {});
        throw err;
    }
    return file;
}

export async function removeRuntimeInfo(expectedPid?: number, home?: string): Promise<void> {
    const file = runtimeFilePath(home);
    if (expectedPid !== undefined) {
        try {
            const raw = JSON.parse(await fs.readFile(file, 'utf8')) as Partial<RuntimeInfo> | null;
            if (raw?.pid !== expectedPid) {
                return;
            }
        }
        catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
                return;
            }
            if (!(err instanceof SyntaxError)) throw err;
        }
    }
    await fs.rm(file, { force: true });
}

export async function readLiveRuntimeInfo(opts: {
    checkPid?: (pid: number) => boolean;
    cleanupStale?: boolean;
    dataHome?: string;
} = {}): Promise<RuntimeInfo | null> {
    const file = runtimeFilePath(opts.dataHome);
    let parsed: unknown;
    try {
        parsed = JSON.parse(await fs.readFile(file, 'utf8'));
    }
    catch (error) {
        if (opts.cleanupStale && (error as NodeJS.ErrnoException).code !== 'ENOENT') {
            if (!(error instanceof SyntaxError)) throw error;
            await removeRuntimeInfo(undefined, opts.dataHome);
        }
        return null;
    }
    const obj = parsed as Partial<RuntimeInfo> | null;
    if (
        typeof obj?.port !== 'number'
        || !Number.isInteger(obj.port)
        || obj.port < 1
        || obj.port > 65535
        || typeof obj.pid !== 'number'
        || !Number.isInteger(obj.pid)
        || obj.pid <= 0
        || typeof obj.token !== 'string'
        || !obj.token
        || (opts.cleanupStale && (typeof obj.startedAt !== 'string' || !obj.startedAt))
    ) {
        if (opts.cleanupStale) await removeRuntimeInfo(undefined, opts.dataHome);
        return null;
    }
    const checkPid = opts.checkPid ?? isProcessAlive;
    if (!checkPid(obj.pid)) {
        if (opts.cleanupStale) await removeRuntimeInfo(obj.pid, opts.dataHome);
        return null;
    }
    return {
        port: obj.port,
        pid: obj.pid,
        token: obj.token,
        startedAt: typeof obj.startedAt === 'string' ? obj.startedAt : '',
        ...(obj.version !== undefined && { version: obj.version }),
        ...(obj.host !== undefined && { host: obj.host }),
        ...(obj.apiLevel !== undefined && { apiLevel: obj.apiLevel })
    };
}

/**
 * 判断当前进程是否已作为主服务监听并写入了有效的 `runtime.json`（`pid === process.pid`）。
 * 仅当返回 `true` 时，才允许向 Codex 注入 BranchLens MCP Server 与提示词，避免进程内测试/未监听场景误报「请先启动 BranchLens」。
 */
export async function isCurrentProcessRuntimeLive(opts: {
    expectedPid?: number;
    checkPid?: (pid: number) => boolean;
} = {}): Promise<boolean> {
    const expectedPid = opts.expectedPid ?? process.pid;
    const info = await readLiveRuntimeInfo({ checkPid: opts.checkPid });
    return info !== null && info.pid === expectedPid;
}
