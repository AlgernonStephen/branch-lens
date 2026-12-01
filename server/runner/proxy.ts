import http from 'node:http';
import net from 'node:net';
import { buffer as readBuffer } from 'node:stream/consumers';
import type { Socket } from 'node:net';
import { PICKED_ELEMENT_STYLE_WHITELIST, PICKED_TEXT_MAX_LENGTH } from '../agent/pickedElement.js';
import type { RepoAuthConfig, RepoOverrideConfig, RepoSessionData } from '../types.js';
import type { RepoSessionStore } from './sessionStore.js';

const DEV_UI_ORIGINS: readonly string[] = [
    'http://127.0.0.1:5179',
    'http://localhost:5179'
];

const EXTRA_ORIGIN_PATTERN = /^http:\/\/(?:127\.0\.0\.1|localhost):(\d+)$/;

export type ParentOriginsSource = readonly string[] | (() => readonly string[]);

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

const MOCK_STORAGE = { token: 'branch-lens-mock-token', bl_mock_auth: '1' };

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
    const entries = [];
    try {
      const mock = ${JSON.stringify(MOCK_STORAGE)};
      const marked = JSON.parse(sessionStorage.getItem('__bl_mock_keys__') || '[]');
      const presets = window.__BL_STORAGE_PRESETS__?.[store === localStorage ? 'localStorage' : 'sessionStorage'];
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (!k || k.startsWith('__bl_')) continue;
        const v = store.getItem(k);
        if (store === localStorage && Array.isArray(marked) && marked.includes(k) && mock[k] === v) continue;
        if (presets && Object.hasOwn(presets, k) && presets[k] === v) continue;
        entries.push([k, v]);
      }
    } catch {}
    return Object.fromEntries(entries);
  };
  let storageTimer = 0;
  let storageDirty = true;
  const flushStorageNow = () => {
    clearTimeout(storageTimer);
    if (!storageDirty) return;
    storageDirty = false;
    post('bl:storage', {
      localStorage: readStorage(window.localStorage),
      sessionStorage: readStorage(window.sessionStorage),
    });
  };
  const scheduleStoragePush = () => {
    storageDirty = true;
    clearTimeout(storageTimer);
    storageTimer = setTimeout(flushStorageNow, 80);
  };
  let applyingStorage = false;
  try {
    for (const method of ['setItem', 'removeItem']) {
      const original = Storage.prototype[method];
      Storage.prototype[method] = function(...args) {
        const result = original.apply(this, args);
        if (!applyingStorage && !String(args[0]).startsWith('__bl_')) scheduleStoragePush();
        return result;
      };
    }
  } catch {}
  window.addEventListener('storage', scheduleStoragePush);
  window.addEventListener('pagehide', () => flushStorageNow());

  // 2. Route change sync
  let lastPath = '';
  const cleanRoute = (href = location.href) => {
    const u = new URL(href);
    u.searchParams.delete('_bl');
    u.searchParams.delete('_bl_slot');
    const qs = u.searchParams.toString();
    return u.pathname + (qs ? '?' + qs : '') + u.hash;
  };
  const isLoginPath = (route) => {
    const u = new URL(route, location.origin);
    const path = u.hash.startsWith('#/') ? u.hash.slice(1).split('?')[0] : u.pathname;
    return /^(?:\\/(?:auth|admin))?\\/(?:login|signin|sign-in)\\/?$|^\\/auth\\/callback\\/?$/i.test(path);
  };
  const loginFormVisible = () => !!(document.querySelector('input[type="password"]') &&
    /登录|sign in|log in/i.test((document.body && document.body.innerText) || ''));
  const emitRoute = (navKind) => {
    const route = cleanRoute();
    if (route === lastPath) return;
    lastPath = route;
    const isLoginRoute = isLoginPath(route);
    flushStorageNow();
    post('bl:route', { route, navKind, isLoginRoute, isLoginLike: isLoginRoute || loginFormVisible() });
  };
  let routeTimer = 0;
  const rawPushState = typeof history !== 'undefined' ? history.pushState : undefined;
  if (typeof history !== 'undefined') for (const [method, kind] of [['pushState', 'push'], ['replaceState', 'replace']]) {
    const original = history[method];
    if (typeof original !== 'function') continue;
    history[method] = function(...args) {
      const res = original.apply(this, args);
      clearTimeout(routeTimer);
      routeTimer = setTimeout(() => emitRoute(kind), 0);
      return res;
    };
  }
  window.addEventListener('popstate', () => emitRoute('pop'));
  window.addEventListener('hashchange', () => emitRoute('hash'));

  const navigate = (route, forceReload = false) => {
    try {
      const u = new URL(route, location.href);
      if (u.origin !== location.origin || u.protocol !== location.protocol) return;
      if (SLOT) u.searchParams.set('_bl_slot', SLOT);
      if (forceReload && u.href === location.href) location.reload();
      else location.href = u.href;
    } catch {}
  };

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
  const PICK_OVERLAY_ID = '__bl_picker_overlay__';
  const PICK_BADGE_ID = '__bl_picker_badge__';
  const PICK_STYLE_WHITELIST = __BL_PICK_STYLE_WHITELIST__;
  const PICK_TEXT_MAX = __BL_PICK_TEXT_MAX__;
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
  const compactSegment = (el) => {
    const tag = el.tagName.toLowerCase();
    const legalName = /^(?:[A-Za-z_]|-[A-Za-z_-])[\\w-]*$/;
    if (el.id.length <= 80 && legalName.test(el.id)) return tag + '#' + el.id;
    const raw = el.getAttribute('class') || '';
    const classes = raw.slice(0, 180).split(/\\s+/);
    if (raw.length > 180 && !/\\s/.test(raw[180])) classes.pop();
    return tag + classes.filter(name => name.length <= 80 && legalName.test(name)).slice(0, 2)
      .map(name => '.' + name).join('');
  };
  const compactSelector = (el) => el.parentElement
    ? compactSegment(el.parentElement) + ' > ' + compactSegment(el)
    : compactSegment(el);
  const scanDom = () => {
    const selector = 'h1,h2,h3,h4,button,a,[role="button"],[role="tab"],[role="alert"],label,th,td,p,li,section,article,form,header';
    const els = Array.from(document.querySelectorAll(selector));
    const items = [];
    const seenKeys = new Set();
    lastScannedNodes = [];
    for (const el of els) {
      if (el.closest('#' + OVERLAY_ID) || el.closest('#' + PICK_OVERLAY_ID)) continue;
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
        fontSize: style.fontSize || '',
        fontWeight: style.fontWeight || '',
        fontFamily: (style.fontFamily || '').slice(0, 120),
        borderRadius: style.borderRadius || '',
        borderColor: style.borderColor || '',
        padding: style.padding || '',
        selector: compactSelector(el),
      });
      if (items.length >= 220) break;
    }
    const isLoginLike = isLoginPath(cleanRoute()) || loginFormVisible();
    post('bl:dom-snapshot', {
      route: cleanRoute(),
      isLoginLike,
      scrollHeight: document.documentElement.scrollHeight,
      items,
    });
  };

  let highlights = new Map();
  let activeHighlightId = null;
  let highlightInteractive = false;
  let hoveredHighlightId = null;
  let localHoveredId = null;
  let highlightBoxesById = new Map();
  let highlightLayoutKey = '';
  let highlightFrame = 0;
  const clearLocalHighlightHover = () => {
    if (localHoveredId === null) return;
    localHoveredId = null;
    hoveredHighlightId = null;
    post('bl:spotlight-hover', { id: null });
  };
  const rememberHighlights = (d) => {
    if (typeof d.interactive === 'boolean' && d.interactive !== highlightInteractive) {
      highlightInteractive = d.interactive;
      clearLocalHighlightHover();
      highlightLayoutKey = '';
    }
    if (Object.prototype.hasOwnProperty.call(d, 'highlights')) {
      const next = new Map(Array.isArray(d.highlights) ? d.highlights.map(h => [h.id, lastScannedNodes[h.idx]]) : []);
      if (next.size !== highlights.size || [...next].some(([id, el]) => !highlights.has(id) || highlights.get(id) !== el)) {
        if (localHoveredId !== null && next.get(localHoveredId) !== highlights.get(localHoveredId)) {
          clearLocalHighlightHover();
        }
        highlights = next;
        highlightLayoutKey = '';
      }
    }
    if (Object.prototype.hasOwnProperty.call(d, 'activeId')) {
      activeHighlightId = d.activeId ?? null;
    }
    if (Object.prototype.hasOwnProperty.call(d, 'hoverId')) {
      hoveredHighlightId = typeof d.hoverId === 'number' ? d.hoverId : null;
    }
    if (!highlights.size) {
      hoveredHighlightId = null;
      activeHighlightId = null;
    }
  };
  const updateHighlightBoxVisuals = () => {
    for (const [id, { box, hint, zIndex }] of highlightBoxesById) {
      const hovered = highlightInteractive && id === hoveredHighlightId;
      const active = id === activeHighlightId;
      box.style.border = active || hovered ? '2.5px solid #d70015' : '1.5px solid rgba(215,0,21,0.72)';
      box.style.background = hovered ? 'rgba(215,0,21,0.16)' : active ? 'rgba(215,0,21,0.10)' : 'rgba(215,0,21,0.04)';
      box.style.boxShadow = hovered ? '0 0 0 3px rgba(215,0,21,.24)' : '';
      box.style.animation = active && !hovered ? 'blPulse 1.6s ease-in-out infinite' : '';
      box.setAttribute('data-hovered', String(hovered));
      if (hint) {
        hint.hidden = !hovered;
        hint.style.display = hovered ? 'block' : 'none';
        // 占用当前面积层级预留的一级，悬停时也不会盖住更小的热区。
        box.style.zIndex = String(zIndex + Number(hovered));
      }
    }
  };
  const blockHighlightEvent = (e) => {
    e.preventDefault();
    e.stopPropagation();
  };
  const createHighlightBox = (id, el) => {
    const box = document.createElement('div');
    box.style.cssText = 'position:absolute;border-radius:8px;pointer-events:none;cursor:default;';
    const tag = document.createElement('span');
    tag.textContent = String(id);
    tag.style.cssText = 'pointer-events:none;position:absolute;top:-11px;left:-1px;background:#d70015;color:#fff;font:600 10px/16px ui-monospace,SFMono-Regular,Menlo,monospace;padding:0 5px;border-radius:999px;box-shadow:0 2px 6px rgba(0,0,0,.22);';
    box.appendChild(tag);
    let hint = null;
    if (highlightInteractive) {
      box.style.pointerEvents = 'auto';
      box.style.cursor = 'pointer';
      box.style.boxSizing = 'border-box';
      box.setAttribute('data-bl-spot-id', String(id));
      box.setAttribute('data-bl-interactive', 'true');
      hint = document.createElement('span');
      hint.textContent = '✦ 点击 AI 讲解 #' + id;
      hint.style.cssText = 'pointer-events:none;position:absolute;left:0;top:100%;margin-top:3px;white-space:nowrap;background:#a90011;color:#fff;padding:3px 7px;border-radius:999px;font:600 11px/1.4 system-ui;';
      box.appendChild(hint);
      box.addEventListener('mouseenter', () => {
        localHoveredId = id;
        hoveredHighlightId = id;
        updateHighlightBoxVisuals();
        post('bl:spotlight-hover', { id });
      });
      box.addEventListener('mouseleave', () => {
        if (localHoveredId !== id) return;
        clearLocalHighlightHover();
        updateHighlightBoxVisuals();
      });
      box.addEventListener('mousedown', blockHighlightEvent);
      box.addEventListener('click', (e) => {
        blockHighlightEvent(e);
        const r = el.getBoundingClientRect();
        post('bl:spotlight-click', {
          id,
          rect: { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
          clientX: Math.round(e.clientX),
          clientY: Math.round(e.clientY),
        });
      });
    }
    return { box, hint, el, interactive: highlightInteractive, zIndex: 0 };
  };
  const renderHighlights = () => {
    const root = document.getElementById(OVERLAY_ID) || (highlights.size && ensureOverlay());
    if (highlights.size && !document.getElementById('__bl_spotlight_style__')) {
      const st = document.createElement('style');
      st.id = '__bl_spotlight_style__';
      st.textContent = '@keyframes blPulse{0%,100%{box-shadow:0 0 0 2px rgba(215,0,21,.75),0 0 0 6px rgba(215,0,21,.18)}50%{box-shadow:0 0 0 2.5px rgba(215,0,21,1),0 0 0 11px rgba(215,0,21,.06)}}';
      document.head && document.head.appendChild(st);
    }
    const layouts = [];
    for (const [id, el] of highlights) {
      if (!el || !el.isConnected) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) continue;
      layouts.push({ id, el, rect });
    }
    if (highlightInteractive) layouts.sort((a, b) => b.rect.width * b.rect.height - a.rect.width * a.rect.height);
    const next = new Map();
    for (const [rank, { id, el, rect }] of layouts.entries()) {
      let entry = highlightBoxesById.get(id);
      if (!entry || entry.el !== el || entry.interactive !== highlightInteractive || entry.box.parentNode !== root) {
        entry = createHighlightBox(id, el);
        root.appendChild(entry.box);
      }
      const pad = 4;
      entry.box.style.left = Math.max(0, rect.left + window.scrollX - pad) + 'px';
      entry.box.style.top = Math.max(0, rect.top + window.scrollY - pad) + 'px';
      entry.box.style.width = (rect.width + pad * 2) + 'px';
      entry.box.style.height = (rect.height + pad * 2) + 'px';
      entry.zIndex = 1000 + rank * 2;
      next.set(id, entry);
    }
    for (const [id, entry] of highlightBoxesById) {
      if (next.get(id) === entry) continue;
      entry.box.remove();
      if (id === localHoveredId) clearLocalHighlightHover();
    }
    highlightBoxesById = next;
    highlightLayoutKey = next.size ? (highlightInteractive ? 'interactive' : 'passive') : '';
    updateHighlightBoxVisuals();
  };
  const applyHighlightCommand = (d) => {
    rememberHighlights(d);
    const layoutKey = highlightInteractive ? 'interactive' : 'passive';
    if (highlightLayoutKey === layoutKey && [...highlightBoxesById.values()].every(({ box, el }) => box.isConnected && el.isConnected)) {
      updateHighlightBoxVisuals();
    } else {
      renderHighlights();
    }
  };
  const scheduleHighlightRender = () => {
    if (!highlights.size || highlightFrame) return;
    highlightFrame = requestAnimationFrame(() => {
      highlightFrame = 0;
      renderHighlights();
    });
  };
  window.addEventListener('resize', scheduleHighlightRender);
  const observeHighlightLayout = () => {
    if (typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(scheduleHighlightRender);
    observer.observe(document.body);
    observer.observe(document.documentElement);
  };
  if (document.body) observeHighlightLayout();
  else document.addEventListener('DOMContentLoaded', observeHighlightLayout, { once: true });

  // 5. Element picker mode (bl:pick:start / bl:pick:stop / bl:pick:selected / bl:pick:cancelled)
  let pickActive = false;
  let pickOverlay = null;
  let pickBadge = null;
  let pickHoverEl = null;
  let pickPrevCursor = '';

  const isPickerUi = (node) => {
    if (!node || node.nodeType !== 1) return true;
    const id = node.id || '';
    if (id === PICK_OVERLAY_ID || id === PICK_BADGE_ID || id === OVERLAY_ID) return true;
    if (node.closest && (node.closest('#' + PICK_OVERLAY_ID) || node.closest('#' + OVERLAY_ID))) return true;
    return false;
  };

  const cssEsc = (s) => {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(s);
    return String(s).replace(/([^A-Za-z0-9_-])/g, '\\\\$1');
  };

  const elementSegment = (el) => {
    const tag = (el.tagName || 'div').toLowerCase();
    if (el.id && /^[A-Za-z_][\\w-]*$/.test(el.id)) {
      return tag + '#' + cssEsc(el.id);
    }
    const cls = typeof el.className === 'string'
      ? el.className.trim().split(/\\s+/).filter((c) => c && /^[A-Za-z_-][\\w-]*$/.test(c)).slice(0, 2)
      : [];
    let seg = tag + (cls.length ? '.' + cls.map(cssEsc).join('.') : '');
    const parent = el.parentElement;
    if (parent) {
      let sameTagCount = 0;
      let indexOfType = 0;
      const children = parent.children || [];
      for (let i = 0; i < children.length; i++) {
        if (children[i].tagName === el.tagName) {
          sameTagCount++;
          if (children[i] === el) indexOfType = sameTagCount;
        }
      }
      if (sameTagCount > 1 && indexOfType > 0) {
        seg += ':nth-of-type(' + indexOfType + ')';
      }
    }
    return seg;
  };

  const buildSelector = (el) => {
    try {
      if (el.id && /^[A-Za-z_][\\w-]*$/.test(el.id)) {
        const idSel = '#' + cssEsc(el.id);
        if (document.querySelectorAll(idSel).length === 1) return idSel;
      }
      const parts = [];
      let cur = el;
      let depth = 0;
      while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement && depth < 5) {
        parts.unshift(elementSegment(cur));
        const candidate = parts.join(' > ');
        try {
          if (document.querySelectorAll(candidate).length === 1) return candidate;
        } catch {}
        cur = cur.parentElement;
        depth++;
      }
      return parts.join(' > ') || (el.tagName || 'div').toLowerCase();
    } catch {
      return (el.tagName || 'div').toLowerCase();
    }
  };

  const buildDomPath = (el) => {
    const parts = [];
    let cur = el;
    let depth = 0;
    while (cur && cur.nodeType === 1 && depth < 8) {
      const tag = (cur.tagName || 'div').toLowerCase();
      if (cur.id && /^[A-Za-z_][\\w-]*$/.test(cur.id)) {
        parts.unshift(tag + '#' + cur.id);
      } else {
        const cls = typeof cur.className === 'string'
          ? cur.className.trim().split(/\\s+/).filter((c) => c && /^[A-Za-z_-][\\w-]*$/.test(c)).slice(0, 2)
          : [];
        parts.unshift(cls.length ? tag + '.' + cls.join('.') : tag);
      }
      if (tag === 'body') break;
      cur = cur.parentElement;
      depth++;
    }
    return parts.join(' > ');
  };

  const extractSafeText = (el) => {
    if (!el || el.nodeType !== 1) return '';
    const tag = (el.tagName || '').toLowerCase();
    // 明确跳过 input / textarea / select / option / optgroup 与 password 字段及其后代，避免泄露表单或密码等敏感值
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'option' || tag === 'optgroup') return '';
    if (el.closest && el.closest('input,textarea,select,[type="password"]')) return '';
    const typeAttr = (el.getAttribute && (el.getAttribute('type') || '')).toLowerCase();
    if (typeAttr === 'password') return '';
    const ac = (el.getAttribute && (el.getAttribute('autocomplete') || '')).toLowerCase();
    if (ac === 'current-password' || ac === 'new-password') return '';

    const chunks = [];
    const SKIP_TAGS = { INPUT: 1, TEXTAREA: 1, SELECT: 1, OPTION: 1, OPTGROUP: 1, SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1 };
    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === 3) {
        if (node.nodeValue) chunks.push(node.nodeValue);
        return;
      }
      if (node.nodeType !== 1) return;
      if (SKIP_TAGS[node.tagName]) return;
      if (node.getAttribute && (node.getAttribute('type') || '').toLowerCase() === 'password') return;
      const children = node.childNodes || [];
      for (let i = 0; i < children.length; i++) {
        walk(children[i]);
        if (chunks.length > 64) break;
      }
    };
    walk(el);
    const collapsed = chunks.join(' ').replace(/[\\u0000-\\u001f\\u007f]+/g, ' ').replace(/\\s+/g, ' ').trim();
    const chars = Array.from(collapsed);
    return chars.length <= PICK_TEXT_MAX ? collapsed : chars.slice(0, PICK_TEXT_MAX).join('');
  };

  const extractKeyStyles = (el) => {
    const out = {};
    try {
      const cs = getComputedStyle(el);
      const displayVal = (cs.getPropertyValue('display') || '').trim();
      const isFlex = displayVal.includes('flex');
      const isGrid = displayVal.includes('grid');
      for (const prop of PICK_STYLE_WHITELIST) {
        if ((prop === 'flex-direction' || prop === 'justify-content' || prop === 'align-items') && !isFlex && !isGrid) {
          continue;
        }
        if ((prop === 'grid-template-columns' || prop === 'grid-template-rows') && !isGrid) {
          continue;
        }
        const val = (cs.getPropertyValue(prop) || '').trim();
        if (!val) continue;
        if (prop === 'background-color' && (val === 'transparent' || val === 'rgba(0, 0, 0, 0)')) continue;
        if (prop === 'background' && (val === 'none' || val.startsWith('rgba(0, 0, 0, 0) none'))) continue;
        if ((prop === 'margin' || prop === 'padding' || prop === 'border-radius') && (val === '0px' || val === '0px 0px 0px 0px')) continue;
        if ((prop === 'z-index' || prop === 'gap' || prop === 'grid-template-columns' || prop === 'grid-template-rows') && (val === 'auto' || val === 'normal' || val === 'none')) continue;
        out[prop] = val.slice(0, 120);
      }
    } catch {}
    return out;
  };

  const normalizePageSourceFile = (raw) => {
    if (typeof raw !== 'string') return null;
    let s = raw.trim().split(/[?#]/, 1)[0];
    if (!s || /[\\u0000-\\u001f\\u007f]/.test(s)) return null;
    try {
      if (s.startsWith(location.origin + '/')) {
        s = s.slice(location.origin.length + 1);
      }
    } catch {}
    if (!s) return null;
    if (s.startsWith('/') || s.startsWith('\\\\') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) return null;
    const unified = s.replace(/\\\\/g, '/');
    const segs = unified.split('/');
    const clean = [];
    for (const seg of segs) {
      if (!seg || seg === '.') continue;
      if (seg === '..') return null;
      clean.push(seg);
    }
    if (clean.length === 0) return null;
    const rel = clean.join('/');
    if (rel.startsWith('node_modules/') || rel.includes('/node_modules/') || rel.startsWith('@vite/') || rel.startsWith('@react-refresh') || rel === '__branch_lens_bridge.js') {
      return null;
    }
    return rel;
  };

  const parseDataBlSource = (raw, componentHint) => {
    if (typeof raw !== 'string') return undefined;
    const trimmed = raw.trim();
    let match = /^(.+):(\\d+):(\\d+)$/.exec(trimmed);
    let rawFile = '';
    let line = 0;
    let col = undefined;
    if (match) {
      rawFile = match[1];
      line = Number(match[2]);
      col = Number(match[3]);
    } else {
      match = /^(.+):(\\d+)$/.exec(trimmed);
      if (!match) return undefined;
      rawFile = match[1];
      line = Number(match[2]);
    }
    const file = normalizePageSourceFile(rawFile);
    if (!file || !Number.isFinite(line) || line < 1) return undefined;
    const res = { file, line };
    if (col && Number.isFinite(col) && col >= 1) res.column = col;
    if (typeof componentHint === 'string' && componentHint.trim()) {
      res.component = componentHint.trim().slice(0, 80);
    }
    return res;
  };

  const readFiberComponentName = (fiber) => {
    if (!fiber || typeof fiber !== 'object') return undefined;
    const t = fiber.type;
    if (typeof t === 'function') {
      const name = t.displayName || t.name;
      if (typeof name === 'string' && name.trim()) return name.trim().slice(0, 80);
    } else if (t && typeof t === 'object') {
      const name = t.displayName
        || (t.render && (t.render.displayName || t.render.name))
        || (t.type && (t.type.displayName || t.type.name));
      if (typeof name === 'string' && name.trim()) return name.trim().slice(0, 80);
    }
    return undefined;
  };

  const parseStackSource = (stackValue) => {
    const text = typeof stackValue === 'string'
      ? stackValue
      : (stackValue && typeof stackValue.stack === 'string' ? stackValue.stack : '');
    if (!text) return undefined;
    const lines = text.split(/\\r?\\n/);
    for (const ln of lines) {
      const m = /(https?:\\/\\/[^\\s)]+|[^\\s():]+\\.[jt]sx?):(\\d+):(\\d+)/.exec(ln);
      if (!m) continue;
      const file = normalizePageSourceFile(m[1]);
      if (!file) continue;
      const line = Number(m[2]);
      const col = Number(m[3]);
      if (!Number.isFinite(line) || line < 1) continue;
      return { file, line, ...(Number.isFinite(col) && col >= 1 ? { column: col } : {}) };
    }
    return undefined;
  };

  const readReactFiberInfo = (el) => {
    // 严格只读 + try/catch 兼容各版本 React，绝不修改页面或 fiber 状态
    try {
      const keys = Object.keys(el);
      let fiberKey = '';
      for (const k of keys) {
        if (k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')) {
          fiberKey = k;
          break;
        }
      }
      if (!fiberKey) return undefined;
      let cur = el[fiberKey];
      const visited = new Set();
      let component;
      let hops = 0;
      while (cur && typeof cur === 'object' && !visited.has(cur) && hops < 30) {
        visited.add(cur);
        hops++;
        if (!component) {
          component = readFiberComponentName(cur) || (cur._debugOwner ? readFiberComponentName(cur._debugOwner) : undefined);
        }
        const dbg = cur._debugSource || (cur._debugOwner && cur._debugOwner._debugSource);
        if (dbg && typeof dbg === 'object') {
          const file = normalizePageSourceFile(dbg.fileName);
          const line = Number(dbg.lineNumber);
          const col = dbg.columnNumber !== undefined ? Number(dbg.columnNumber) : undefined;
          if (file && Number.isFinite(line) && line >= 1) {
            return {
              file,
              line: Math.floor(line),
              ...(col !== undefined && Number.isFinite(col) && col >= 1 ? { column: Math.floor(col) } : {}),
              ...(component ? { component } : {}),
            };
          }
        }
        if (cur._debugStack) {
          const fromStack = parseStackSource(cur._debugStack);
          if (fromStack) {
            return {
              ...fromStack,
              ...(component ? { component } : {}),
            };
          }
        }
        cur = cur.return || null;
      }
      return component ? { componentOnly: component } : undefined;
    } catch {
      return undefined;
    }
  };

  const resolveElementSource = (el) => {
    try {
      const fiberInfo = readReactFiberInfo(el);
      const fiberComponent = fiberInfo && (fiberInfo.component || fiberInfo.componentOnly);
      // 1. 优先读取元素或其祖先上的 data-bl-source
      const tagged = el.closest
        ? el.closest('[data-bl-source]')
        : (el.hasAttribute && el.hasAttribute('data-bl-source') ? el : null);
      if (tagged) {
        const attrComp = (tagged.getAttribute && tagged.getAttribute('data-bl-component')) || fiberComponent;
        const parsed = parseDataBlSource(tagged.getAttribute('data-bl-source'), attrComp);
        if (parsed) return parsed;
      }
      // 2. React 开发模式 fiber (_debugSource / _debugOwner / _debugStack)
      if (fiberInfo && fiberInfo.file && fiberInfo.line) {
        return fiberInfo;
      }
      return undefined;
    } catch {
      return undefined;
    }
  };

  const ensurePickOverlay = () => {
    if (pickOverlay && pickOverlay.isConnected) return pickOverlay;
    const box = document.createElement('div');
    box.id = PICK_OVERLAY_ID;
    box.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;z-index:2147483646;display:none;box-sizing:border-box;border:2px solid #0071e3;background:rgba(0,113,227,0.14);border-radius:4px;box-shadow:0 0 0 1px rgba(255,255,255,0.75);';
    const badge = document.createElement('div');
    badge.id = PICK_BADGE_ID;
    badge.style.cssText = 'position:absolute;left:0;top:-24px;max-width:460px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:2px 8px;border-radius:4px;background:#0f172a;color:#fff;font:600 11px/18px ui-monospace,SFMono-Regular,Menlo,monospace;pointer-events:none;box-shadow:0 2px 8px rgba(0,0,0,0.28);';
    box.appendChild(badge);
    (document.body || document.documentElement).appendChild(box);
    pickOverlay = box;
    pickBadge = badge;
    return box;
  };

  const updatePickOverlay = (el) => {
    if (!pickActive || !el || isPickerUi(el) || !el.isConnected) {
      if (pickOverlay) pickOverlay.style.display = 'none';
      return;
    }
    const box = ensurePickOverlay();
    const rect = el.getBoundingClientRect();
    box.style.display = 'block';
    box.style.left = Math.round(rect.left) + 'px';
    box.style.top = Math.round(rect.top) + 'px';
    box.style.width = Math.max(2, Math.round(rect.width)) + 'px';
    box.style.height = Math.max(2, Math.round(rect.height)) + 'px';
    if (pickBadge) {
      const tag = (el.tagName || 'div').toLowerCase();
      const src = resolveElementSource(el);
      const srcHint = src ? (' · ' + (src.component ? src.component + ' · ' : '') + src.file + ':' + src.line) : '';
      pickBadge.textContent = '<' + tag + '>' + srcHint;
      pickBadge.style.top = rect.top < 28 ? (Math.round(rect.height) + 4) + 'px' : '-24px';
    }
  };

  const onPickMouseMove = (ev) => {
    if (!pickActive) return;
    let target = ev.target;
    if (isPickerUi(target) && typeof document.elementFromPoint === 'function') {
      target = document.elementFromPoint(ev.clientX, ev.clientY);
    }
    if (!target || isPickerUi(target)) return;
    pickHoverEl = target;
    updatePickOverlay(target);
  };

  const onPickBlockEvent = (ev) => {
    if (!pickActive) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
  };

  const onPickClick = (ev) => {
    if (!pickActive) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
    const target = !isPickerUi(ev.target) ? ev.target : pickHoverEl;
    if (!target || isPickerUi(target)) return;
    const rect = target.getBoundingClientRect();
    const source = resolveElementSource(target);
    const element = {
      selector: buildSelector(target),
      domPath: buildDomPath(target),
      tag: (target.tagName || 'div').toLowerCase(),
      text: extractSafeText(target),
      rect: {
        x: Math.round(rect.left + window.scrollX),
        y: Math.round(rect.top + window.scrollY),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
      styles: extractKeyStyles(target),
      ...(source ? { source } : {}),
    };
    post('bl:pick:selected', { element });
  };

  const onPickScroll = () => {
    if (!pickActive || !pickHoverEl) return;
    updatePickOverlay(pickHoverEl);
  };

  const stopPicking = (notifyCancel) => {
    if (!pickActive) {
      if (pickOverlay && pickOverlay.parentNode) pickOverlay.parentNode.removeChild(pickOverlay);
      pickOverlay = null;
      pickBadge = null;
      pickHoverEl = null;
      return;
    }
    pickActive = false;
    window.removeEventListener('mousemove', onPickMouseMove, true);
    window.removeEventListener('pointerdown', onPickBlockEvent, true);
    window.removeEventListener('mousedown', onPickBlockEvent, true);
    window.removeEventListener('mouseup', onPickBlockEvent, true);
    window.removeEventListener('click', onPickClick, true);
    window.removeEventListener('keydown', onPickKeyDown, true);
    window.removeEventListener('scroll', onPickScroll, true);
    if (pickOverlay && pickOverlay.parentNode) {
      pickOverlay.parentNode.removeChild(pickOverlay);
    }
    pickOverlay = null;
    pickBadge = null;
    pickHoverEl = null;
    try {
      document.documentElement.style.cursor = pickPrevCursor;
    } catch {}
    if (notifyCancel) {
      post('bl:pick:cancelled', { reason: 'escape' });
    }
  };

  const onPickKeyDown = (ev) => {
    if (!pickActive) return;
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
      stopPicking(true);
    }
  };

  const startPicking = () => {
    if (pickActive) return;
    pickActive = true;
    try {
      pickPrevCursor = document.documentElement.style.cursor || '';
      document.documentElement.style.cursor = 'crosshair';
    } catch {}
    ensurePickOverlay();
    window.addEventListener('mousemove', onPickMouseMove, true);
    window.addEventListener('pointerdown', onPickBlockEvent, true);
    window.addEventListener('mousedown', onPickBlockEvent, true);
    window.addEventListener('mouseup', onPickBlockEvent, true);
    window.addEventListener('click', onPickClick, true);
    window.addEventListener('keydown', onPickKeyDown, true);
    window.addEventListener('scroll', onPickScroll, true);
  };

  const navigateSpa = (d) => {
    const rawRoute = typeof d.route === 'string' ? d.route : d.path;
    const hasReqId = Object.prototype.hasOwnProperty.call(d, 'reqId');
    const reply = (route, ok) => post('bl:navigated', { ...(hasReqId ? { reqId: d.reqId } : {}), route, ok });
    let u;
    try {
      if (typeof rawRoute !== 'string') return reply(rawRoute, false);
      u = new URL(rawRoute, location.href);
      if (u.origin !== location.origin || u.protocol !== location.protocol) return reply(rawRoute, false);
    } catch {
      return reply(rawRoute, false);
    }
    if (d.forceReload === true) return navigate(rawRoute, true);
    if (SLOT) u.searchParams.set('_bl_slot', SLOT);
    if (cleanRoute(u.href) === cleanRoute()) return reply(cleanRoute(), true);

    const fallback = () => {
      reply(rawRoute, false);
      if (!hasReqId) navigate(rawRoute, false);
    };
    const isHtml = p => /\\.html?$/i.test(p);
    if (u.pathname !== location.pathname && (isHtml(u.pathname) || isHtml(location.pathname))) return fallback();
    if (typeof history === 'undefined' || typeof history.pushState !== 'function' || !rawPushState) return fallback();

    const oldURL = location.href;
    const oldHash = location.hash;
    try {
      rawPushState.call(history, null, '', u.pathname + u.search + u.hash);
    } catch {
      return fallback();
    }
    lastPath = cleanRoute();
    window.dispatchEvent(typeof PopStateEvent === 'function' ? new PopStateEvent('popstate', { state: history.state }) : new Event('popstate'));
    if (oldHash !== u.hash) {
      window.dispatchEvent(typeof HashChangeEvent === 'function'
        ? new HashChangeEvent('hashchange', { oldURL, newURL: u.href }) : new Event('hashchange'));
    }
    reply(lastPath, true);
    clearTimeout(mutationTimer);
    mutationTimer = setTimeout(scanDom, 500);
  };

  window.addEventListener('message', (ev) => {
    if (ev.source !== window.parent || !PARENT_ORIGINS.includes(ev.origin)) return;
    const d = ev.data;
    if (!d) return;
    if (d.type === 'bl:navigate') return navigateSpa(d);
    if (!d.__bl_cmd) return;
    if (d.type === 'bl:scroll') {
      suppressScrollUntil = Date.now() + 180;
      window.scrollTo({ left: d.x || 0, top: d.y || 0, behavior: 'auto' });
    } else if (d.type === 'bl:apply-storage') {
      let changed = false;
      applyingStorage = true;
      try {
        for (const key of ['localStorage', 'sessionStorage']) {
          for (const [k, v] of Object.entries(d[key] || {})) {
            if (window[key].getItem(k) !== String(v)) {
              window[key].setItem(k, String(v));
              changed = true;
            }
          }
        }
      } catch { return; } finally { applyingStorage = false; }
      if (typeof d.navigateTo === 'string') navigate(d.navigateTo);
      else if (changed && d.reload) location.reload();
    } else if (d.type === 'bl:scan-dom') {
      scanDom();
    } else if (d.type === 'bl:highlight') {
      applyHighlightCommand(d);
    } else if (d.type === 'bl:clear-highlights') {
      applyHighlightCommand({ interactive: d.interactive, highlights: [], hoverId: null });
    } else if (d.type === 'bl:focus') {
      applyHighlightCommand(d);
      const el = lastScannedNodes[d.idx];
      if (el && el.isConnected) {
        suppressScrollUntil = Date.now() + 600;
        el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
        setTimeout(renderHighlights, 360);
      }
    } else if (d.type === 'bl:pick:start') {
      startPicking();
    } else if (d.type === 'bl:pick:stop') {
      stopPicking(false);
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
        if (target && target.nodeType === 1 && target.closest && (target.closest('#' + OVERLAY_ID) || target.closest('#' + PICK_OVERLAY_ID))) continue;
        clearTimeout(mutationTimer);
        mutationTimer = setTimeout(scanDom, 500);
        break;
      }
    });
    mo.observe(document.body, { childList: true, subtree: true, characterData: true });
  };

  window.addEventListener('load', () => {
    emitRoute('load');
    startMutationWatch();
    setTimeout(scanDom, 650);
  });
  setTimeout(() => {
    emitRoute('load');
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

function buildSessionBootstrapScript(saved?: RepoSessionData, auth?: RepoAuthConfig): string {
    const bridge = '<script src="/__branch_lens_bridge.js"></script>';
    if (!saved && !auth) return bridge;
    const payload = JSON.stringify({
        presets: { localStorage: auth?.presetLocalStorage ?? {}, sessionStorage: auth?.presetSessionStorage ?? {} },
        saved: { localStorage: saved?.localStorage ?? {}, sessionStorage: saved?.sessionStorage ?? {} },
        mock: auth?.mockAuthEnabled === true
    }).replace(/</g, '\\u003c');
    return `<script>(() => {
      const data = ${payload};
      const placeholders = ${JSON.stringify(MOCK_STORAGE)};
      const marker = '__bl_mock_keys__';
      let marked = [];
      try { marked = JSON.parse(sessionStorage.getItem(marker) || '[]'); } catch {}
      if (Array.isArray(marked)) {
        for (const key of marked) {
          if (Object.hasOwn(placeholders, key) && localStorage.getItem(key) === placeholders[key]) localStorage.removeItem(key);
        }
      }
      sessionStorage.removeItem(marker);
      for (const area of ['localStorage', 'sessionStorage']) {
        for (const key of Object.keys(data.saved[area])) delete data.presets[area][key];
        for (const [key, value] of Object.entries({ ...data.presets[area], ...data.saved[area] })) window[area].setItem(key, value);
      }
      // 预置值由配置管理；避免下一次同步把它存成优先级更高的真实会话。
      window.__BL_STORAGE_PRESETS__ = data.presets;
      const hasAuth = [localStorage, sessionStorage].some(store => Object.keys(store).some(k => /token|auth|jwt|session|user/i.test(k)));
      if (data.mock && !hasAuth) {
        for (const [key, value] of Object.entries(placeholders)) localStorage.setItem(key, value);
        sessionStorage.setItem(marker, JSON.stringify(Object.keys(placeholders)));
      }
    })();</script>${bridge}`;
}

export function buildBridgeScript(allowedParentOrigins: readonly string[]): string {
    const safeOrigins = [...new Set(
        allowedParentOrigins
            .map(origin => normalizeLocalOrigin(origin))
            .filter((origin): origin is string => origin !== null)
    )];
    return BRIDGE_SCRIPT_TEMPLATE
        .replace('__BL_PARENT_ORIGINS__', JSON.stringify(safeOrigins))
        .replace('__BL_PICK_STYLE_WHITELIST__', JSON.stringify(PICKED_ELEMENT_STYLE_WHITELIST))
        .replace('__BL_PICK_TEXT_MAX__', String(PICKED_TEXT_MAX_LENGTH));
}

export interface CreateProxyOptions {
    /** 遇到 EADDRINUSE 时最多重试次数（默认 5） */
    maxRetries?: number;
    /** 重试时重新分配端口的函数（默认回退为 0 由内核分配空闲端口） */
    allocatePort?: () => Promise<number> | number;
}

export interface ProxySessionContext {
    repoHash: string;
    sessionStore: RepoSessionStore;
    getRepoConfig?: () => Promise<RepoOverrideConfig | undefined>;
    onSessionUpdated?: (info: { repoHash: string; hasSession: boolean; cookieNames: string[] }) => void;
}

const authProbe = /^(?:\/api(?:\/v\d+)?)?\/(?:me|session|profile|current-user|auth\/(?:me|user|status|session|profile|check)|user\/(?:info|profile))$/i;
const mockStatuses = new Set([401, 403, 404, 500, 502]);
const defaultMockUser = JSON.stringify({ authenticated: true, mock: true, user: {
    id: 'mock-dev-user', name: 'BranchLens Mock User', role: 'admin', roles: ['admin'], email: 'dev@branchlens.local'
} });

function mockResponse(auth: RepoAuthConfig | undefined, url: string) {
    if (auth?.mockAuthEnabled !== true) return undefined;
    const pathname = url.split('?', 1)[0].replace(/\/$/, '');
    if (authProbe.test(pathname) || auth.mockAuthPaths?.some(p => p.replace(/\/$/, '') === pathname))
        return auth.mockUserJson || defaultMockUser;
}

function sendMock(res: http.ServerResponse, body: string, cookies?: string[]) {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
        'x-branch-lens-proxy': '1', 'x-branch-lens-mock-auth': '1', ...(cookies && { 'set-cookie': cookies }) });
    res.end(body);
}

function forward(req: http.IncomingMessage, res: http.ServerResponse, port: number, headers: http.OutgoingHttpHeaders) {
    return new Promise<http.IncomingMessage>((resolve, reject) => {
        const upstream = http.request({ host: '127.0.0.1', port, path: req.url, method: req.method, headers }, incoming => {
            // 会话写入期间也可能断连，先接住响应流错误，再由调用方处理。
            incoming.once('error', reject);
            resolve(incoming);
        });
        const abort = () => { if (!req.complete) upstream.destroy(); };
        const close = () => { if (!res.writableEnded && !res.writableFinished) upstream.destroy(); };
        req.once('aborted', abort);
        res.once('close', close);
        upstream.once('error', reject);
        upstream.once('close', () => {
            req.off('aborted', abort);
            res.off('close', close);
        });
        if (req.aborted || res.destroyed) upstream.destroy();
        else req.pipe(upstream);
    });
}

const bridgeScripts = new Map<string, string>();

export function createProxyHandler(upstreamPort: number, sessionCtx?: ProxySessionContext, allowedParentOrigins: ParentOriginsSource = []) {
    return async (req: http.IncomingMessage, res: http.ServerResponse) => {
        if (req.url === '/__branch_lens_bridge.js') {
            const origins = typeof allowedParentOrigins === 'function' ? allowedParentOrigins() : allowedParentOrigins;
            const key = origins.join('\n');
            const script = bridgeScripts.get(key) ?? buildBridgeScript(origins);
            bridgeScripts.delete(key);
            bridgeScripts.set(key, script);
            if (bridgeScripts.size > 32) bridgeScripts.delete(bridgeScripts.keys().next().value!);
            res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' });
            res.end(script);
            return;
        }

        const [config, saved] = await Promise.all([sessionCtx?.getRepoConfig?.(), sessionCtx?.sessionStore.get(sessionCtx.repoHash)]);
        const auth = config?.auth;
        const mock = mockResponse(auth, req.url ?? '/');
        const wantsHtml = req.method === 'GET' && req.headers.accept?.includes('text/html');
        const reqHeaders: http.OutgoingHttpHeaders = { ...req.headers, host: `127.0.0.1:${upstreamPort}` };
        if (wantsHtml) {
            delete reqHeaders['accept-encoding'];
            if (sessionCtx) {
                delete reqHeaders['if-none-match'];
                delete reqHeaders['if-modified-since'];
            }
        }
        if (sessionCtx && saved) {
            const cookie = sessionCtx.sessionStore.buildCookieHeader(saved, req.headers.cookie, auth?.presetCookies);
            if (cookie) reqHeaders.cookie = cookie;
        }

        let r: http.IncomingMessage;
        try { r = await forward(req, res, upstreamPort, reqHeaders); }
        catch {
            if (res.destroyed || req.aborted) return;
            if (mock !== undefined) return sendMock(res, mock);
            res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
            res.end('预览服务暂不可用');
            return;
        }
        if (res.destroyed) return;
        const headers = { ...r.headers };
        delete headers['x-frame-options'];
        if (headers['content-security-policy']) {
            headers['content-security-policy'] = String(headers['content-security-policy']).split(';')
                .filter(s => !/^\s*frame-ancestors\b/i.test(s)).join(';');
        }
        const cookies = headers['set-cookie'];
        if (cookies) {
            if (sessionCtx) {
                const { sessionStore, repoHash, onSessionUpdated } = sessionCtx;
                const { changed, cookieNames } = await sessionStore.captureSetCookies(repoHash, cookies);
                if (changed && onSessionUpdated) onSessionUpdated({ repoHash, hasSession: await sessionStore.hasSession(repoHash), cookieNames });
            }
            headers['set-cookie'] = cookies.map(rewriteSetCookieForLocal);
        }
        if (res.destroyed) return;
        if (r.errored) {
            if (mock !== undefined) return sendMock(res, mock, headers['set-cookie']);
            throw r.errored;
        }
        const status = r.statusCode ?? 502;
        if (mock !== undefined && mockStatuses.has(status)) {
            r.resume();
            return sendMock(res, mock, headers['set-cookie']);
        }
        headers['x-branch-lens-proxy'] = '1';
        const injectHtml = wantsHtml && headers['content-type']?.includes('text/html') && !headers['content-encoding'];
        if (injectHtml || mock !== undefined) {
            // 鉴权探针在收齐响应前仍可能断连，延迟写响应头以便切换到 Mock。
            let body: Buffer;
            try { body = await readBuffer(r); }
            catch (error) {
                if (mock !== undefined) return sendMock(res, mock, headers['set-cookie']);
                throw error;
            }
            if (!injectHtml) {
                res.writeHead(status, headers);
                res.end(body);
                return;
            }
            const html = body.toString('utf8');
            const latest = sessionCtx && await sessionCtx.sessionStore.get(sessionCtx.repoHash);
            const inject = buildSessionBootstrapScript(latest, auth);
            const head = /<head\b[^>]*>/i;
            body = Buffer.from(head.test(html) ? html.replace(head, tag => tag + inject) : inject + html);
            delete headers['transfer-encoding'];
            headers['content-length'] = String(body.length);
            if (sessionCtx) headers['cache-control'] = 'no-store';
            res.writeHead(status, headers);
            res.end(body);
            return;
        }
        res.writeHead(status, headers);
        r.once('error', () => res.destroy());
        r.pipe(res);
    };
}

export async function createProxy(
    upstreamPort: number,
    port = 0,
    sessionCtx?: ProxySessionContext,
    allowedParentOrigins: ParentOriginsSource = [],
    options: CreateProxyOptions = {}
) {
    const handle = createProxyHandler(upstreamPort, sessionCtx, allowedParentOrigins);
    const sockets = new Set<Socket>();
    const server = http.createServer((req, res) => {
        void handle(req, res).catch(() => {
            if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
            res.end('处理预览请求失败');
        });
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
