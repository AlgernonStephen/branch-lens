import { existsSync, mkdirSync, promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, Notification, screen, shell } from 'electron';
import { connectOrStart, APP_VERSION } from 'branch-lens/launcher';
import type { RepoTreeResponse } from '../../../server/types.js';
import { DESKTOP_BRIDGE_KEYS, DESKTOP_IPC, isDesktopNotification, type DesktopMenuAction, type DesktopNotification } from './bridge.js';
import { createDesktopApi, subscribeDesktopEvents } from './events.js';
import { setDesktopMenu } from './menu.js';
import { attachSecurityGuards, createWindowWebPreferences, isTrustedDesktopSender } from './security.js';
import { createDesktopStatePersister, decideCloseAction, MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH, readDesktopState, STATE_WRITE_DEBOUNCE_MS } from './state.js';
import { createDesktopTray } from './tray.js';
import { createUpdater } from './updater.js';

const require = createRequire(import.meta.url);
const smoke = process.env.BRANCH_LENS_DESKTOP_SMOKE === '1';
const mac = process.platform === 'darwin';
const dataHome = path.resolve(process.env.BRANCH_LENS_HOME || path.join(homedir(), '.branch-lens'));
process.env.BRANCH_LENS_HOME = dataHome;
const userData = path.join(dataHome, 'desktop');
mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
app.setPath('sessionData', userData);

function reportError(title: string, error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    if (smoke) console.error(title, message);
    else dialog.showErrorBox(title, message);
}

function runAction(title: string, action: () => Promise<unknown>) {
    void action().catch(error => reportError(title, error));
}

async function findDirectory(args: string[], cwd: string): Promise<string | null> {
    for (const arg of args) {
        if (!arg || arg.startsWith('-')) continue;
        const candidate = path.resolve(cwd, arg);
        try {
            if ((await fs.stat(candidate)).isDirectory()) return candidate;
        } catch (error) {
            const { code } = error as NodeJS.ErrnoException;
            if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
        }
    }
    return null;
}

async function runSmoke(window: BrowserWindow, server: Awaited<ReturnType<typeof connectOrStart>>) {
    const { bridgeKeys, hasRoot } = await window.webContents.executeJavaScript(`({
        bridgeKeys: Object.keys(window.branchLensDesktop ?? {}),
        hasRoot: document.getElementById('root') !== null
    })`) as { bridgeKeys: string[]; hasRoot: boolean };
    const screenshot = process.env.BRANCH_LENS_DESKTOP_SMOKE_SCREENSHOT;
    if (screenshot) {
        const image = await window.webContents.capturePage();
        await fs.writeFile(screenshot, image.toPNG());
    }
    const ok = hasRoot && bridgeKeys.length === DESKTOP_BRIDGE_KEYS.length
        && DESKTOP_BRIDGE_KEYS.every(key => bridgeKeys.includes(key));
    const result = JSON.stringify({ ok, bridgeKeys, hasRoot, url: server.url, reused: server.reused }, null, 2) + '\n';
    const output = process.env.BRANCH_LENS_DESKTOP_SMOKE_OUT;
    if (output) await fs.writeFile(output, result);
    else process.stdout.write(result);
    if (!ok) throw new Error('页面缺少根节点或桌面桥接接口不完整。');
}

const WINDOW_SHOW_FALLBACK_MS = 2500;
const DARK_WINDOW_BG = '#08090d';
const LIGHT_WINDOW_BG = '#edf1f8';

function startDesktop() {
    let window: BrowserWindow | undefined;
    let launch: Awaited<ReturnType<typeof connectOrStart>> | undefined;
    let persistBounds: (() => void) | undefined;
    let clearShowFallback: (() => void) | undefined;
    let disconnectEvents: (() => void) | undefined;
    let tray: ReturnType<typeof createDesktopTray> | undefined;
    let activeRepoPath: string | null = null;
    let initialWindowRevealed = false;
    let quitting = false;
    let quitReady = false;
    let exitCode = 0;
    let repoSelection = Promise.resolve();

    function showWindow() {
        if (!window || window.isDestroyed()) return;
        initialWindowRevealed = true;
        clearShowFallback?.();
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
    }

    function sendAction(action: DesktopMenuAction) {
        showWindow();
        if (!window || window.isDestroyed()) return;
        window.webContents.send(DESKTOP_IPC.action, action);
    }

    function enqueueFolder(args: string[], cwd: string) {
        repoSelection = repoSelection.then(async () => {
            const folder = await findDirectory(args, cwd);
            await startup;
            if (folder && window && !quitting) {
                await selectRepo(folder);
            }
        }).catch(error => reportError('无法打开仓库', error));
    }

    async function selectRepo(repoPath: string) {
        if (!launch) return;
        const resolved = path.resolve(repoPath);
        if (activeRepoPath && path.resolve(activeRepoPath) === resolved) {
            if (!quitting) sendAction({ type: 'open-repo', repoPath: activeRepoPath });
            return;
        }
        const api = createDesktopApi(new URL(launch.url).origin);
        const result = await api<RepoTreeResponse>('/api/repo/select', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repoPath })
        });
        activeRepoPath = result.repoPath;
        // 服务端 selectRepo 已返回树并通过 SSE 广播 repo:update，渲染进程按 repoPath 去重避免二次水合
        if (!quitting) sendAction({ type: 'open-repo', repoPath: result.repoPath });
    }

    app.on('open-file', (event, file) => {
        event.preventDefault();
        enqueueFolder([file], process.cwd());
    });
    app.on('second-instance', (_event, argv, cwd) => {
        showWindow();
        enqueueFolder(argv.slice(process.defaultApp ? 2 : 1), cwd);
    });
    app.on('activate', showWindow);
    app.on('window-all-closed', () => app.quit());
    app.on('before-quit', event => {
        if (quitReady) return;
        event.preventDefault();
        if (quitting) return;
        quitting = true;
        void (async () => {
            await startup;
            clearShowFallback?.();
            disconnectEvents?.();
            tray?.destroy();
            try {
                persistBounds?.();
            } catch (error) {
                reportError('无法保存窗口设置', error);
            }
            try {
                if (launch && !launch.reused) await launch.stop?.();
            } catch (error) {
                exitCode = 1;
                reportError('无法停止枝镜服务', error);
            }
            quitReady = true;
            if (exitCode) app.exit(exitCode);
            else app.quit();
        })();
    });

    async function boot() {
        if (quitting) return;
        const appDir = app.getAppPath();
        const resources = app.isPackaged ? process.resourcesPath : path.resolve(appDir, '../../dist');
        const icons = app.isPackaged ? resources : path.join(appDir, 'build');
        if (app.isPackaged) {
            process.env.BRANCH_LENS_PROMPTS_DIR = path.join(resources, 'prompts');
            process.env.BRANCH_LENS_CLI_PATH = path.join(resources, 'cli.js');
        } else process.env.BRANCH_LENS_PROMPTS_DIR ??= path.join(resources, 'prompts');
        if (process.platform === 'win32') app.setAppUserModelId('com.branchlens.desktop');

        const portEnv = process.env.BRANCH_LENS_PORT;
        const server = launch = await connectOrStart({
            host: 'desktop', webRootDir: path.join(resources, 'web'),
            port: portEnv === undefined ? undefined : Number(portEnv),
            cwd: app.isPackaged ? homedir() : process.cwd()
        });
        if (quitting) return;

        const origin = new URL(server.url).origin;
        const api = createDesktopApi(origin);
        const state = readDesktopState(dataHome);
        const { x, y, width, height } = state.bounds;
        const visiblePosition = x !== undefined && y !== undefined && screen.getAllDisplays().some(({ workArea }) =>
            x < workArea.x + workArea.width - 64 && y < workArea.y + workArea.height - 64
            && x + width > workArea.x + 64 && y >= workArea.y);
        const win = window = new BrowserWindow({
            width, height, ...(visiblePosition ? { x, y } : {}),
            minWidth: MIN_WINDOW_WIDTH, minHeight: MIN_WINDOW_HEIGHT,
            title: 'BranchLens（枝镜）', show: false,
            backgroundColor: nativeTheme.shouldUseDarkColors ? DARK_WINDOW_BG : LIGHT_WINDOW_BG,
            icon: path.join(icons, 'icon.png'),
            ...(mac ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 14 } } : {}),
            webPreferences: createWindowWebPreferences(path.join(import.meta.dirname, 'preload.cjs'))
        });
        attachSecurityGuards(win.webContents, origin, url => {
            runAction('无法打开外部链接', () => shell.openExternal(new URL(url).href));
        });

        const statePersister = createDesktopStatePersister(dataHome, {
            debounceMs: STATE_WRITE_DEBOUNCE_MS,
            onError: error => reportError('无法保存窗口设置', error)
        });
        const captureBounds = () => {
            if (win.isDestroyed()) return null;
            state.bounds = win.getNormalBounds();
            return state;
        };
        const schedulePersistBounds = () => statePersister.schedule(captureBounds);
        persistBounds = () => {
            captureBounds();
            statePersister.flushSync(state);
        };
        win.on('resize', schedulePersistBounds);
        win.on('move', schedulePersistBounds);

        let showFallbackTimer: ReturnType<typeof setTimeout> | undefined;
        clearShowFallback = () => {
            if (showFallbackTimer !== undefined) {
                clearTimeout(showFallbackTimer);
                showFallbackTimer = undefined;
            }
        };
        const revealInitialWindow = () => {
            clearShowFallback?.();
            if (initialWindowRevealed || quitting || win.isDestroyed()) return;
            initialWindowRevealed = true;
            win.show();
        };
        win.once('ready-to-show', revealInitialWindow);
        win.once('show', () => {
            initialWindowRevealed = true;
            clearShowFallback?.();
        });
        win.once('hide', () => clearShowFallback?.());
        showFallbackTimer = setTimeout(revealInitialWindow, WINDOW_SHOW_FALLBACK_MS);
        showFallbackTimer.unref?.();

        let prompting = false;
        win.on('close', event => {
            const action = decideCloseAction({ closeBehavior: state.closeBehavior, reusedServer: server.reused, isQuitting: quitting });
            if (action === 'allow') {
                try {
                    persistBounds?.();
                } catch (error) {
                    reportError('无法保存窗口设置', error);
                }
                return;
            }
            event.preventDefault();
            if (action === 'quit') app.quit();
            else if (action === 'hide') {
                win.hide();
                schedulePersistBounds();
            } else if (!prompting) {
                prompting = true;
                runAction('无法保存关闭设置', async () => {
                    try {
                        const { response, checkboxChecked } = await dialog.showMessageBox(win, {
                            type: 'question', title: '关闭枝镜', message: '关闭主窗口后如何运行枝镜？',
                            buttons: ['最小化到托盘继续运行',
                                action === 'ask-shared' ? '退出客户端（共享服务将继续运行）' : '退出并停止服务',
                                '取消'],
                            defaultId: 0, cancelId: 2, checkboxLabel: '记住我的选择'
                        });
                        if (quitting || response === 2) return;
                        if (checkboxChecked) state.closeBehavior = response === 0 ? 'minimize-to-tray' : 'quit';
                        if (response === 0) {
                            win.hide();
                            schedulePersistBounds();
                        } else app.quit();
                    } finally {
                        prompting = false;
                    }
                });
            }
        });
        win.on('closed', () => {
            clearShowFallback?.();
            window = undefined;
            persistBounds = () => statePersister.flushSync(state);
        });

        const pickFolder = async () => {
            const chooser = await dialog.showOpenDialog(win, { title: '选择 Git 仓库目录', properties: ['openDirectory'] });
            return chooser.canceled ? null : chooser.filePaths[0];
        };
        const openDataDir = async () => {
            const error = await shell.openPath(dataHome);
            if (error) throw new Error(`无法打开枝镜数据目录：${error}`);
            return true;
        };
        const notices = new Set<Notification>();
        const notify = ({ title, body, taskId }: DesktopNotification) => {
            if (!Notification.isSupported()) return false;
            const notification = new Notification({ title, body });
            notices.add(notification);
            notification.once('click', () => {
                if (!quitting) {
                    if (taskId) sendAction({ type: 'open-task', taskId });
                    else showWindow();
                }
            });
            notification.once('close', () => notices.delete(notification));
            notification.once('failed', (_event, error) => {
                notices.delete(notification);
                console.error('无法显示系统通知', error);
            });
            notification.show();
            return true;
        };

        const updater = createUpdater({
            enabled: process.env.BRANCH_LENS_DESKTOP_UPDATES === '1',
            packaged: app.isPackaged,
            configured: app.isPackaged && existsSync(path.join(resources, 'app-update.yml')),
            load: () => require('electron-updater').autoUpdater
        });
        const handlers = {
            [DESKTOP_IPC.pickFolder]: pickFolder,
            [DESKTOP_IPC.notify]: (payload: unknown) => {
                if (!isDesktopNotification(payload)) throw new Error('系统通知内容无效。');
                return notify(payload);
            },
            [DESKTOP_IPC.getVersions]: () => ({
                appVersion: app.getVersion(), coreVersion: APP_VERSION,
                electronVersion: process.versions.electron, chromeVersion: process.versions.chrome,
                nodeVersion: process.versions.node, platform: process.platform,
                arch: process.arch, packaged: app.isPackaged
            }),
            [DESKTOP_IPC.checkForUpdates]: updater.checkForUpdates,
            [DESKTOP_IPC.openDataDir]: openDataDir
        };
        for (const [channel, handler] of Object.entries(handlers)) {
            ipcMain.handle(channel, (event, payload: unknown) => {
                if (!isTrustedDesktopSender(event, win.webContents, origin)) {
                    throw new Error('桌面接口仅供枝镜主窗口使用。');
                }
                return handler(payload);
            });
        }

        const menuActions = {
            chooseRepo: () => runAction('无法打开仓库', async () => {
                const folder = await pickFolder();
                if (folder) enqueueFolder([folder], process.cwd());
            }),
            openRepo: (folder: string) => enqueueFolder([folder], process.cwd()),
            openDataDir: () => runAction('无法打开数据目录', openDataDir),
            sendAction
        };
        setDesktopMenu([], menuActions);
        const desktopTray = tray = createDesktopTray(icons, {
            showWindow,
            stopAllPreviews: () => runAction('无法停止预览', () => api('/api/instances/stop', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ all: true })
            }))
        });

        // 窗口已通过 ready-to-show（配背景色与超时兜底）尽早显示；loadURL 兑现后 preload 桥接已就绪。
        await win.loadURL(server.url);
        if (quitting) return;
        revealInitialWindow();
        if (smoke) {
            await runSmoke(win, server);
            app.quit();
            return;
        }

        disconnectEvents = subscribeDesktopEvents(origin, {
            onCounts: desktopTray.update,
            onRecentRepos: repos => setDesktopMenu(repos, menuActions),
            onActiveRepo: repo => { activeRepoPath = repo; },
            onNotification: notify,
            onError: error => console.error('本机服务事件连接中断', error)
        });
    }

    const startup = app.whenReady().then(boot).catch(error => {
        exitCode = 1;
        reportError('无法启动枝镜桌面客户端', error);
        app.quit();
    });
    enqueueFolder(process.argv.slice(process.defaultApp ? 2 : 1), process.cwd());
}

if (app.requestSingleInstanceLock()) startDesktop();
else app.quit();
