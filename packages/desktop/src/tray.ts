import path from 'node:path';
import { app, Menu, nativeImage, Tray } from 'electron';
import type { DesktopCounts } from './events.js';

export function createDesktopTray(iconsDir: string, options: {
    showWindow: () => void;
    stopAllPreviews: () => void;
}) {
    const mac = process.platform === 'darwin';
    const icon = nativeImage.createFromPath(path.join(iconsDir, mac ? 'trayTemplate.png' : 'icon.png'));
    if (mac) icon.setTemplateImage(true);
    const tray = new Tray(mac ? icon : icon.resize({ width: 24, height: 24 }));
    tray.setToolTip('BranchLens（枝镜）');
    tray.on('click', options.showWindow);
    let lastSummary = '';

    function update({ runningInstances, activeTasks }: DesktopCounts) {
        const summary = `预览 ${runningInstances} 项 · 任务 ${activeTasks} 项`;
        if (summary === lastSummary) return;
        lastSummary = summary;
        tray.setContextMenu(Menu.buildFromTemplate([
            { label: summary, enabled: false },
            { type: 'separator' },
            { label: '打开主窗口', click: options.showWindow },
            { label: '停止全部预览', enabled: runningInstances > 0, click: options.stopAllPreviews },
            { type: 'separator' },
            { label: '退出枝镜', click: () => app.quit() }
        ]));
        app.dock?.setBadge(activeTasks > 0 ? String(activeTasks) : runningInstances > 0 ? String(runningInstances) : '');
    }

    update({ runningInstances: 0, activeTasks: 0 });
    return { update, destroy: () => tray.destroy() };
}
