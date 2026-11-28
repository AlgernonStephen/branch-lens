export const name = 'branch-lens-panel';

interface SidebarRight {
    openTab(kind: 'browser', options: { params: { url: string } }): void;
}

interface ClientContext {
    sidebarRight?: SidebarRight;
    get?(name: string): unknown;
    provide(name: string, value: { open(url: string): void }): unknown;
}

/** 在提供侧栏浏览器的客户端环境注册可复用的面板动作。 */
export function apply(ctx: ClientContext): void {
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
