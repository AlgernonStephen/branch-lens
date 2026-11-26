import { promises as fs } from 'node:fs';
import { chromium, type Browser } from 'playwright-core';
import type { RepoSessionData } from '../types.js';
let browser: Promise<Browser> | undefined;
export async function findChrome() {
    for (const p of [process.env.BRANCH_LENS_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', '/Applications/Chromium.app/Contents/MacOS/Chromium']) {
        if (!p)
            continue;
        try {
            await fs.access(p);
            return p;
        }
        catch {
        }
    }
    return null;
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
