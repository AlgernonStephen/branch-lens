import http from 'node:http';
import net from 'node:net';
import type { Socket } from 'node:net';
import { PICKED_ELEMENT_STYLE_WHITELIST, PICKED_TEXT_MAX_LENGTH } from '../agent/pickedElement.js';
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

  window.addEventListener('message', (ev) => {
    if (ev.source !== window.parent || !PARENT_ORIGINS.includes(ev.origin)) return;
    const d = ev.data;
    if (!d || !d.__bl_cmd) return;
    if (d.type === 'bl:scroll') {
      suppressScrollUntil = Date.now() + 180;
      window.scrollTo({ left: d.x || 0, top: d.y || 0, behavior: 'auto' });
    } else if (d.type === 'bl:navigate' && typeof d.route === 'string') {
      if (cleanRoute() !== d.route) {
        try {
          const u = new URL(d.route, location.origin);
          if (u.origin !== location.origin) return;
          if (SLOT) u.searchParams.set('_bl_slot', SLOT);
          location.href = u.href;
        } catch {}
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
