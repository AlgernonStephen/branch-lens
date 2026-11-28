import type { DesktopUpdateResult } from './bridge.js';

type UpdateInfo = { version: string };
type UpdateEvent = 'update-available' | 'update-not-available';
type UpdateListener = (info: UpdateInfo) => void;
interface AutoUpdater {
    autoDownload: boolean;
    autoInstallOnAppQuit: boolean;
    on: (event: UpdateEvent, listener: UpdateListener) => void;
    removeListener: (event: UpdateEvent, listener: UpdateListener) => void;
    checkForUpdates: () => Promise<unknown>;
}

const errorResult = (error: unknown): DesktopUpdateResult => ({
    status: 'error', message: `检查更新失败：${error instanceof Error ? error.message : String(error)}`
});

export function createUpdater(options?: {
    enabled: boolean;
    packaged: boolean;
    configured: boolean;
    load: () => AutoUpdater;
}) {
    let checking = false;
    return {
        async checkForUpdates(): Promise<DesktopUpdateResult> {
            if (!options?.enabled || !options.packaged || !options.configured) {
                return { status: 'disabled', message: '自动更新未启用，请通过当前安装渠道获取新版本。' };
            }
            if (checking) return { status: 'checking', message: '正在检查更新。' };
            checking = true;
            try {
                const updater = options.load();
                updater.autoDownload = false;
                updater.autoInstallOnAppQuit = false;
                let result: DesktopUpdateResult = { status: 'error', message: '更新服务未返回版本结果。' };
                const available = ({ version }: UpdateInfo) => {
                    result = { status: 'available', message: `发现新版本 ${version}。`, latestVersion: version };
                };
                const notAvailable = () => {
                    result = { status: 'up-to-date', message: '当前已是最新版本。' };
                };
                updater.on('update-available', available);
                updater.on('update-not-available', notAvailable);
                try {
                    await updater.checkForUpdates();
                    return result;
                } finally {
                    updater.removeListener('update-available', available);
                    updater.removeListener('update-not-available', notAvailable);
                }
            } catch (error) {
                return errorResult(error);
            } finally {
                checking = false;
            }
        }
    };
}
