import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { HttpError } from '../http/errors.js';
import { dataHome } from '../store/configStore.js';
import type { BranchLensHost, DesktopInfoResponse } from '../types.js';
import { APP_VERSION } from '../version.js';

export const desktopBundleId = 'com.branchlens.desktop';
export const desktopPlist = 'Contents/Info.plist';
export type NativeExec = (file: string, args: string[]) => Promise<{ stdout: string }>;
export const execNative: NativeExec = (file, args) => promisify(execFile)(file, args);

export async function existingAppBundle(value: unknown): Promise<string | null> {
    if (typeof value !== 'string' || !path.isAbsolute(value) || !value.endsWith('.app') || value.includes('\0')) return null;
    try {
        const resolved = await realpath(value);
        return resolved.endsWith('.app') && (await stat(resolved)).isDirectory() ? resolved : null;
    } catch (error) {
        if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) return null;
        throw error;
    }
}

export async function readDesktopBundleInfo(bundle: string, run: NativeExec = execNative): Promise<{ version?: string } | null> {
    const plist = path.join(bundle, desktopPlist);
    try {
        if (await realpath(plist) !== plist || !(await stat(plist)).isFile()) return null;
        const { stdout } = await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist]);
        const info = JSON.parse(stdout);
        if (info?.CFBundleIdentifier !== desktopBundleId) return null;
        return { version: typeof info.CFBundleShortVersionString === 'string' ? info.CFBundleShortVersionString : undefined };
    } catch (error) {
        if (error instanceof SyntaxError || ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP', 1].includes(
            (error as NodeJS.ErrnoException).code ?? ''
        )) return null;
        throw error;
    }
}

export function createDesktopNative(
    host: BranchLensHost,
    currentVersion: (bundleVersion?: string) => string,
    { platform = process.platform, run = execNative }: { platform?: NodeJS.Platform; run?: NativeExec } = {}
) {
    let registered: { appBundlePath: string; shellPid?: number } | undefined;
    const macOnly = () => {
        if (platform !== 'darwin') throw new HttpError(501, '此操作仅支持 macOS');
    };

    async function describe(appBundlePath: string | null, bundle: { version?: string } | null): Promise<DesktopInfoResponse> {
        const canAutoInstall = bundle !== null && appBundlePath !== null && await Promise.all([
            access(appBundlePath, constants.W_OK),
            access(path.dirname(appBundlePath), constants.W_OK)
        ]).then(() => true, () => false);
        return {
            platform, arch: process.arch,
            shellType: appBundlePath || (host === 'desktop' && platform === 'darwin') ? 'macos-chrome-shell' : 'browser',
            appVersion: currentVersion(bundle?.version), coreVersion: APP_VERSION, nodeVersion: process.versions.node,
            appBundlePath, packaged: appBundlePath !== null, canAutoInstall, dataHome: dataHome()
        };
    }

    return {
        async info() {
            const appBundlePath = await existingAppBundle(registered?.appBundlePath) ??
                await existingAppBundle(process.env.BRANCH_LENS_APP_BUNDLE);
            const bundle = appBundlePath && platform === 'darwin' ? await readDesktopBundleInfo(appBundlePath, run) : null;
            return describe(appBundlePath, bundle);
        },
        async registerShell(value: unknown, shellPid: unknown) {
            macOnly();
            if (shellPid !== undefined && (typeof shellPid !== 'number' || !Number.isSafeInteger(shellPid) || shellPid <= 0 || shellPid > 0x7fffffff)) {
                throw new HttpError(400, '参数 shellPid 必须为正整数进程号');
            }
            const appBundlePath = await existingAppBundle(value);
            const bundle = appBundlePath && await readDesktopBundleInfo(appBundlePath, run);
            if (!appBundlePath || !bundle) {
                throw new HttpError(400, 'appBundlePath 必须指向有效的枝镜应用（com.branchlens.desktop）');
            }
            registered = { appBundlePath, shellPid };
            return { ok: true as const, ...await describe(appBundlePath, bundle) };
        },
        shellPid(appBundlePath: string) {
            if (registered?.appBundlePath === appBundlePath) return registered.shellPid;
            const pid = process.env.BRANCH_LENS_SHELL_PID;
            return pid && /^[1-9]\d{0,9}$/.test(pid) && Number(pid) <= 0x7fffffff ? Number(pid) : undefined;
        },
        async pickFolder() {
            macOnly();
            try {
                const { stdout } = await run('/usr/bin/osascript', [
                    '-e', 'POSIX path of (choose folder with prompt "选择要打开的 Git 项目文件夹")'
                ]);
                return stdout.replace(/\r?\n$/, '');
            } catch (error) {
                const failure = error as { code?: number; stderr?: string };
                if (failure.code === 1 || failure.code === -128 || failure.stderr?.includes('(-128)')) return null;
                throw new HttpError(500, '无法打开原生文件夹选择窗口');
            }
        },
        async openDataDir() {
            macOnly();
            const dir = path.resolve(dataHome());
            try {
                await mkdir(dir, { recursive: true });
                await run('/usr/bin/open', [dir]);
            } catch {
                throw new HttpError(500, '无法打开枝镜数据目录');
            }
            return dir;
        }
    };
}
