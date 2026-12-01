import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { PNG } from 'pngjs';
import type { BoundingBox, RepoSessionData, SpotlightElementSnapshot, VisualDiffReportImage } from '../types.js';
const exec = promisify(execFile);
const macBrowsers = ['Google Chrome', 'Google Chrome Canary', 'Microsoft Edge', 'Brave Browser', 'Arc', 'Chromium'];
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
    if (platform === 'darwin') {
        const directories = ['/Applications', path.posix.join(env.HOME || homedir(), 'Applications')];
        return firstAccessible(macBrowsers.flatMap(name => directories.map(dir =>
            path.posix.join(dir, name + '.app', 'Contents/MacOS', name))));
    }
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
async function launchChromium() {
    const executablePath = await findChrome();
    if (!executablePath) throw new Error('未找到 Chrome 或 Chromium，请设置 BRANCH_LENS_CHROME_PATH');
    try {
        return await chromium.launch({ executablePath, headless: true });
    }
    catch (error) {
        throw new Error('无法启动截图浏览器，请检查 Chrome 或 Chromium 安装', { cause: error });
    }
}

interface SharedContext {
    browser: Browser;
    context: Promise<BrowserContext>;
    refCount: number;
    idle?: NodeJS.Timeout;
    closing?: Promise<void>;
}

type Viewport = { width: number; height: number };

function contextKey(origin: string, session?: RepoSessionData | null) {
    const state = session ? [session.cookies, session.localStorage, session.sessionStorage]
        .map(values => Object.entries(values).sort(([a], [b]) => a.localeCompare(b))) : [];
    return createHash('sha256').update(JSON.stringify([origin, state])).digest('hex');
}

export function createCaptureBrowser(launch: () => Promise<Browser>,
    { idleTimeoutMs, reuseContexts = false }: { idleTimeoutMs?: number; reuseContexts?: boolean } = {}) {
    let active: Browser | undefined;
    let pending: Promise<Browser> | undefined;
    let idle: NodeJS.Timeout | undefined;
    let inFlight = 0;
    const contexts = new Map<string, SharedContext>();

    function retireContext(key: string, entry: SharedContext) {
        if (contexts.get(key) === entry) contexts.delete(key);
        clearTimeout(entry.idle);
        return entry.closing ??= entry.context.then(context => context.close()).catch(() => {});
    }

    function retireContexts(browser: Browser) {
        return Promise.all([...contexts].flatMap(([key, entry]) =>
            entry.browser === browser ? [retireContext(key, entry)] : []));
    }

    async function discard(browser: Browser) {
        if (active !== browser) return;
        active = undefined;
        clearTimeout(idle);
        await Promise.all([retireContexts(browser), browser.close().catch(() => {})]);
    }

    return {
        begin() {
            clearTimeout(idle);
            inFlight++;
        },
        end() {
            if (--inFlight === 0 && active && idleTimeoutMs !== undefined) {
                const browser = active;
                idle = setTimeout(() => { void discard(browser); }, idleTimeoutMs).unref();
            }
        },
        get() {
            if (active?.isConnected()) return Promise.resolve(active);
            if (active) void discard(active);
            return pending ??= launch().then(browser => {
                active = browser;
                browser.once('disconnected', () => {
                    if (active === browser) {
                        active = undefined;
                        clearTimeout(idle);
                    }
                    void retireContexts(browser);
                });
                return browser;
            }).finally(() => { pending = undefined; });
        },
        async acquireContext(browser: Browser, origin: string, viewport: Viewport, session?: RepoSessionData | null) {
            async function create() {
                const context = await browser.newContext({ viewport });
                try {
                    if (session) await applySession(context, origin, session);
                    return context;
                } catch (error) {
                    await context.close().catch(() => {});
                    throw error;
                }
            }
            const key = reuseContexts ? contextKey(origin, session) : '';
            let entry = contexts.get(key);
            if (entry?.browser !== browser) entry = undefined;
            if (reuseContexts && !entry && contexts.size >= 8) {
                const oldest = [...contexts].find(([, item]) => item.refCount === 0);
                if (oldest) void retireContext(...oldest);
            }
            if (reuseContexts && (entry || contexts.size < 8)) {
                const shared = entry ?? { browser, context: create(), refCount: 0 };
                clearTimeout(shared.idle);
                shared.refCount++;
                contexts.delete(key);
                contexts.set(key, shared);
                try {
                    const context = await shared.context;
                    return { context, shared: true, async release(failed: boolean) {
                        shared.refCount--;
                        if (failed) await retireContext(key, shared);
                        else if (shared.refCount === 0 && contexts.get(key) === shared) {
                            shared.idle = setTimeout(() => { void retireContext(key, shared); }, 60_000).unref();
                        }
                    } };
                } catch (error) {
                    shared.refCount--;
                    await retireContext(key, shared);
                    throw error;
                }
            }
            const context = await create();
            return { context, shared: false, release: () => context.close().catch(() => {}) };
        },
        discard,
        async close() {
            clearTimeout(idle);
            const browser = active ?? await pending;
            if (browser) await discard(browser);
        }
    };
}

const captureBrowser = createCaptureBrowser(launchChromium, { idleTimeoutMs: 5 * 60 * 1000, reuseContexts: true });
export const closeBrowser = captureBrowser.close;

async function withPreviewPage<T>(url: string, route: string, viewport: Viewport,
    session: RepoSessionData | null | undefined, browsers: typeof captureBrowser,
    capture: (page: Page, target: URL) => Promise<T>): Promise<T> {
    const source = new URL(url);
    let target: URL;
    try {
        target = new URL(route.startsWith('/') ? route : `/${route}`, source);
    }
    catch {
        throw new Error('页面路径无效');
    }
    if (target.origin !== source.origin) throw new Error('页面路径无效');
    browsers.begin();
    try {
        for (let attempt = 0; ; attempt++) {
            const browser = await browsers.get();
            let pageCreated = false;
            try {
                const lease = await browsers.acquireContext(browser, target.origin, viewport, session);
                let page: Page | undefined;
                try {
                    page = await lease.context.newPage();
                    pageCreated = true;
                    if (lease.shared) await page.setViewportSize?.(viewport);
                    return await capture(page, target);
                }
                finally {
                    if (lease.shared) await page?.close?.().catch(() => {});
                    await lease.release(!pageCreated || !browser.isConnected());
                }
            }
            catch (error) {
                const closed = !browser.isConnected() || /(?:target page, context or browser|browser) has been closed/i.test(
                    error instanceof Error ? error.message : ''
                );
                if (closed && !pageCreated) {
                    await browsers.discard(browser);
                    if (attempt === 0) continue;
                }
                throw new Error(closed ? '截图浏览器已断开，请重试' : '截图失败，请检查预览页面是否可以正常加载', { cause: error });
            }
        }
    } finally {
        browsers.end();
    }
}

async function applySession(context: BrowserContext, origin: string, session: RepoSessionData) {
    const cookieEntries = Object.entries(session.cookies);
    if (cookieEntries.length > 0) {
        await context.addCookies(cookieEntries.map(([name, value]) => ({ name, value, url: origin })));
    }
    const local = session.localStorage;
    const sess = session.sessionStorage;
    if (Object.keys(local).length > 0 || Object.keys(sess).length > 0) {
        await context.addInitScript(({ l, s }) => {
            for (const [k, v] of Object.entries(l)) window.localStorage.setItem(k, v);
            for (const [k, v] of Object.entries(s)) window.sessionStorage.setItem(k, v);
        }, { l: local, s: sess });
    }
}

const reportMaxHeight = 4200;
const reportMaxWidth = 1440;

export function reportViewport({ width, height }: Viewport = { width: 1280, height: 800 }): Viewport {
    return { width: Math.min(reportMaxWidth, Math.max(320, width)), height };
}

interface SpotQuery {
    id: number;
    element: SpotlightElementSnapshot;
}

export async function capturePage(url: string, route: string, viewport: Viewport,
    session?: RepoSessionData | null, browsers = captureBrowser): Promise<{ png: Buffer; dom: DomElement[] }> {
    const { png, dom } = await withPreviewPage(url, route, viewport, session, browsers,
        (page, target) => captureScreenshot(page, target, null, []));
    return { png, dom };
}

export function captureReportPage(url: string, route: string, viewport: Viewport | undefined, session?: RepoSessionData | null,
    spotQueries: SpotQuery[] = [], browsers = captureBrowser) {
    const size = reportViewport(viewport);
    return withPreviewPage(url, route, size, session, browsers,
        (page, target) => captureScreenshot(page, target, size, spotQueries));
}

async function captureScreenshot(page: Page, target: URL, fullPage: Viewport | null, queries: SpotQuery[]) {
    await page.goto(target.href, { waitUntil: 'load', timeout: 30000 });
    await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(error => {
        // 长连接页面可能没有 networkidle，其他加载问题继续走截图错误路径。
        if (error.name !== 'TimeoutError') throw error;
    });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(120);
    const { dom, spotBoxes, documentHeight, documentWidth } = await page.evaluate(({ fullPage, queries }) => {
        const documentHeight = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight,
            document.documentElement.offsetHeight, document.body.offsetHeight, innerHeight);
        const documentWidth = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth,
            document.documentElement.offsetWidth, document.body.offsetWidth, innerWidth);
        const geometry = {
            measure(e: Element) {
                const r = e.getBoundingClientRect(), style = getComputedStyle(e);
                const x = r.x + (fullPage ? window.scrollX : 0), y = r.y + (fullPage ? window.scrollY : 0);
                return {
                    rect: { x, y, width: r.width, height: r.height },
                    visible: r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
                };
            },
            normalize(text: string) { return text.replace(/\s+/g, ' ').trim(); }
        };
        const dom: DomElement[] = Array.from(document.querySelectorAll('a,button,input,select,textarea,h1,h2,h3,h4,h5,h6,p,li,img,[role]')).map(e => {
            const { rect, visible } = geometry.measure(e);
            return {
                tag: e.tagName.toLowerCase(),
                text: (e.textContent || e.getAttribute('aria-label') || e.getAttribute('alt') || '').trim().slice(0, 200),
                role: e.getAttribute('role') || '',
                className: typeof e.className === 'string' ? e.className : '',
                rect,
                visible: visible && rect.y + rect.height > 0 && rect.x + rect.width > 0
                    && rect.y < (fullPage ? documentHeight : innerHeight) && rect.x < innerWidth
            };
        }).filter(e => e.visible && e.text).slice(0, 250).map(({ visible, ...e }) => e);
        const spotBoxes: Record<number, BoundingBox> = {};
        for (const { id, element } of queries) {
            const { selector, tag, text, x, y } = element;
            const expected = geometry.normalize(text);
            const query = {
                matches(node: Element) {
                    if (tag && node.tagName.toLowerCase() !== tag.toLowerCase()) return false;
                    const actual = geometry.normalize((node as HTMLElement).innerText || node.getAttribute('aria-label') || node.textContent || '');
                    return !expected || actual === expected || (expected.length === 140 && actual.startsWith(expected));
                },
                boxes(items: Element[]) {
                    return items.filter(query.matches).map(geometry.measure).filter(item => item.visible).map(item => item.rect);
                },
                distance(box: BoundingBox) {
                    return Math.abs(box.x - (x ?? box.x)) + Math.abs(box.y - (y ?? box.y));
                }
            };
            let nodes: Element[] = [];
            if (selector) {
                try {
                    nodes = Array.from(document.querySelectorAll(selector));
                } catch (error) {
                    if (!(error instanceof DOMException && error.name === 'SyntaxError')) throw error;
                }
            }
            let boxes = query.boxes(nodes);
            if (!boxes.length && tag && expected) boxes = query.boxes(Array.from(document.getElementsByTagName(tag)));
            if (boxes.length) spotBoxes[id] = boxes.reduce((a, b) => query.distance(a) <= query.distance(b) ? a : b);
        }
        return { dom, spotBoxes, documentHeight, documentWidth };
    }, { fullPage, queries });
    // fullPage 让 Playwright 将 clip 应用于文档坐标，而非当前视口。
    const clip = fullPage && (documentHeight > reportMaxHeight || documentWidth > fullPage.width)
        ? { x: 0, y: 0, width: fullPage.width, height: Math.min(documentHeight, reportMaxHeight) }
        : undefined;
    const png = await page.screenshot({ type: 'png', fullPage: !!fullPage, ...(clip && { clip }) });
    return { png, dom, spotBoxes, documentHeight };
}

export async function compressImageToWebpOrJpeg(pngBuffer: Buffer, maxWidth = reportMaxWidth, quality = 0.82,
    browsers = captureBrowser): Promise<VisualDiffReportImage> {
    browsers.begin();
    try {
        const browser = await browsers.get().catch(() => null);
        if (!browser) {
            const { width, height } = PNG.sync.read(pngBuffer);
            return { dataUri: 'data:image/png;base64,' + pngBuffer.toString('base64'),
                width, height, mimeType: 'image/png', byteLength: pngBuffer.length };
        }

        const page = await browser.newPage();
        try {
            const { dataUri, width, height } = await page.evaluate(async ({ png, maxWidth, quality }) => {
                const image = new Image();
                image.src = png;
                await image.decode();
                const width = Math.min(image.naturalWidth, maxWidth);
                const height = Math.max(1, Math.round(image.naturalHeight * width / image.naturalWidth));
                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                canvas.getContext('2d')!.drawImage(image, 0, 0, width, height);
                const webp = canvas.toDataURL('image/webp', quality);
                return { dataUri: webp.startsWith('data:image/webp;') ? webp : canvas.toDataURL('image/jpeg', quality), width, height };
            }, { png: 'data:image/png;base64,' + pngBuffer.toString('base64'), maxWidth: Math.min(maxWidth, reportMaxWidth), quality });
            const comma = dataUri.indexOf(',');
            return { dataUri, width, height, mimeType: dataUri.slice(5, dataUri.indexOf(';')),
                byteLength: Buffer.from(dataUri.slice(comma + 1), 'base64').length };
        } finally {
            await page.close();
        }
    } finally {
        browsers.end();
    }
}
