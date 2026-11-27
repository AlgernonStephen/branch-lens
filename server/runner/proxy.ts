import http from 'node:http';
import net from 'node:net';
import type { Socket } from 'node:net';
import type { RepoSessionStore } from './sessionStore.js';

const DEV_UI_ORIGINS: readonly string[] = [
    'http://127.0.0.1:5179',
    'http://localhost:5179'
];

const EXTRA_ORIGIN_PATTERN = /^http:\/\/(?:127\.0\.0\.1|localhost):(\d+)$/;

export function resolveDevMode(
    entryPath: string,
    env: Record<string, string | undefined> = process.env
): boolean {
    if (env.BRANCH_LENS_DEV === '1')
        return true;
    const cleanPath = entryPath.split(/[?#]/, 1)[0];
    return cleanPath.endsWith('.ts');
}

export function parseExtraParentOrigins(raw?: string): string[] {
    if (raw === undefined || raw.trim() === '')
        return [];
    const result: string[] = [];
    for (const rawItem of raw.split(',')) {
        const item = rawItem.trim();
        const match = EXTRA_ORIGIN_PATTERN.exec(item);
        if (!match) {
            throw new Error(`环境变量 BRANCH_LENS_EXTRA_ORIGINS 格式非法（仅允许 http://127.0.0.1:<端口> 或 http://localhost:<端口>）：${item || '(空项)'}`);
        }
        const portNum = Number(match[1]);
        if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535 || String(portNum) !== match[1]) {
            throw new Error(`环境变量 BRANCH_LENS_EXTRA_ORIGINS 端口非法：${item}`);
        }
        result.push(item);
    }
    return result;
}

export function buildAllowedParentOrigins(
    port: number,
    opts?: { devMode?: boolean; extraOrigins?: string }
): readonly string[] {
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('必须提供实际监听端口');
    }
    const origins: string[] = [
        `http://127.0.0.1:${port}`,
        `http://localhost:${port}`
    ];
    if (opts?.devMode) {
        origins.push(...DEV_UI_ORIGINS);
    }
    const extraRaw = opts?.extraOrigins !== undefined
        ? opts.extraOrigins
        : process.env.BRANCH_LENS_EXTRA_ORIGINS;
    origins.push(...parseExtraParentOrigins(extraRaw));
    return [...new Set(origins)];
}

export function normalizeLocalOrigin(raw?: string | null): string | null {
    if (!raw)
        return null;
    try {
        const parsed = new URL(raw);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
            return null;
        const host = parsed.hostname.toLowerCase();
        if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== '[::1]') {
            return null;
        }
        return parsed.origin;
    }
    catch {
        return null;
    }
}

const BRIDGE_SCRIPT_TEMPLATE = `(() => {
  if (window.__BL_BRIDGE_INSTALLED__) return;
  window.__BL_BRIDGE_INSTALLED__ = true;
  const SLOT = new URLSearchParams(location.search).get('_bl_slot') || '';
  const PARENT_ORIGINS = __BL_PARENT_ORIGINS__;
  const post = (type, payload) => {
    if (!window.parent || window.parent === window) return;
    const msg = { __bl: true, slot: SLOT, type, ...payload };
    for (const origin of PARENT_ORIGINS) {
      try {
        window.parent.postMessage(msg, origin);
      } catch {}
    }
  };

  // 1. Storage snapshot & sync
  const readStorage = (store) => {
    const out = {};
    try {
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (k && !k.startsWith('__bl_')) out[k] = String(store.getItem(k) ?? '');
      }
    } catch {}
    return out;
  };
  let storageTimer = 0;
  const scheduleStoragePush = () => {
    clearTimeout(storageTimer);
    storageTimer = setTimeout(() => {
      post('bl:storage', {
        localStorage: readStorage(window.localStorage),
        sessionStorage: readStorage(window.sessionStorage),
      });
    }, 350);
  };
  try {
    const origSet = Storage.prototype.setItem;
    Storage.prototype.setItem = function(k, v) {
      origSet.call(this, k, v);
      if (typeof k === 'string' && !k.startsWith('__bl_')) scheduleStoragePush();
    };
  } catch {}
  window.addEventListener('storage', scheduleStoragePush);

  // 2. Route change sync
  let lastPath = '';
  const cleanRoute = () => {
    const u = new URL(location.href);
    u.searchParams.delete('_bl');
    u.searchParams.delete('_bl_slot');
    const qs = u.searchParams.toString();
    return u.pathname + (qs ? '?' + qs : '') + u.hash;
  };
  const emitRoute = () => {
    const r = cleanRoute();
    if (r !== lastPath) {
      lastPath = r;
      post('bl:route', { route: r });
    }
  };
  const origPush = history.pushState;
  const origReplace = history.replaceState;
  history.pushState = function(...args) {
    const res = origPush.apply(this, args);
    setTimeout(emitRoute, 0);
    return res;
  };
  history.replaceState = function(...args) {
    const res = origReplace.apply(this, args);
    setTimeout(emitRoute, 0);
    return res;
  };
  window.addEventListener('popstate', emitRoute);
  window.addEventListener('hashchange', emitRoute);

  // 3. Scroll sync
  let suppressScrollUntil = 0;
  let scrollRaf = 0;
  window.addEventListener('scroll', () => {
    if (Date.now() < suppressScrollUntil) return;
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      post('bl:scroll', { x: window.scrollX, y: window.scrollY });
    });
  }, { passive: true });

  // 4. DOM semantic block scanner & live spotlight overlay
  let lastScannedNodes = [];
  const OVERLAY_ID = '__bl_spotlight_root__';
  const ensureOverlay = () => {
    let el = document.getElementById(OVERLAY_ID);
    if (!el) {
      el = document.createElement('div');
      el.id = OVERLAY_ID;
      el.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:0;pointer-events:none;z-index:2147483640;';
      document.body && document.body.appendChild(el);
    }
    return el;
  };
  const scanDom = () => {
    const selector = 'h1,h2,h3,h4,button,a,[role="button"],[role="tab"],[role="alert"],label,th,td,p,li,section,article,form,header';
    const els = Array.from(document.querySelectorAll(selector));
    const items = [];
    const seenKeys = new Set();
    lastScannedNodes = [];
    for (const el of els) {
      if (el.closest('#' + OVERLAY_ID)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 12 || rect.height < 10) continue;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) continue;
      // Prefer meaningful compact elements or leaf containers
      const rawText = (el.innerText || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
      if (!rawText || rawText.length > 260) continue;
      const tag = el.tagName.toLowerCase();
      if ((tag === 'section' || tag === 'article' || tag === 'form' || tag === 'header') && el.querySelectorAll('h1,h2,h3,button,p,li').length > 4) continue;
      const docX = Math.round(rect.left + window.scrollX);
      const docY = Math.round(rect.top + window.scrollY);
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      const dedupeKey = tag + ':' + Math.round(docY / 8) + ':' + rawText.slice(0, 48);
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);
      const idx = lastScannedNodes.length;
      lastScannedNodes.push(el);
      items.push({
        idx,
        tag,
        text: rawText.slice(0, 140),
        x: docX,
        y: docY,
        w,
        h,
        bg: style.backgroundColor || '',
        color: style.color || '',
      });
      if (items.length >= 220) break;
    }
    const isLoginLike = !!(
      document.querySelector('input[type="password"]') &&
      /登录|sign in|log in/i.test((document.body && document.body.innerText) || '')
    );
    post('bl:dom-snapshot', {
      route: cleanRoute(),
      isLoginLike,
      scrollHeight: document.documentElement.scrollHeight,
      items,
    });
  };

  const renderHighlights = (highlights, activeId) => {
    const root = ensureOverlay();
    root.innerHTML = '';
    if (!Array.isArray(highlights) || highlights.length === 0) return;
    if (!document.getElementById('__bl_spotlight_style__')) {
      const st = document.createElement('style');
      st.id = '__bl_spotlight_style__';
      st.textContent = '@keyframes blPulse{0%,100%{box-shadow:0 0 0 2px rgba(215,0,21,.75),0 0 0 6px rgba(215,0,21,.18)}50%{box-shadow:0 0 0 2.5px rgba(215,0,21,1),0 0 0 11px rgba(215,0,21,.06)}}';
      document.head && document.head.appendChild(st);
    }
    for (const h of highlights) {
      const el = lastScannedNodes[h.idx];
      if (!el || !el.isConnected) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) continue;
      const isActive = h.id === activeId;
      const box = document.createElement('div');
      const pad = 4;
      box.style.cssText = [
        'position:absolute',
        'pointer-events:none',
        'border-radius:8px',
        'left:' + Math.max(0, rect.left + window.scrollX - pad) + 'px',
        'top:' + Math.max(0, rect.top + window.scrollY - pad) + 'px',
        'width:' + (rect.width + pad * 2) + 'px',
        'height:' + (rect.height + pad * 2) + 'px',
        'border:' + (isActive ? '2.5px solid #d70015' : '1.5px solid rgba(215,0,21,0.72)'),
        'background:' + (isActive ? 'rgba(215,0,21,0.10)' : 'rgba(215,0,21,0.04)'),
        isActive ? 'animation:blPulse 1.6s ease-in-out infinite;' : '',
      ].join(';');
      const tag = document.createElement('span');
      tag.textContent = String(h.id);
      tag.style.cssText = 'position:absolute;top:-11px;left:-1px;background:#d70015;color:#fff;font:600 10px/16px ui-monospace,SFMono-Regular,Menlo,monospace;padding:0 5px;border-radius:999px;box-shadow:0 2px 6px rgba(0,0,0,.22);';
      box.appendChild(tag);
      root.appendChild(box);
    }
  };

  window.addEventListener('message', (ev) => {
    if (ev.source !== window.parent || !PARENT_ORIGINS.includes(ev.origin)) return;
    const d = ev.data;
    if (!d || !d.__bl_cmd) return;
    if (d.type === 'bl:scroll') {
      suppressScrollUntil = Date.now() + 180;
      window.scrollTo({ left: d.x || 0, top: d.y || 0, behavior: 'auto' });
    } else if (d.type === 'bl:navigate' && typeof d.route === 'string') {
      if (cleanRoute() !== d.route) {
        const u = new URL(d.route, location.origin);
        if (SLOT) u.searchParams.set('_bl_slot', SLOT);
        location.href = u.href;
      }
    } else if (d.type === 'bl:apply-storage') {
      let changed = false;
      try {
        if (d.localStorage) {
          for (const [k, v] of Object.entries(d.localStorage)) {
            if (window.localStorage.getItem(k) !== v) {
              window.localStorage.setItem(k, String(v));
              changed = true;
            }
          }
        }
        if (d.sessionStorage) {
          for (const [k, v] of Object.entries(d.sessionStorage)) {
            if (window.sessionStorage.getItem(k) !== v) {
              window.sessionStorage.setItem(k, String(v));
              changed = true;
            }
          }
        }
      } catch {}
      if (changed && d.reload) location.reload();
    } else if (d.type === 'bl:scan-dom') {
      scanDom();
    } else if (d.type === 'bl:highlight') {
      renderHighlights(d.highlights || [], d.activeId ?? null);
    } else if (d.type === 'bl:focus') {
      const el = lastScannedNodes[d.idx];
      if (el && el.isConnected) {
        suppressScrollUntil = Date.now() + 600;
        el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
        setTimeout(() => renderHighlights(d.highlights || [], d.activeId ?? null), 360);
      }
    }
  });

  let mutationTimer = 0;
  let moStarted = false;
  const startMutationWatch = () => {
    if (moStarted || !document.body || typeof MutationObserver === 'undefined') return;
    moStarted = true;
    const mo = new MutationObserver((muts) => {
      for (const m of muts) {
        const target = m.target;
        if (target && target.nodeType === 1 && target.closest && target.closest('#' + OVERLAY_ID)) continue;
        clearTimeout(mutationTimer);
        mutationTimer = setTimeout(scanDom, 500);
        break;
      }
    });
    mo.observe(document.body, { childList: true, subtree: true, characterData: true });
  };

  window.addEventListener('load', () => {
    emitRoute();
    startMutationWatch();
    setTimeout(() => {
      scheduleStoragePush();
      scanDom();
    }, 650);
  });
  setTimeout(() => {
    emitRoute();
    startMutationWatch();
    scanDom();
  }, 1500);
})();`;

function rewriteSetCookieForLocal(raw: string): string {
    return raw
        .replace(/;\s*secure\b/gi, '')
        .replace(/;\s*domain=[^;]*/gi, '')
        .replace(/;\s*samesite=\w+/gi, '; SameSite=Lax');
}

function buildSessionBootstrapScript(local: Record<string, string>, session: Record<string, string>): string {
    if (Object.keys(local).length === 0 && Object.keys(session).length === 0) {
        return `<script src="/__branch_lens_bridge.js"></script>`;
    }
    const payload = JSON.stringify({ local, session }).replace(/</g, '\\u003c');
    return `<script>(function(){try{var d=${payload};for(var k in d.local){if(localStorage.getItem(k)===null)localStorage.setItem(k,d.local[k]);}for(var j in d.session){if(sessionStorage.getItem(j)===null)sessionStorage.setItem(j,d.session[j]);}}catch(e){}})();</script><script src="/__branch_lens_bridge.js"></script>`;
}

export function buildBridgeScript(allowedParentOrigins: readonly string[]): string {
    const safeOrigins = [...new Set(
        allowedParentOrigins
            .map(origin => normalizeLocalOrigin(origin))
            .filter((origin): origin is string => origin !== null)
    )];
    return BRIDGE_SCRIPT_TEMPLATE.replace('__BL_PARENT_ORIGINS__', JSON.stringify(safeOrigins));
}

export interface CreateProxyOptions {
    /** 遇到 EADDRINUSE 时最多重试次数（默认 5） */
    maxRetries?: number;
    /** 重试时重新分配端口的函数（默认回退为 0 由内核分配空闲端口） */
    allocatePort?: () => Promise<number> | number;
}

export async function createProxy(
    upstreamPort: number,
    port = 0,
    sessionCtx?: { repoHash: string; sessionStore: RepoSessionStore },
    allowedParentOrigins: readonly string[] = [],
    options: CreateProxyOptions = {}
) {
    const bridgeScript = buildBridgeScript(allowedParentOrigins);
    const sockets = new Set<Socket>();
    const server = http.createServer(async (req, res) => {
        if (req.url === '/__branch_lens_bridge.js') {
            res.writeHead(200, {
                'content-type': 'application/javascript; charset=utf-8',
                'cache-control': 'no-store'
            });
            res.end(bridgeScript);
            return;
        }

        const accept = String(req.headers.accept || '');
        const wantsHtml = req.method === 'GET' && accept.includes('text/html');
        const reqHeaders: Record<string, string | string[] | undefined> = {
            ...req.headers,
            host: `127.0.0.1:${upstreamPort}`
        };
        if (wantsHtml) {
            delete reqHeaders['accept-encoding'];
        }
        if (sessionCtx) {
            const saved = await sessionCtx.sessionStore.get(sessionCtx.repoHash);
            const mergedCookie = sessionCtx.sessionStore.buildCookieHeader(
                saved,
                typeof req.headers.cookie === 'string' ? req.headers.cookie : undefined
            );
            if (mergedCookie) {
                reqHeaders.cookie = mergedCookie;
            }
        }

        const upstream = http.request({
            host: '127.0.0.1',
            port: upstreamPort,
            path: req.url,
            method: req.method,
            headers: reqHeaders
        }, async (r) => {
            const headers: Record<string, string | string[] | undefined> = { ...r.headers };
            delete headers['x-frame-options'];
            if (headers['content-security-policy']) {
                headers['content-security-policy'] = String(headers['content-security-policy'])
                    .split(';')
                    .filter(s => !/^\s*frame-ancestors\b/i.test(s))
                    .join(';');
            }
            if (headers['set-cookie']) {
                if (sessionCtx) {
                    void sessionCtx.sessionStore.captureSetCookies(sessionCtx.repoHash, headers['set-cookie']);
                }
                const list = Array.isArray(headers['set-cookie']) ? headers['set-cookie'] : [headers['set-cookie']];
                headers['set-cookie'] = list.map(rewriteSetCookieForLocal);
            }
            headers['x-branch-lens-proxy'] = '1';

            const contentType = String(headers['content-type'] || '');
            const isHtmlResponse = wantsHtml && contentType.includes('text/html') && !headers['content-encoding'];
            if (isHtmlResponse) {
                const chunks: Buffer[] = [];
                r.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
                r.on('end', async () => {
                    let html = Buffer.concat(chunks).toString('utf8');
                    const saved = sessionCtx ? await sessionCtx.sessionStore.get(sessionCtx.repoHash) : null;
                    const inject = buildSessionBootstrapScript(saved?.localStorage || {}, saved?.sessionStorage || {});
                    if (/<head[^>]*>/i.test(html)) {
                        html = html.replace(/<head[^>]*>/i, m => `${m}${inject}`);
                    }
                    else {
                        html = `${inject}${html}`;
                    }
                    const buf = Buffer.from(html, 'utf8');
                    delete headers['transfer-encoding'];
                    delete headers['content-length'];
                    headers['content-length'] = String(buf.length);
                    res.writeHead(r.statusCode || 200, headers);
                    res.end(buf);
                });
                return;
            }

            res.writeHead(r.statusCode || 502, headers);
            r.pipe(res);
        });
        upstream.on('error', () => {
            if (!res.headersSent)
                res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
            res.end('预览服务暂不可用');
        });
        req.pipe(upstream);
    });
    server.on('connection', s => {
        sockets.add(s);
        s.on('close', () => sockets.delete(s));
    });
    server.on('upgrade', (req, socket, head) => {
        const upstream = net.connect(upstreamPort, '127.0.0.1', () => {
            upstream.write(`${req.method} ${req.url} HTTP/${req.httpVersion}\r\n${req.rawHeaders.reduce((s, v, i, a) => i % 2 ? s : s + `${v}: ${v.toLowerCase() === 'host' ? `127.0.0.1:${upstreamPort}` : a[i + 1]}\r\n`, '')}\r\n`);
            if (head.length)
                upstream.write(head);
            socket.pipe(upstream).pipe(socket);
        });
        upstream.on('error', () => socket.destroy());
        socket.on('error', () => upstream.destroy());
    });
    const maxAttempts = Math.max(1, options.maxRetries ?? 5);
    let attemptPort = port;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
            await new Promise<void>((resolve, reject) => {
                const onError = (err: Error) => {
                    server.off('listening', onListening);
                    reject(err);
                };
                const onListening = () => {
                    server.off('error', onError);
                    resolve();
                };
                server.once('error', onError);
                server.once('listening', onListening);
                server.listen(attemptPort, '127.0.0.1');
            });
            break;
        }
        catch (err) {
            const code = (err as NodeJS.ErrnoException).code;
            if (code !== 'EADDRINUSE' || attempt + 1 >= maxAttempts) {
                throw err;
            }
            attemptPort = options.allocatePort ? await options.allocatePort() : 0;
        }
    }
    return {
        port: (server.address() as net.AddressInfo).port,
        close: async () => {
            sockets.forEach(s => s.destroy());
            await new Promise<void>(r => server.close(() => r()));
        }
    };
}
