import type { IpcMainInvokeEvent, WebContents, WebPreferences } from 'electron';

export function createWindowWebPreferences(preload: string): WebPreferences {
    return {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        preload
    };
}

function parseHttpUrl(value: string): URL | null {
    const url = URL.canParse(value) ? new URL(value) : null;
    return url && (url.protocol === 'http:' || url.protocol === 'https:') ? url : null;
}

export function isAllowedNavigationUrl(value: string, serviceOrigin: string): boolean {
    const url = parseHttpUrl(value);
    return url !== null && url.origin === serviceOrigin && !url.username && !url.password;
}

export function isSafeExternalUrl(value: string): boolean {
    return parseHttpUrl(value) !== null;
}

export function isTrustedDesktopSender(
    event: IpcMainInvokeEvent, contents: WebContents, serviceOrigin: string
): boolean {
    const frame = event.senderFrame;
    return event.sender === contents && frame !== null && frame === contents.mainFrame
        && isAllowedNavigationUrl(frame.url, serviceOrigin);
}

export function attachSecurityGuards(contents: WebContents, serviceOrigin: string, openExternal: (url: string) => void): void {
    function openExternalLink(url: string) {
        if (isSafeExternalUrl(url) && new URL(url).origin !== serviceOrigin) openExternal(url);
    }

    function guardNavigation(event: { preventDefault(): void; url: string }) {
        if (isAllowedNavigationUrl(event.url, serviceOrigin)) return;
        event.preventDefault();
        openExternalLink(event.url);
    }

    contents.on('will-navigate', guardNavigation);
    contents.on('will-redirect', event => {
        if (event.isMainFrame) guardNavigation(event);
    });
    contents.setWindowOpenHandler(({ url }) => {
        openExternalLink(url);
        return { action: 'deny' };
    });
    contents.on('will-attach-webview', event => event.preventDefault());
    contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    contents.session.setPermissionCheckHandler(() => false);
}
