import { app, Menu, type MenuItemConstructorOptions } from 'electron';
import type { RecentRepoItem } from '../../../server/types.js';
import type { DesktopMenuAction } from './bridge.js';

export function setDesktopMenu(recentRepos: RecentRepoItem[], options: {
    chooseRepo: () => void;
    openRepo: (repoPath: string) => void;
    openDataDir: () => void;
    sendAction: (action: DesktopMenuAction) => void;
}): void {
    const { chooseRepo, openRepo, openDataDir, sendAction } = options;
    const action = (value: DesktopMenuAction) => () => sendAction(value);
    const menu: MenuItemConstructorOptions[] = [
        {
            label: '文件', submenu: [
                { label: '打开仓库…', accelerator: 'CmdOrCtrl+O', click: chooseRepo },
                { label: '最近仓库', submenu: recentRepos.length ? recentRepos.map(repo => ({
                    label: repo.name, toolTip: repo.path, click: () => openRepo(repo.path)
                })) : [{ label: '暂无最近仓库', enabled: false }] },
                { type: 'separator' },
                { label: '关闭窗口', role: 'close' },
                ...(process.platform === 'darwin' ? [] : [{ label: '退出枝镜', click: () => app.quit() }])
            ]
        },
        {
            label: '编辑', submenu: [
                { label: '撤销', role: 'undo' }, { label: '重做', role: 'redo' },
                { type: 'separator' },
                { label: '剪切', role: 'cut' }, { label: '复制', role: 'copy' },
                { label: '粘贴', role: 'paste' }, { label: '全选', role: 'selectAll' }
            ]
        },
        {
            label: '视图', submenu: [
                { label: '分支树', click: action({ type: 'navigate-mode', mode: 'tree' }) },
                { label: '实时对比', click: action({ type: 'navigate-mode', mode: 'compare' }) },
                { label: '红框批注', click: action({ type: 'navigate-mode', mode: 'annotate' }) },
                { label: '开发历程', click: action({ type: 'navigate-mode', mode: 'chronicle' }) },
                { type: 'separator' },
                { label: '切换外观', click: action({ type: 'toggle-theme' }) },
                { label: '重新加载', role: 'reload' },
                { label: '开发者工具', role: 'toggleDevTools' }
            ]
        },
        {
            label: '帮助', submenu: [
                { label: '检查更新', click: action({ type: 'check-updates' }) },
                { label: '打开数据目录', click: openDataDir },
                { label: '本机环境检查', click: action({ type: 'open-settings', tab: 'env' }) },
                { label: '关于枝镜', click: action({ type: 'open-settings', tab: 'about' }) }
            ]
        }
    ];
    if (process.platform === 'darwin') {
        menu.unshift({ label: '枝镜', submenu: [
            { label: '隐藏枝镜', role: 'hide' },
            { label: '退出枝镜', role: 'quit', accelerator: 'Cmd+Q' }
        ] });
    }
    Menu.setApplicationMenu(Menu.buildFromTemplate(menu));
}
