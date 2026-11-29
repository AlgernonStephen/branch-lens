import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { chromium, type Browser } from 'playwright-core';
import type { RepoSessionData } from '../types.js';
let browser: Promise<Browser> | undefined;
const exec = promisify(execFile);
const macBrowsers = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    '/Applications/Chromium.app/Contents/MacOS/Chromium'
];
const windowsBrowsers = [
    ['Google', 'Chrome', 'Application', 'chrome.exe'],
    ['Microsoft', 'Edge', 'Application', 'msedge.exe'],
    ['BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe']
];
const pathBrowsers = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser'];
const posixBrowsers = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge', '/snap/bin/chromium'];

interface ChromeOptions {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    accessFn?: (file: string) => Promise<void>;
    whichFn?: (command: string) => Promise<string | null>;
}

export async function findChrome({
    platform = process.platform,
    env = process.env,
    accessFn,
    whichFn = async command => {
        try {
            return (await exec('which', [command], { env, timeout: 1500 })).stdout.trim().split(/\r?\n/, 1)[0] || null;
        }
        catch (error) {
            const { code } = error as { code?: number | string };
            if (code === 1 || code === 'ENOENT') return null;
            throw error;
        }
    }
}: ChromeOptions = {}): Promise<string | null> {
    async function firstAccessible(files: string[]) {
        for (const file of files) {
            try {
                if (accessFn) await accessFn(file);
                else {
                    if (!(await fs.stat(file)).isFile()) continue;
                    await fs.access(file, fs.constants.X_OK);
                }
                return file;
            }
            catch (error) {
                if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
            }
        }
        return null;
    }

    if (env.BRANCH_LENS_CHROME_PATH) {
        const override = await firstAccessible([env.BRANCH_LENS_CHROME_PATH]);
        if (override) return override;
    }
    if (platform === 'darwin') return firstAccessible(macBrowsers);
    if (platform === 'win32') {
        // Windows 环境变量大小写不敏感，显式传入的普通对象也遵循该规则。
        const entries = Object.fromEntries(Object.entries(env).map(([name, value]) => [name.toUpperCase(), value]));
        return firstAccessible(['PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA'].flatMap(name => {
            const root = entries[name];
            return root ? windowsBrowsers.map(parts => path.win32.join(root, ...parts)) : [];
        }));
    }
    for (const command of pathBrowsers) {
        const found = await whichFn(command);
        if (found) return found;
    }
    return firstAccessible(posixBrowsers);
}

export type DomElement = {
    tag: string;
    text: string;
    role: string;
    className: string;
    rect: {
        x: number;
        y: number;
        width: number;
        height: number;
    };
};
export async function closeBrowser() {
    if (browser) {
        const b = await browser;
        browser = undefined;
        await b.close();
    }
}

export async function capturePage(url: string, route: string, viewport: {
    width: number;
    height: number;
}, session?: RepoSessionData | null) {
    const executablePath = await findChrome();
    if (!executablePath)
        throw new Error('未找到 Chrome 或 Chromium，请设置 BRANCH_LENS_CHROME_PATH');
    browser ||= chromium.launch({ executablePath, headless: true }).catch(e => {
        browser = undefined;
        throw e;
    });
    const b = await browser;
    const context = await b.newContext({ viewport });
    const target = new URL(route.startsWith('/') ? route : `/${route}`, url);
    if (target.origin !== new URL(url).origin) {
        await context.close();
        throw new Error('页面路径无效');
    }
    if (session) {
        const cookieEntries = Object.entries(session.cookies || {});
        if (cookieEntries.length > 0) {
            await context.addCookies(cookieEntries.map(([name, value]) => ({
                name,
                value,
                url: target.origin
            })));
        }
        const local = session.localStorage || {};
        const sess = session.sessionStorage || {};
        if (Object.keys(local).length > 0 || Object.keys(sess).length > 0) {
            await context.addInitScript(({ l, s }) => {
                for (const [k, v] of Object.entries(l)) window.localStorage.setItem(k, v);
                for (const [k, v] of Object.entries(s)) window.sessionStorage.setItem(k, v);
            }, { l: local, s: sess });
        }
    }
    const page = await context.newPage();
    try {
        await page.goto(target.href, { waitUntil: 'load', timeout: 30000 });
        await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {
        });
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(350);
        const dom: DomElement[] = await page.evaluate(() => Array.from(document.querySelectorAll('a,button,input,select,textarea,h1,h2,h3,h4,h5,h6,p,li,img,[role]')).map(e => {
            const r = e.getBoundingClientRect();
            const style = getComputedStyle(e);
            return {
                tag: e.tagName.toLowerCase(),
                text: (e.textContent || e.getAttribute('aria-label') || e.getAttribute('alt') || '').trim().slice(0, 200),
                role: e.getAttribute('role') || '',
                className: typeof e.className === 'string' ? e.className : '',
                rect: {
                    x: r.x,
                    y: r.y,
                    width: r.width,
                    height: r.height
                },
                visible: r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth && style.visibility !== 'hidden' && style.display !== 'none'
            };
        }).filter(e => e.visible && e.text).slice(0, 250).map(({ visible, ...e }) => e));
        const png = await page.screenshot({ type: 'png', fullPage: false });
        return { png, dom };
    }
    finally {
        await context.close();
    }
}
