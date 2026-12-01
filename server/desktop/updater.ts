import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HttpError } from '../http/errors.js';
import { isProcessAlive } from '../mcp/runtime.js';
import { dataHome } from '../store/configStore.js';
import type { DesktopUpdateCheckResponse, DesktopUpdateStatus } from '../types.js';
import { APP_VERSION } from '../version.js';
import { execNative, readDesktopBundleInfo, type createDesktopNative } from './native.js';

const repository = 'AlgernonStephen/branch-lens';
const defaultFeed = `https://api.github.com/repos/${repository}/releases/latest`;
const maxDmgBytes = 256 * 1024 * 1024;
const shaFailure = '安装包 SHA-256 完整性校验失败，已中止安装';
const bundleFailure = '安装包中的枝镜应用标识无效，已中止安装';

class UpdateError extends Error {}

const prereleaseId = '(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)';
const semver = new RegExp(
    '^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)' +
    `(?:-(${prereleaseId}(?:\\.${prereleaseId})*))?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`
);
const isVersion = (value: unknown): value is string => typeof value === 'string' &&
    value === value.trim() && semver.test(value);

export function currentDesktopVersion(bundleVersion?: string): string {
    const override = process.env.BRANCH_LENS_CURRENT_VERSION_OVERRIDE;
    return isVersion(override) ? override : isVersion(bundleVersion) ? bundleVersion : APP_VERSION;
}

function compareNumeric(a: string, b: string): number {
    return Math.sign(a.length - b.length) || (a === b ? 0 : a < b ? -1 : 1);
}

export function compareVersions(a: string, b: string): number {
    if (!isVersion(a) || !isVersion(b)) throw new UpdateError('更新版本号不是有效的 SemVer');
    const [, majorA, minorA, patchA, preA] = a.match(semver)!;
    const [, majorB, minorB, patchB, preB] = b.match(semver)!;
    const core = compareNumeric(majorA, majorB) || compareNumeric(minorA, minorB) || compareNumeric(patchA, patchB);
    if (core || !preA || !preB) return core || Number(!preA) - Number(!preB);
    const left = preA.split('.');
    const right = preB.split('.');
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
        if (left[i] === right[i]) continue;
        const numericA = /^\d+$/.test(left[i]);
        const numericB = /^\d+$/.test(right[i]);
        if (numericA && numericB) return compareNumeric(left[i], right[i]);
        if (numericA !== numericB) return numericA ? -1 : 1;
        return left[i] < right[i] ? -1 : 1;
    }
    return Math.sign(left.length - right.length);
}

function parseUrl(value: unknown): URL | null {
    if (typeof value !== 'string') return null;
    try {
        const url = new URL(value);
        return url.username || url.password ? null : url;
    } catch {
        return null;
    }
}

function allowedLoopback(url: URL, value: string): boolean {
    return process.env.BRANCH_LENS_UPDATE_ALLOW_LOOPBACK === '1' && url.protocol === 'http:' &&
        (/^http:\/\/(?:127\.0\.0\.1|localhost):[0-9]+(?:\/|[?#]|$)/i.test(value));
}

export function isAllowedUpdateUrl(value: string): boolean {
    const url = parseUrl(value);
    if (!url) return false;
    if (allowedLoopback(url, value)) return true;
    if (url.protocol !== 'https:' || url.port) return false;
    return (url.hostname === 'github.com' && url.pathname.startsWith(`/${repository}/`)) ||
        url.hostname === 'objects.githubusercontent.com' || url.hostname === 'release-assets.githubusercontent.com';
}

const redirects = new Set([301, 302, 303, 307, 308]);

async function fetchUpdate(url: string, allow: (url: string) => boolean, signal: AbortSignal): Promise<Response> {
    for (let hops = 0; ; hops++) {
        if (!allow(url)) throw new UpdateError('更新地址或重定向目标不在允许范围内');
        const response = await fetch(url, { redirect: 'manual', signal, headers: { 'User-Agent': 'BranchLens-Updater' } });
        if (redirects.has(response.status)) {
            await response.body?.cancel();
            const location = response.headers.get('location');
            if (!location || hops === 5) throw new UpdateError('更新地址的重定向次数超限或缺少目标');
            url = new URL(location, url).href;
            continue;
        }
        if (!response.ok) {
            await response.body?.cancel();
            throw new UpdateError(`更新服务器返回 HTTP ${response.status}`);
        }
        return response;
    }
}

async function fetchText(url: string, allow = isAllowedUpdateUrl): Promise<string> {
    const response = await fetchUpdate(url, allow, AbortSignal.timeout(15_000));
    const reader = response.body?.getReader();
    if (!reader) throw new UpdateError('更新服务器返回空响应');
    const decoder = new TextDecoder();
    let size = 0;
    let result = '';
    try {
        for (;;) {
            const { value, done } = await reader.read();
            if (done) return result + decoder.decode();
            size += value.byteLength;
            if (size > 2 * 1024 * 1024) {
                await reader.cancel();
                throw new UpdateError('更新元数据超过大小限制');
            }
            result += decoder.decode(value, { stream: true });
        }
    } finally {
        reader.releaseLock();
    }
}

function checksum(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    return /^([a-fA-F0-9]{64})(?:[ \t]+[^\r\n]+)?$/.exec(value.trim())?.[1].toLowerCase();
}

function assetSize(size: unknown): number | undefined {
    return typeof size === 'number' && Number.isSafeInteger(size) && size > 0 ? size : undefined;
}

function text(value: unknown): string | undefined {
    return typeof value === 'string' ? value : undefined;
}

function record(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function releaseUrl(value: unknown): string | undefined {
    const url = parseUrl(value);
    return url && (url.protocol === 'https:' || allowedLoopback(url, value as string)) ? url.href : undefined;
}

interface Download {
    latestVersion: string;
    downloadUrl: string;
    sha256: string;
    releaseUrl?: string;
    assetSize?: number;
}

type CheckedUpdate = DesktopUpdateCheckResponse & (
    { status: 'available' } & Download | { status: 'up-to-date' | 'error' }
);

function downloadInfo(version: unknown, url: unknown, sha: unknown): Download {
    if (!isVersion(version)) throw new UpdateError('更新版本号不是有效的 SemVer');
    if (version.length > 200) throw new UpdateError('更新版本号过长，无法生成安装包文件名');
    if (typeof url !== 'string' || !isAllowedUpdateUrl(url)) throw new UpdateError('安装包下载地址不在允许范围内');
    const sha256 = checksum(sha);
    if (!sha256) throw new UpdateError('更新源缺少有效的 SHA-256 校验值');
    return { latestVersion: version, downloadUrl: url, sha256 };
}

function manifest(value: unknown, currentVersion: string) {
    const { version, tag, publishedAt, notes, url, sha256, size } = record(value);
    const download = downloadInfo(version, url, sha256);
    return {
        ...download, tag: text(tag), publishedAt: text(publishedAt),
        releaseNotes: text(notes), assetSize: assetSize(size),
        status: compareVersions(download.latestVersion, currentVersion) > 0 ? 'available' as const : 'up-to-date' as const
    };
}

export async function checkForDesktopUpdate(currentVersion: string, canAutoInstall: boolean): Promise<CheckedUpdate> {
    const base = { currentVersion, canAutoInstall };
    const upToDate = '当前已是最新版本';
    const available = '发现新版枝镜';
    try {
        const feedUrl = process.env.BRANCH_LENS_UPDATE_FEED_URL || defaultFeed;
        const feedOrigin = parseUrl(feedUrl)?.origin;
        // HTTPS 镜像由本机配置。镜像响应不能把下一跳扩大到任意 HTTPS 主机。
        const feed = record(JSON.parse(await fetchText(feedUrl, value => {
            const url = parseUrl(value);
            return (url?.protocol === 'https:' && url.origin === feedOrigin &&
                (feedUrl !== defaultFeed || value === defaultFeed)) || isAllowedUpdateUrl(value);
        })));
        if (!('tag_name' in feed)) {
            const result = manifest(feed, currentVersion);
            return { ...base, ...result, message: result.status === 'available' ? available : upToDate };
        }
        const tag = text(feed.tag_name);
        const latestVersion = tag?.replace(/^v/, '');
        if (!isVersion(latestVersion)) throw new UpdateError('发布标签不是有效的 SemVer');
        const assets = Array.isArray(feed.assets) ? feed.assets.map(record) : [];
        const release = { releaseUrl: releaseUrl(feed.html_url), tag, publishedAt: text(feed.published_at), releaseNotes: text(feed.body) };
        const assetManifestUrl = text(assets.find(asset => asset.name === 'latest-mac.json')?.browser_download_url);
        if (assetManifestUrl) {
            try {
                const result = manifest(JSON.parse(await fetchText(assetManifestUrl)), currentVersion);
                if (result.latestVersion !== latestVersion) throw new UpdateError('更新清单版本与发布标签不一致');
                return {
                    ...base, ...result, ...release, tag: result.tag ?? tag,
                    publishedAt: result.publishedAt ?? release.publishedAt, releaseNotes: result.releaseNotes ?? release.releaseNotes,
                    message: result.status === 'available' ? available : upToDate
                };
            } catch (error) {
                // 只有独立发布的同版本资产可以接替不可用的清单。
                if (!assets.some(asset => asset.name === `BranchLens-${latestVersion}-arm64.dmg`)) throw error;
            }
        }
        if (compareVersions(latestVersion, currentVersion) <= 0) {
            return { ...base, ...release, latestVersion, status: 'up-to-date', message: upToDate };
        }
        const dmgName = `BranchLens-${latestVersion}-arm64.dmg`;
        const dmg = assets.find(asset => asset.name === dmgName);
        const hashUrl = text(assets.find(asset => asset.name === `${dmgName}.sha256`)?.browser_download_url);
        if (!dmg || !hashUrl) throw new UpdateError('发布版本缺少 ARM64 安装包或 SHA-256 校验文件');
        const hash = await fetchText(hashUrl);
        return {
            ...base, ...release, ...downloadInfo(latestVersion, dmg.browser_download_url, hash), assetSize: assetSize(dmg.size),
            status: 'available', message: available
        };
    } catch (error) {
        return {
            ...base, status: 'error',
            message: error instanceof UpdateError ? error.message : '无法读取更新信息，请检查网络连接后重试'
        };
    }
}

const restoringMessage = '替换或重启枝镜失败，请检查应用目录权限后重试';

// renamex_np 的 RENAME_SWAP 同时交换两个目录名。新旧应用始终有完整路径。
const swapBundles = `
ObjC.bindFunction('renamex_np', ['int', ['string', 'string', 'unsigned int']]);
function run([target, staged]) {
    if ($.renamex_np(target, staged, 2) !== 0) throw Error('无法原子交换应用目录');
}`;

const quitRegisteredShell = `
ObjC.import('AppKit');
function run([pid, target]) {
    const shell = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(pid));
    if (shell.isNil()) return 'absent';
    if (ObjC.unwrap(shell.executableURL.URLByResolvingSymlinksInPath.path) !== target + '/Contents/MacOS/BranchLens' ||
        !shell.terminate) throw Error('无法退出已登记的枝镜客户端');
    const deadline = Date.now() + 10000;
    while (!shell.isTerminated && Date.now() < deadline) {
        $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.1));
    }
    if (!shell.isTerminated) throw Error('等待枝镜客户端退出超时');
    return 'stopped';
}`;

const installScript = `
import { execFile } from 'node:child_process';
import { lstat, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const { mount, target, original, home, result, state, shellPid, noRelaunch, ditto, hdiutil, open } = JSON.parse(process.argv[2]);
const exec = promisify(execFile);
const jxa = (source, ...args) => exec('/usr/bin/osascript', ['-l', 'JavaScript', '-e', source, ...args]);
const reopen = () => exec(open, ['-n', '-a', target, '--env', 'BRANCH_LENS_HOME=' + home, '--env', 'BRANCH_LENS_NODE_BIN=' + process.execPath]);
const detach = () => exec(hdiutil, ['detach', '-force', mount]);
const identity = async file => {
    const { dev, ino } = await lstat(file, { bigint: true });
    return dev + ':' + ino;
};
async function persist(fields) {
    const temp = result + '.' + process.pid;
    await writeFile(temp, JSON.stringify({ ...state, ...fields, updatedAt: new Date().toISOString() }), { mode: 0o600 });
    await rename(temp, result);
}
const interrupt = new AbortController();
for (const name of ['SIGHUP', 'SIGINT', 'SIGTERM']) process.on(name, () => interrupt.abort());
let transaction, staged, swapStarted = false, stopped = false, attached = true, keepBackup = false;
let problem;
const swap = () => jxa(${JSON.stringify(swapBundles)}, target, staged);
try {
    transaction = await mkdtemp(target + '.update.');
    staged = path.join(transaction, 'BranchLens.app');
    await exec(ditto, [path.join(mount, 'BranchLens.app'), staged]);
    interrupt.signal.throwIfAborted();
    if (!noRelaunch) {
        await persist({ phase: 'restarting', message: '枝镜即将重启以完成更新…', installerPid: process.pid });
        if (shellPid) stopped = (await jxa(${JSON.stringify(quitRegisteredShell)}, String(shellPid), target)).stdout.trim() === 'stopped';
    }
    if (await identity(target) !== original) throw Error('待更新的枝镜应用已经改变');
    interrupt.signal.throwIfAborted();
    swapStarted = true;
    await swap();
    await detach();
    attached = false;
    interrupt.signal.throwIfAborted();
    if (!noRelaunch) await reopen();
} catch {
    problem = ${JSON.stringify(restoringMessage)};
    // 子进程在系统调用返回前被中断时，也能按 inode 辨认旧版。
    if (swapStarted) {
        try {
            if (await identity(staged) === original) await swap();
        } catch {
            keepBackup = true;
            problem = '无法自动恢复旧版枝镜，请检查备份目录：' + transaction;
        }
    }
    if (stopped && !keepBackup) {
        try { await reopen(); } catch { problem += '。请手动打开原来的枝镜应用'; }
    }
}
const cleanup = await Promise.allSettled([
    transaction && !keepBackup && rm(transaction, { recursive: true }),
    (async () => {
        if (attached) await detach();
        await rm(path.dirname(mount), { recursive: true });
    })()
]);
if (cleanup.some(task => task.status === 'rejected')) problem = (problem ? problem + '。' : '') + '无法清理更新临时目录或挂载点';
await persist(problem ? { phase: 'error', message: problem, error: problem } : { phase: 'completed', message: '枝镜更新已完成' });
`;

async function downloadDmg(input: Download, part: string, onProgress: (bytes: number, total: number) => void): Promise<string> {
    const response = await fetchUpdate(input.downloadUrl, isAllowedUpdateUrl, AbortSignal.timeout(10 * 60_000));
    if (!response.body) throw new UpdateError('更新服务器返回空安装包');
    const size = assetSize(Number(response.headers.get('content-length'))) ?? input.assetSize ?? 0;
    if (size > maxDmgBytes) {
        await response.body.cancel();
        throw new UpdateError('安装包超过下载大小限制');
    }
    let bytes = 0;
    const hash = createHash('sha256');
    const progress = new Transform({
        transform(chunk: Buffer, _, callback) {
            bytes += chunk.length;
            if (bytes > maxDmgBytes) return callback(new UpdateError('安装包超过下载大小限制'));
            hash.update(chunk);
            onProgress(bytes, size);
            callback(null, chunk);
        }
    });
    onProgress(bytes, size);
    await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), progress,
        createWriteStream(part, { flags: 'wx', mode: 0o600 }));
    return hash.digest('hex');
}

export function createDesktopUpdater(
    native: Pick<ReturnType<typeof createDesktopNative>, 'info' | 'shellPid'>,
    { run = execNative, ditto = '/usr/bin/ditto', hdiutil = '/usr/bin/hdiutil', open = '/usr/bin/open' } = {}
) {
    let state: DesktopUpdateStatus = {
        phase: 'idle', downloadedBytes: 0, totalBytes: 0, percent: 0, message: '', updatedAt: new Date().toISOString()
    };
    let pendingCheck: Promise<CheckedUpdate> | undefined;
    let installFlight: Promise<void> | undefined;
    const updateDir = () => path.resolve(dataHome(), 'updates');
    const resultFile = () => path.join(updateDir(), 'install-result.json');
    function set(patch: Partial<DesktopUpdateStatus>) {
        state = { ...state, ...patch, updatedAt: new Date().toISOString() };
    }

    async function readResult(): Promise<(DesktopUpdateStatus & { installerPid?: number }) | undefined> {
        try {
            return JSON.parse(await readFile(resultFile(), 'utf8'));
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
    }

    async function status(): Promise<DesktopUpdateStatus> {
        const prior = state;
        if (installFlight || (prior.phase !== 'idle' && prior.phase !== 'restarting')) return prior;
        let saved = await readResult();
        if (saved?.phase === 'restarting' && !isProcessAlive(saved.installerPid ?? 0)) {
            // 进程可能刚刚写完终态退出，先读回结果再判定中断。
            const pid = saved.installerPid;
            saved = await readResult();
            if (saved?.phase === 'restarting' && saved.installerPid === pid) {
                const error = '安装进程已中断，请检查应用后重试';
                saved = { ...saved, phase: 'error', message: error, error, updatedAt: new Date().toISOString() };
            }
        }
        if (state === prior && saved && ['restarting', 'completed', 'error'].includes(saved.phase)) {
            const { installerPid, ...result } = saved;
            state = result;
        }
        return state;
    }

    function check(): Promise<CheckedUpdate> {
        return pendingCheck ??= (async () => {
            const prior = await status();
            if (!installFlight && prior.phase !== 'restarting') set({ phase: 'checking', message: '正在检查更新…' });
            const checking = state;
            try {
                const { appVersion, canAutoInstall } = await native.info();
                return await checkForDesktopUpdate(appVersion, canAutoInstall);
            } finally {
                if (state === checking) state = prior;
            }
        })().finally(() => { pendingCheck = undefined; });
    }

    async function apply(input: Download): Promise<void> {
        const dir = updateDir();
        const dmg = path.join(dir, `BranchLens-${input.latestVersion}-arm64.dmg`);
        const part = dmg + '.part';
        let jobDir: string | undefined;
        let mount: string | undefined;
        let attached = false;
        let outcome: Partial<DesktopUpdateStatus> | undefined;
        let failure: string | undefined;
        try {
            await mkdir(dir, { recursive: true, mode: 0o700 });
            await rm(resultFile(), { force: true });
            await rm(part, { force: true });
            const actual = await downloadDmg(input, part, (downloadedBytes, totalBytes) => set({
                downloadedBytes, totalBytes, percent: totalBytes ? Math.min(99, Math.floor(downloadedBytes / totalBytes * 100)) : 0
            }));
            set({ phase: 'verifying', totalBytes: state.downloadedBytes, percent: 100, message: '正在校验安装包…' });
            if (actual !== input.sha256) throw new UpdateError(shaFailure);
            await rename(part, dmg);
            set({ dmgPath: dmg });

            if (process.platform !== 'darwin') throw new UpdateError('挂载枝镜安装包需要 macOS');
            jobDir = await realpath(await mkdtemp(path.join(tmpdir(), 'branch-lens-update-')));
            mount = path.join(jobDir, 'mount');
            await mkdir(mount);
            try {
                await run(hdiutil, ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, dmg]);
                attached = true;
            } catch {
                throw new UpdateError('无法挂载枝镜安装包');
            }
            const source = path.join(mount, 'BranchLens.app');
            const bundle = await readDesktopBundleInfo(source, run);
            if (!bundle || (bundle.version && bundle.version !== input.latestVersion)) {
                set({ dmgPath: undefined });
                const error = bundle ? '安装包中的枝镜版本与更新清单不一致' : bundleFailure;
                await rm(dmg).catch(() => { throw new UpdateError(`${error}，无法删除磁盘映像`); });
                throw new UpdateError(error);
            }

            const { canAutoInstall, appBundlePath } = await native.info();
            if (!canAutoInstall || !appBundlePath) {
                try {
                    await run('/usr/bin/open', [mount]);
                } catch {
                    throw new UpdateError('无法在访达打开安装包');
                }
                mount = undefined; // 由用户在访达推出镜像。
                jobDir = undefined;
                outcome = { phase: 'manual-dmg', message: '请将 BranchLens.app 拖入「应用程序」并选择替换' };
                return;
            }

            set({ phase: 'installing', message: '正在替换枝镜应用…' });
            const { dev, ino } = await lstat(appBundlePath, { bigint: true });
            const script = path.join(jobDir, 'install.mjs');
            await writeFile(script, installScript, { mode: 0o600, flag: 'wx' });
            const noRelaunch = process.env.BRANCH_LENS_UPDATE_NO_RELAUNCH === '1';
            const result = resultFile();
            const args = JSON.stringify({
                mount, target: appBundlePath, original: `${dev}:${ino}`, state, result,
                home: path.resolve(dataHome()), shellPid: native.shellPid(appBundlePath), noRelaunch, ditto, hdiutil, open
            });
            await new Promise<void>((resolve, reject) => {
                const child = spawn(process.execPath, [script, args], { detached: true, stdio: 'ignore' });
                child.once('error', reject);
                child.once('spawn', () => {
                    // 从这里起安装进程独自负责卸载镜像和清理临时目录。
                    mount = undefined;
                    jobDir = undefined;
                    child.unref();
                    if (!noRelaunch) set({ phase: 'restarting', message: '枝镜即将重启以完成更新…' });
                });
                child.once('exit', code => code === 0 ? resolve() : reject(new UpdateError(restoringMessage)));
            });
            outcome = JSON.parse(await readFile(result, 'utf8')) as DesktopUpdateStatus;
        } catch (error) {
            failure = error instanceof UpdateError ? error.message : '安装枝镜更新失败，请重试';
        } finally {
            try {
                await rm(part, { force: true });
                if (mount && attached) await run(hdiutil, ['detach', '-force', mount]);
                if (mount) await rmdir(mount);
                if (jobDir) await rm(jobDir, { recursive: true, force: true });
            } catch {
                failure ??= '无法清理更新临时文件或卸载安装包';
            }
            if (failure) set({ phase: 'error', message: failure, error: failure });
            else if (outcome) set(outcome);
            installFlight = undefined;
        }
    }

    async function beginInstall(body: Record<string, unknown>): Promise<void> {
        const { latestVersion, downloadUrl, sha256, releaseUrl: suppliedReleaseUrl } = body;
        try {
            if ((await status()).phase === 'restarting') {
                installFlight = undefined;
                return;
            }
            set({
                phase: 'checking', message: '正在检查更新…', error: undefined, dmgPath: undefined,
                targetVersion: undefined, releaseUrl: undefined, downloadedBytes: 0, totalBytes: 0, percent: 0
            });
            let input: Download;
            if (latestVersion !== undefined && downloadUrl !== undefined && sha256 !== undefined) {
                input = { ...downloadInfo(latestVersion, downloadUrl, sha256), releaseUrl: releaseUrl(suppliedReleaseUrl) };
                if (compareVersions(input.latestVersion, (await native.info()).appVersion) <= 0) throw new UpdateError('当前已是最新版本');
                const url = new URL(input.downloadUrl);
                // 共享 CDN 上的对象没有仓库身份。显式传入的摘要必须能在可信发布源找到。
                if (url.protocol === 'https:' && !(url.hostname === 'github.com' &&
                    url.pathname.startsWith(`/${repository}/releases/download/`))) {
                    const published = await check();
                    if (published.status !== 'available' || published.latestVersion !== input.latestVersion || published.sha256 !== input.sha256) {
                        throw new UpdateError('安装包与发布源的版本或 SHA-256 不一致');
                    }
                }
            } else {
                const update = await check();
                if (update.status !== 'available') throw new UpdateError(update.message);
                input = update;
            }
            set({
                phase: 'downloading', targetVersion: input.latestVersion, releaseUrl: input.releaseUrl,
                downloadedBytes: 0, totalBytes: input.assetSize ?? 0, percent: 0, dmgPath: undefined, error: undefined,
                message: '正在下载安装包…'
            });
            void apply(input);
        } catch (error) {
            installFlight = undefined;
            const message = error instanceof UpdateError ? error.message : '无法开始安装枝镜更新';
            if (state.phase === 'checking') {
                const upToDate = message === '当前已是最新版本';
                set({ phase: upToDate ? 'idle' : 'error', message, error: upToDate ? undefined : message });
            }
            throw new HttpError(400, message);
        }
    }

    async function install(body: Record<string, unknown>): Promise<DesktopUpdateStatus> {
        await (installFlight ??= beginInstall(body));
        return state;
    }

    return { check, status, install };
}
