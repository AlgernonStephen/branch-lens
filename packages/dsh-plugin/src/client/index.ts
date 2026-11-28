import { mountWorkbench, type WorkbenchContext } from './workbench.js';

interface SidebarRight {
    openTab(kind: 'browser', options: { params: { url: string } }): void;
}

interface ClientContext extends WorkbenchContext {
    sidebarRight?: SidebarRight;
    get?(name: string): unknown;
    inject?(names: string[], apply: (ctx: ClientContext) => void): unknown;
    effect(setup: () => () => void, label?: string): unknown;
    provide(name: string, value: { open(url: string): void }): unknown;
}

function provideSidebarPanel(ctx: ClientContext) {
    const sidebar = ctx.get ? ctx.get('sidebarRight') as SidebarRight | undefined : ctx.sidebarRight;
    if (!sidebar?.openTab) return;
    ctx.provide('branchLensPanel', {
        open(rawUrl) {
            const url = new URL(rawUrl);
            if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password || url.pathname !== '/') {
                throw new Error('BranchLens 面板地址必须指向本机 HTTP 服务首页');
            }
            sidebar.openTab('browser', { params: { url: url.href } });
        }
    });
}

function apply(ctx: ClientContext) {
    ctx.effect(() => mountWorkbench(ctx), '挂载枝镜视图切换');
    if (ctx.inject) ctx.inject(['sidebarRight'], provideSidebarPanel);
    else provideSidebarPanel(ctx);
}

type ClientModule = { inject: string[]; apply: typeof apply };
declare global {
    interface Window {
        __ModuleLoader__: { load(entry: { id: string; factory: () => ClientModule }): void };
    }
}

window.__ModuleLoader__.load({
    id: 'branch-lens-dsh',
    factory: () => ({ inject: ['sessions', 'workspaces', 'layout'], apply })
});
