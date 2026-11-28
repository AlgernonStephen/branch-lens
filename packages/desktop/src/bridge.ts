export interface DesktopVersionInfo {
    appVersion: string;
    coreVersion: string;
    electronVersion: string;
    chromeVersion: string;
    nodeVersion: string;
    platform: NodeJS.Platform;
    arch: string;
    packaged: boolean;
}

export interface DesktopUpdateResult {
    status: 'disabled' | 'checking' | 'available' | 'up-to-date' | 'error';
    message: string;
    latestVersion?: string;
}

export type DesktopMenuAction =
    | { type: 'open-repo'; repoPath: string }
    | { type: 'navigate-mode'; mode: 'tree' | 'compare' | 'annotate' | 'chronicle' }
    | { type: 'open-settings'; tab?: 'ai' | 'repo' | 'agent' | 'env' | 'about' }
    | { type: 'open-task'; taskId: string }
    | { type: 'toggle-theme' }
    | { type: 'check-updates' };

export interface DesktopNotification {
    title: string;
    body: string;
    taskId?: string;
}

export interface BranchLensDesktopBridge {
    readonly platform: NodeJS.Platform;
    readonly isMac: boolean;
    pickFolder: () => Promise<string | null>;
    resolveDroppedPath: (file: File) => string | null;
    notify: (payload: DesktopNotification) => Promise<boolean>;
    getVersions: () => Promise<DesktopVersionInfo>;
    checkForUpdates: () => Promise<DesktopUpdateResult>;
    openDataDir: () => Promise<boolean>;
    onAction: (listener: (action: DesktopMenuAction) => void) => () => void;
}

export const DESKTOP_IPC = {
    pickFolder: 'desktop:pick-folder',
    notify: 'desktop:notify',
    getVersions: 'desktop:get-versions',
    checkForUpdates: 'desktop:check-for-updates',
    openDataDir: 'desktop:open-data-dir',
    action: 'desktop:action'
} as const;

export const DESKTOP_BRIDGE_KEYS = [
    'platform', 'isMac', 'pickFolder', 'resolveDroppedPath', 'notify',
    'getVersions', 'checkForUpdates', 'openDataDir', 'onAction'
] as const satisfies readonly (keyof BranchLensDesktopBridge)[];

type RequestHandlers = Pick<BranchLensDesktopBridge,
    'pickFolder' | 'notify' | 'getVersions' | 'checkForUpdates' | 'openDataDir'>;
type ActionListener = (event: unknown, action: DesktopMenuAction) => void;

export function createDesktopBridge(deps: {
    platform: NodeJS.Platform;
    getPathForFile: (file: File) => string;
    invoke: <T>(channel: typeof DESKTOP_IPC[keyof RequestHandlers], ...args: unknown[]) => Promise<T>;
    on: (channel: typeof DESKTOP_IPC.action, listener: ActionListener) => void;
    off: (channel: typeof DESKTOP_IPC.action, listener: ActionListener) => void;
}): BranchLensDesktopBridge {
    return Object.freeze({
        platform: deps.platform,
        isMac: deps.platform === 'darwin',
        pickFolder: () => deps.invoke<string | null>(DESKTOP_IPC.pickFolder),
        resolveDroppedPath: (file: File) => deps.getPathForFile(file) || null,
        notify: (payload: DesktopNotification) => deps.invoke<boolean>(DESKTOP_IPC.notify, payload),
        getVersions: () => deps.invoke<DesktopVersionInfo>(DESKTOP_IPC.getVersions),
        checkForUpdates: () => deps.invoke<DesktopUpdateResult>(DESKTOP_IPC.checkForUpdates),
        openDataDir: () => deps.invoke<boolean>(DESKTOP_IPC.openDataDir),
        onAction: (listener: (action: DesktopMenuAction) => void) => {
            const forward: ActionListener = (_event, action) => listener(action);
            deps.on(DESKTOP_IPC.action, forward);
            return () => deps.off(DESKTOP_IPC.action, forward);
        }
    });
}

export function isDesktopNotification(value: unknown): value is DesktopNotification {
    if (typeof value !== 'object' || value === null) return false;
    const data = value as Record<string, unknown>;
    return Object.keys(data).every(key => ['title', 'body', 'taskId'].includes(key))
        && typeof data.title === 'string' && data.title.trim().length > 0 && data.title.length <= 120
        && typeof data.body === 'string' && data.body.length <= 1000
        && (data.taskId === undefined || (typeof data.taskId === 'string' && /^[\w-]{1,64}$/.test(data.taskId)));
}
