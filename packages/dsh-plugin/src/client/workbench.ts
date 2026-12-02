import {
    clampSwitchPosition, clearSplitRatio, clearSwitchPosition, computeAvoidancePosition, computeSplitWidth,
    DEFAULT_SPLIT_RATIO, extractActiveDshContext, formatShortcutHint, isSwitchStyle,
    readDshRightSidebarToggleState, readLayoutMode, readSplitRatio, readSwitchPosition, readSwitchStyle,
    writeLayoutMode, writeSplitRatio, writeSwitchPosition, writeSwitchStyle,
    type DshActiveContext, type Position, type SessionsSnapshot, type SwitchStyle,
    type WorkbenchLayoutMode, type WorkspacesSnapshot
} from './switchLayout.js';

interface SnapshotList<T> {
    getSnapshot(): T;
    subscribe(listener: () => void): () => void;
}

export interface WorkbenchContext {
    sessions: { list: SnapshotList<SessionsSnapshot> };
    workspaces: { list: SnapshotList<WorkspacesSnapshot> };
}

const synapseSwitch = '.dsh-synapse-switch';
const synapseOverlay = '.dsh-synapse-overlay';
const visibleSynapseOverlay = `${synapseOverlay}:not([hidden])`;
const disposeEvent = 'bl-dsh-dispose';
const dragThreshold = 8;
const splitAttribute = 'data-bl-dsh-split';
const splitWidthProperty = '--bl-dsh-split-width';
const branchSvg = '<svg class="bl-dsh-branch-svg" width="13" height="13" viewBox="0 0 64 64" fill="none" aria-hidden="true"><path class="bl-dsh-logo-trunk" d="M7 57V24L24 7H38V21L21 38V57H7Z"/><path class="bl-dsh-logo-branch" d="M26 48V38L57 7V31L40 48H26Z"/></svg>';
const styleText = `
    html[data-bl-dsh-split="true"] body > :not(.bl-dsh-host, .bl-dsh-switch, .bl-dsh-menu, .dsh-synapse-host, .dsh-synapse-switch, .dsh-synapse-overlay, script, style) {
        width:calc(100% - var(--bl-dsh-split-width, 62%)) !important;
        max-width:calc(100% - var(--bl-dsh-split-width, 62%)) !important;
        box-sizing:border-box !important;
    }
    .bl-dsh-switch {
        --bl-dsh-logo-trunk:#121722; --bl-dsh-logo-branch:#0071e3;
        position:fixed; z-index:205;
        top:calc(var(--dsh-frame-chrome-top,var(--dsh-frame-top-clearance,0px)) + 12px);
        left:50%; transform:translateX(-50%); -webkit-app-region:no-drag;
        display:flex; align-items:center; gap:6px; user-select:none;
    }
    body[data-ds-dark-theme] .bl-dsh-switch {
        --bl-dsh-logo-trunk:#f5f7fa; --bl-dsh-logo-branch:#1a8cff;
    }
    .bl-dsh-logo-trunk { fill:var(--bl-dsh-logo-trunk); }
    .bl-dsh-logo-branch { fill:var(--bl-dsh-logo-branch); }
    .bl-dsh-switch button, .bl-dsh-menu button, .bl-dsh-layout-btn {
        box-sizing:border-box; font:600 12px system-ui,-apple-system,sans-serif;
        white-space:nowrap; cursor:pointer; -webkit-app-region:no-drag;
    }
    .bl-dsh-switch button:focus-visible, .bl-dsh-menu button:focus-visible,
    .bl-dsh-layout-btn:focus-visible, .bl-dsh-splitter:focus-visible {
        outline:2px solid #3b82f6; outline-offset:2px;
    }
    .bl-dsh-compact-btn {
        display:flex; align-items:center; height:32px; padding:0 12px 0 8px; gap:6px; border-radius:999px;
        border:1px solid rgba(37,99,235,.22); background:linear-gradient(180deg,#fff 0%,#f8fbff 100%); color:#0f172a;
        box-shadow:0 3px 12px rgba(37,99,235,.12),inset 0 1px 0 #fff;
        transition:background 200ms,border-color 200ms,color 200ms,box-shadow 200ms,transform 200ms;
        touch-action:none;
    }
    .bl-dsh-compact-icon {
        display:grid; place-items:center; width:20px; height:20px;
    }
    .bl-dsh-compact-kbd {
        font:500 10px/1.2 ui-monospace,monospace; opacity:.55;
        padding:1px 5px; border-radius:999px; border:1px solid currentColor;
    }
    .bl-dsh-switch[data-active="branch-lens"] .bl-dsh-compact-btn {
        --bl-dsh-logo-trunk:#f5f7fa; --bl-dsh-logo-branch:#60a5fa;
        background:#0f172a; border-color:#1e293b; color:#f8fafc; box-shadow:0 4px 14px rgba(15,23,42,.28);
    }
    .bl-dsh-switch:not([data-dragging]) .bl-dsh-compact-btn:hover {
        transform:translateY(-1px); box-shadow:0 6px 16px rgba(37,99,235,.18);
    }
    body[data-ds-dark-theme] .bl-dsh-compact-btn {
        background:rgba(30,41,59,.92); border-color:rgba(96,165,250,.32); color:#e2e8f0;
        box-shadow:0 4px 14px rgba(0,0,0,.36);
    }
    body[data-ds-dark-theme] .bl-dsh-switch[data-active="branch-lens"] .bl-dsh-compact-btn {
        --bl-dsh-logo-trunk:#121722; --bl-dsh-logo-branch:#0071e3;
        background:#e2e8f0; border-color:#f8fafc; color:#0f172a; box-shadow:0 4px 14px rgba(0,0,0,.36);
    }
    .bl-dsh-segmented {
        display:inline-flex; align-items:center; gap:2px; padding:3px; border-radius:11px; backdrop-filter:blur(12px);
        background:rgba(241,245,249,.92); border:1px solid rgba(15,23,42,.08);
        box-shadow:inset 0 1px 2px rgba(15,23,42,.07),0 2px 8px rgba(15,23,42,.06); touch-action:none;
    }
    body[data-ds-dark-theme] .bl-dsh-segmented {
        background:rgba(30,41,59,.88); border-color:rgba(255,255,255,.10);
        box-shadow:inset 0 1px 2px rgba(0,0,0,.45),0 4px 12px rgba(0,0,0,.32);
    }
    .bl-dsh-switch .bl-dsh-grip {
        display:grid; place-items:center; width:16px; height:26px; padding:0; border:0; border-radius:6px;
        color:#64748b; background:transparent; cursor:grab; touch-action:none; opacity:.34; transition:opacity 180ms;
    }
    body[data-ds-dark-theme] .bl-dsh-grip { color:#94a3b8; }
    .bl-dsh-switch:hover .bl-dsh-grip, .bl-dsh-grip:focus-visible { opacity:.78; }
    .bl-dsh-switch[data-dragging] :is(.bl-dsh-compact-btn,.bl-dsh-segmented,.bl-dsh-grip) { cursor:grabbing; }
    .bl-dsh-seg-btn {
        display:inline-flex; align-items:center; gap:5px; height:26px; padding:0 10px; border:0; border-radius:8px;
        background:transparent; color:#64748b; transition:background 180ms,color 180ms,box-shadow 180ms;
    }
    .bl-dsh-seg-btn[aria-pressed="true"] {
        background:#fff; color:#0f172a; box-shadow:0 1px 4px rgba(15,23,42,.12),0 0 0 .5px rgba(15,23,42,.05);
    }
    body[data-ds-dark-theme] .bl-dsh-seg-btn { color:#94a3b8; }
    body[data-ds-dark-theme] .bl-dsh-seg-btn[aria-pressed="true"] {
        background:#273142; color:#f8fafc; box-shadow:0 2px 6px rgba(0,0,0,.4),inset 0 1px 0 rgba(255,255,255,.1);
    }
    .bl-dsh-count {
        font:700 10px/1.2 ui-monospace,monospace; padding:1px 5px; border-radius:999px;
        background:rgba(37,99,235,.12); color:#2563eb;
    }
    body[data-ds-dark-theme] .bl-dsh-count { background:rgba(96,165,250,.2); color:#93c5fd; }
    .bl-dsh-switch [hidden] { display:none; }
    .bl-dsh-menu {
        position:fixed; z-index:215; padding:4px; border:1px solid rgba(15,23,42,.10); border-radius:11px;
        background:rgba(255,255,255,.97); color:#0f172a; box-shadow:0 8px 24px rgba(15,23,42,.16);
        backdrop-filter:blur(12px); -webkit-app-region:no-drag;
    }
    .bl-dsh-menu button {
        display:flex; align-items:center; gap:6px; width:100%; padding:6px 8px; border:0; border-radius:6px;
        color:inherit; background:transparent; text-align:left;
    }
    .bl-dsh-menu button:is(:hover,:focus-visible) { background:rgba(37,99,235,.10); }
    .bl-dsh-menu [role="separator"] { margin:4px; border-top:1px solid currentColor; opacity:.13; }
    .bl-dsh-menu [data-check] { width:12px; color:#2563eb; visibility:hidden; }
    .bl-dsh-menu [aria-checked="true"] [data-check] { visibility:visible; }
    body[data-ds-dark-theme] .bl-dsh-menu {
        background:rgba(30,41,59,.97); color:#e2e8f0; border-color:rgba(255,255,255,.12);
        box-shadow:0 8px 24px rgba(0,0,0,.40);
    }
    body[data-ds-dark-theme] .bl-dsh-menu button:is(:hover,:focus-visible) { background:rgba(96,165,250,.18); }
    body[data-ds-dark-theme] .bl-dsh-menu [data-check] { color:#93c5fd; }
    .bl-dsh-overlay {
        position:fixed; z-index:105;
        display:flex; flex-direction:column; box-sizing:border-box;
        width:100%;
        inset:var(--dsh-frame-chrome-top,var(--dsh-frame-top-clearance,0px)) 0 0;
        background:#f5f7fa; -webkit-app-region:no-drag;
    }
    .bl-dsh-overlay[data-layout="split"] {
        top:0; left:auto; width:var(--bl-dsh-split-width);
        border-left:1px solid rgba(15,23,42,.10); box-shadow:-8px 0 28px rgba(15,23,42,.08);
    }
    .bl-dsh-overlay[hidden] { display:none; }
    .bl-dsh-overlay iframe { display:block; flex:1; width:100%; min-height:0; border:0; -webkit-app-region:no-drag; }
    .bl-dsh-overlay[data-resizing="true"] iframe { pointer-events:none; }
    html:has(.bl-dsh-overlay[data-resizing="true"]) body { user-select:none; }
    .bl-dsh-layout-btn {
        height:30px; padding:0 10px; border:1px solid rgba(15,23,42,.12); border-radius:999px;
        background:#f8fafc; color:#334155;
    }
    .bl-dsh-layout-btn:hover { background:#eaf1fc; }
    .bl-dsh-splitter {
        position:absolute; left:-5px; top:0; bottom:0; z-index:1;
        display:none; width:8px; cursor:col-resize; touch-action:none; user-select:none; -webkit-app-region:no-drag;
        align-items:center; justify-content:center;
    }
    .bl-dsh-overlay[data-layout="split"] .bl-dsh-splitter { display:flex; }
    .bl-dsh-splitter::after {
        content:''; width:3px; height:40px; border-radius:999px; background:#94a3b8;
        opacity:.65; transition:opacity 160ms, background 160ms;
    }
    .bl-dsh-splitter:is(:hover,:focus-visible)::after, .bl-dsh-overlay[data-resizing="true"] .bl-dsh-splitter::after {
        opacity:1; background:#3b82f6;
    }
    body[data-ds-dark-theme] .bl-dsh-overlay { background:#111827; }
    body[data-ds-dark-theme] .bl-dsh-overlay[data-layout="split"] {
        border-left-color:rgba(226,232,240,.16); box-shadow:-8px 0 28px rgba(0,0,0,.32);
    }
    body[data-ds-dark-theme] .bl-dsh-layout-btn { background:#1e293b; color:#e2e8f0; border-color:rgba(226,232,240,.18); }
    body[data-ds-dark-theme] .bl-dsh-layout-btn:hover { background:#29374c; }
    body[data-ds-dark-theme] .bl-dsh-splitter::after { background:#64748b; }
    body[data-ds-dark-theme] .bl-dsh-splitter:is(:hover,:focus-visible)::after,
    body[data-ds-dark-theme] .bl-dsh-overlay[data-resizing="true"] .bl-dsh-splitter::after { background:#93c5fd; }
    html[data-fullscreen] .bl-dsh-switch { top:12px; }
    html[data-fullscreen] .bl-dsh-overlay { top:0; }
`;

function convergeMount(host?: HTMLElement, pill?: HTMLElement, style?: HTMLStyleElement, menu?: HTMLElement) {
    for (const stale of document.querySelectorAll('.bl-dsh-host, .bl-dsh-switch, .bl-dsh-menu, style[data-bl-dsh-style]')) {
        if (stale === host || stale === pill || stale === style || stale === menu) continue;
        stale.dispatchEvent(new Event(disposeEvent));
        stale.remove();
    }
}

export function mountWorkbench(ctx: WorkbenchContext) {
    convergeMount();
    const lifetime = new AbortController();
    const { signal } = lifetime;
    const style = document.createElement('style');
    style.dataset.blDshStyle = '';
    style.textContent = styleText;
    const shortcutHint = formatShortcutHint(window.navigator);
    const host = document.createElement('div');
    host.className = 'bl-dsh-host';
    host.innerHTML = `
        <div class="bl-dsh-switch" role="group" aria-label="枝镜视图切换" data-active="chat">
            <button type="button" class="bl-dsh-compact-btn" data-action="toggle" aria-pressed="false" aria-keyshortcuts="Alt+Shift+B" title="点击切换枝镜工作台（${shortcutHint}；按住拖动位置，右键切换样式或复位位置）">
                <span class="bl-dsh-compact-icon">${branchSvg}</span><span class="bl-dsh-compact-label">打开枝镜</span><span class="bl-dsh-compact-kbd" aria-hidden="true">${shortcutHint}</span>
            </button>
            <div class="bl-dsh-segmented" hidden>
                <button class="bl-dsh-grip" type="button" aria-label="移动切换入口" title="拖动位置（双击复位，方向键微调，右键切换样式）">
                    <svg width="8" height="12" viewBox="0 0 8 12" fill="currentColor" aria-hidden="true"><circle cx="2" cy="2" r="1"/><circle cx="6" cy="2" r="1"/><circle cx="2" cy="6" r="1"/><circle cx="6" cy="6" r="1"/><circle cx="2" cy="10" r="1"/><circle cx="6" cy="10" r="1"/></svg>
                </button>
                <button type="button" class="bl-dsh-seg-btn" data-view="dialog" aria-pressed="true" title="返回对话视图（${shortcutHint} / 右键切换样式与复位位置）">对话</button>
                <button type="button" class="bl-dsh-seg-btn" data-view="branch-lens" aria-pressed="false" aria-keyshortcuts="Alt+Shift+B" title="切换枝镜工作台（${shortcutHint} / 右键切换样式与复位位置）">${branchSvg}<span>枝镜</span><span class="bl-dsh-count" hidden></span></button>
            </div>
            <button type="button" class="bl-dsh-layout-btn" data-action="toggle-layout" aria-pressed="false" hidden>⤢ 全屏</button>
        </div>
        <div class="bl-dsh-menu" role="menu" aria-label="枝镜切换入口设置">
            <button type="button" role="menuitemradio" tabindex="-1" data-style-option="compact-badge" aria-checked="false"><span data-check aria-hidden="true">✓</span>极简单键</button>
            <button type="button" role="menuitemradio" tabindex="-1" data-style-option="recessed-segmented" aria-checked="false"><span data-check aria-hidden="true">✓</span>内凹白键（含分支角标）</button>
            <div role="separator"></div>
            <button type="button" role="menuitemradio" tabindex="-1" data-layout-option="split" aria-checked="false"><span data-check aria-hidden="true">✓</span>默认左右分屏</button>
            <button type="button" role="menuitemradio" tabindex="-1" data-layout-option="fullscreen" aria-checked="false"><span data-check aria-hidden="true">✓</span>全屏展示</button>
            <div role="separator"></div>
            <button type="button" role="menuitem" tabindex="-1" data-action="reset-position">复位位置</button>
        </div>
        <section class="bl-dsh-overlay" aria-label="枝镜工作台" hidden>
            <div class="bl-dsh-splitter" role="separator" aria-orientation="vertical" aria-label="拖动调整枝镜分屏宽度" title="拖动调整宽度，双击复位" tabindex="0"></div>
        </section>
    `;
    const pill = host.querySelector<HTMLElement>('.bl-dsh-switch')!;
    pill.dataset.mountedAt = String(Date.now());
    const compactBtn = host.querySelector<HTMLButtonElement>('.bl-dsh-compact-btn')!;
    const compactLabel = host.querySelector<HTMLElement>('.bl-dsh-compact-label')!;
    const segmented = host.querySelector<HTMLElement>('.bl-dsh-segmented')!;
    const grip = host.querySelector<HTMLButtonElement>('.bl-dsh-grip')!;
    const dialog = host.querySelector<HTMLButtonElement>('[data-view="dialog"]')!;
    const workbench = host.querySelector<HTMLButtonElement>('[data-view="branch-lens"]')!;
    const countBadge = host.querySelector<HTMLElement>('.bl-dsh-count')!;
    const overlay = host.querySelector<HTMLElement>('.bl-dsh-overlay')!;
    const splitter = overlay.querySelector<HTMLElement>('.bl-dsh-splitter')!;
    const pillLayout = pill.querySelector<HTMLButtonElement>('[data-action="toggle-layout"]')!;
    const menu = host.querySelector<HTMLElement>('.bl-dsh-menu')!;
    const menuItems = [...menu.querySelectorAll<HTMLButtonElement>('button')];
    const [compactOption, recessedOption, splitOption, fullscreenOption, resetOption] = menuItems;
    menu.remove();
    document.head.append(style);
    document.body.append(host);

    const storage = window.localStorage;
    let switchStyle = readSwitchStyle(storage);
    let layoutMode = readLayoutMode(storage);
    let splitRatio = readSplitRatio(storage);
    let splitDrag: { pointer: number; x: number; startWidth: number; startRatio: number; previewed: boolean } | undefined;
    let splitDragFrame = 0;
    let pendingSplitWidth: number | undefined;
    let dispatchingResize = false;
    let manual = readSwitchPosition(storage);
    let drag: { pointer: number; x: number; y: number; start: Position; moved: boolean } | undefined;
    let suppressNextClick = false;
    let draggedPointer: number | undefined;
    let layoutFrame = 0;
    let frame: HTMLIFrameElement | undefined;
    let branchCount: number | null = null;
    let countFetching = false;
    const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });
    const clamp = (position: Position) => clampSwitchPosition(position, viewport(), pill.getBoundingClientRect());
    function place(position: Position | null) {
        pill.style.left = position ? `${position.left}px` : '';
        pill.style.top = position ? `${position.top}px` : '';
        pill.style.transform = position ? 'none' : '';
    }
    function arrange() {
        if (drag) return;
        place(manual && clamp(manual));
        if (manual && overlay.hidden) return;
        const base = pill.getBoundingClientRect();
        const obstacles = [document.querySelector(synapseSwitch)]
            .flatMap(element => {
                const rect = element?.getBoundingClientRect();
                return rect?.width && rect.height ? [rect] : [];
            });
        const bounds = viewport();
        const dockWidth = !manual && !overlay.hidden && overlay.dataset.layout === 'split'
            ? computeSplitWidth(bounds.width, splitRatio).leftChatPx : undefined;
        const position = computeAvoidancePosition(base, obstacles, bounds, undefined, dockWidth)
            ?? clampSwitchPosition(base, bounds, base);
        if (position.left !== Math.round(base.left) || position.top !== Math.round(base.top)) place(position);
    }
    function scheduleLayout() {
        if (!layoutFrame) layoutFrame = window.requestAnimationFrame(() => {
            layoutFrame = 0;
            arrange();
            if (menu.isConnected) positionMenu();
        });
    }
    function commitPosition(position: Position) {
        manual = clamp(position);
        writeSwitchPosition(storage, manual);
        arrange();
    }

    pill.addEventListener('pointerdown', event => {
        if (event.button !== 0) return;
        if (event.pointerId === draggedPointer) {
            draggedPointer = undefined;
            suppressNextClick = false;
        }
        if (drag) return;
        const target = event.target as Element;
        const handle = target.closest('.bl-dsh-compact-btn, .bl-dsh-grip') ?? (target === segmented ? segmented : null);
        if (!handle) return;
        drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY,
            start: pill.getBoundingClientRect(), moved: false };
        handle.setPointerCapture(event.pointerId);
    }, { signal });
    pill.addEventListener('pointermove', event => {
        if (!drag || event.pointerId !== drag.pointer) return;
        const dx = event.clientX - drag.x;
        const dy = event.clientY - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) < dragThreshold) return;
        drag.moved = true;
        pill.dataset.dragging = '';
        place(clamp({ left: drag.start.left + dx, top: drag.start.top + dy }));
    }, { signal });
    function finishDrag(event: PointerEvent) {
        if (!drag || event.pointerId !== drag.pointer) return;
        const { moved } = drag;
        drag = undefined;
        delete pill.dataset.dragging;
        if (moved) {
            commitPosition(pill.getBoundingClientRect());
            suppressNextClick = true;
            // 浏览器可在 pointerup 与原生 click 之间运行微任务。用指针编号识别同一次手势。
            draggedPointer = event.pointerId;
            queueMicrotask(() => { suppressNextClick = false; });
        } else arrange();
    }
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
        pill.addEventListener(type, finishDrag, { signal });
    }
    pill.addEventListener('click', event => {
        const fromDrag = event.isTrusted ? 'pointerId' in event && event.pointerId === draggedPointer : suppressNextClick;
        if (!fromDrag) return;
        suppressNextClick = false;
        draggedPointer = undefined;
        event.preventDefault();
        event.stopImmediatePropagation();
    }, { signal, capture: true });
    function resetPosition() {
        manual = null;
        clearSwitchPosition(storage);
        arrange();
    }
    const directions = new Map([
        ['ArrowLeft', [-8, 0]], ['ArrowRight', [8, 0]], ['ArrowUp', [0, -8]], ['ArrowDown', [0, 8]]
    ]);
    function nudgePosition(event: KeyboardEvent) {
        const step = directions.get(event.key);
        if (!step) return;
        event.preventDefault();
        const { left, top } = pill.getBoundingClientRect();
        commitPosition({ left: left + step[0], top: top + step[1] });
    }
    grip.addEventListener('dblclick', resetPosition, { signal });
    for (const handle of [compactBtn, grip]) {
        handle.addEventListener('keydown', nudgePosition, { signal });
    }

    function setBranchCount(raw: unknown) {
        if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return;
        branchCount = Math.floor(raw);
        countBadge.textContent = String(branchCount);
        countBadge.hidden = branchCount === 0;
        scheduleLayout();
    }
    async function fetchBranchCount() {
        if (countFetching) return;
        countFetching = true;
        try {
            const response = await window.fetch('branch-lens/api/repo/tree', {
                headers: { 'x-branch-lens-passive': '1' },
                signal
            });
            if (!response?.ok || response.status === 204 || (response.status !== undefined && response.status !== 200)) return;
            const data = await response.json();
            if (!signal.aborted && branchCount === null) {
                setBranchCount(Array.isArray(data?.branches) ? data.branches.length : 0);
            }
        } catch { /* 分支数拉取失败时保持角标隐藏 */ }
        finally { countFetching = false; }
    }
    function renderStyle() {
        pill.dataset.style = switchStyle;
        compactBtn.hidden = switchStyle !== 'compact-badge';
        segmented.hidden = !compactBtn.hidden;
        if (!segmented.hidden && branchCount === null) void fetchBranchCount();
    }
    function focusTrigger() {
        (compactBtn.hidden ? (overlay.hidden ? dialog : workbench) : compactBtn).focus({ preventScroll: true });
    }
    function setStyle(next: SwitchStyle, { broadcast = false } = {}) {
        const changed = next !== switchStyle;
        const restoreFocus = menu.contains(document.activeElement) ||
            (changed && pill.contains(document.activeElement));
        closeMenu();
        switchStyle = next;
        writeSwitchStyle(storage, next);
        if (changed) renderStyle();
        arrange();
        scheduleLayout();
        if (restoreFocus) focusTrigger();
        if (broadcast) {
            frame?.contentWindow?.postMessage({
                source: 'branch-lens-dsh', type: 'bl:switch-style', style: next
            }, window.location.origin);
        }
    }

    const root = document.documentElement;
    function notifyHostResize() {
        dispatchingResize = true;
        try {
            window.dispatchEvent(new Event('resize'));
        } finally {
            dispatchingResize = false;
        }
    }
    function setHostSplit(widthPx?: number, { notify = true } = {}) {
        let changed = false;
        if (widthPx === undefined) {
            if (root.hasAttribute(splitAttribute) || root.style.getPropertyValue(splitWidthProperty)) {
                root.removeAttribute(splitAttribute);
                root.style.removeProperty(splitWidthProperty);
                changed = true;
            }
        } else {
            const width = `${widthPx}px`;
            if (root.getAttribute(splitAttribute) !== 'true' || root.style.getPropertyValue(splitWidthProperty) !== width) {
                root.style.setProperty(splitWidthProperty, width);
                root.setAttribute(splitAttribute, 'true');
                changed = true;
            }
        }
        if (changed && notify) notifyHostResize();
        return changed;
    }
    function syncFrameLayout() {
        if (!overlay.hidden) frame?.contentWindow?.postMessage({
            source: 'branch-lens-dsh', type: 'bl:layout-mode', mode: overlay.dataset.layout
        }, window.location.origin);
    }
    function renderLayout({ notifyResize = true } = {}) {
        if (pillLayout.hidden !== overlay.hidden) pillLayout.hidden = overlay.hidden;
        const viewportWidth = window.innerWidth;
        const split = computeSplitWidth(viewportWidth, splitRatio);
        const showSplit = !overlay.hidden && layoutMode === 'split' && split.effectiveMode === 'split';
        if (!showSplit) finishSplitDrag(false);
        if (overlay.hidden) {
            delete overlay.dataset.layout;
            setHostSplit(undefined, { notify: notifyResize });
            return;
        }
        const mode = showSplit ? 'split' : 'fullscreen';
        const changed = overlay.dataset.layout !== mode;
        if (changed) {
            overlay.dataset.layout = mode;
            pillLayout.setAttribute('aria-pressed', String(!showSplit));
            pillLayout.textContent = showSplit ? '⤢ 全屏' : '◧ 显示对话';
            pillLayout.title = showSplit ? '收起左侧对话，全屏展开枝镜' : '恢复左右分屏，在左侧保留 DSH 对话框';
        }
        if (showSplit) {
            splitter.setAttribute('aria-valuemin', '460');
            splitter.setAttribute('aria-valuemax', String(computeSplitWidth(viewportWidth, 1).widthPx));
            splitter.setAttribute('aria-valuenow', String(split.widthPx));
            splitter.setAttribute('aria-valuetext', `枝镜宽 ${split.widthPx} 像素，对话宽 ${split.leftChatPx} 像素`);
        }
        const widthChanged = setHostSplit(showSplit ? split.widthPx : undefined, { notify: notifyResize });
        if (showSplit && widthChanged && !manual) arrange();
        if (changed) syncFrameLayout();
    }
    function setLayoutMode(mode: WorkbenchLayoutMode) {
        layoutMode = mode;
        writeLayoutMode(storage, mode);
        renderLayout();
        arrange();
    }
    pillLayout.addEventListener('click', () => {
        setLayoutMode(overlay.dataset.layout === 'split' ? 'fullscreen' : 'split');
    }, { signal });
    function setSplitWidth(width: number, { notifyResize = true } = {}) {
        const viewportWidth = window.innerWidth;
        splitRatio = computeSplitWidth(viewportWidth, width / viewportWidth).widthPx / viewportWidth;
        renderLayout({ notifyResize });
    }
    function cancelSplitDragFrame() {
        if (splitDragFrame) {
            window.cancelAnimationFrame(splitDragFrame);
            splitDragFrame = 0;
        }
        pendingSplitWidth = undefined;
    }
    function finishSplitDrag(save: boolean) {
        if (!splitDrag) return;
        const { pointer, startRatio } = splitDrag;
        cancelSplitDragFrame();
        splitDrag = undefined;
        delete overlay.dataset.resizing;
        window.removeEventListener('pointermove', moveSplitDrag, true);
        window.removeEventListener('pointerup', endSplitDrag, true);
        window.removeEventListener('pointercancel', endSplitDrag, true);
        if (splitter.hasPointerCapture(pointer)) splitter.releasePointerCapture(pointer);
        if (save) writeSplitRatio(storage, splitRatio);
        else splitRatio = startRatio;
    }
    function flushSplitDrag() {
        splitDragFrame = 0;
        if (!splitDrag || pendingSplitWidth === undefined) return;
        const width = pendingSplitWidth;
        pendingSplitWidth = undefined;
        splitDrag.previewed = true;
        setSplitWidth(width, { notifyResize: false });
    }
    function moveSplitDrag(event: PointerEvent) {
        if (splitDrag?.pointer !== event.pointerId) return;
        pendingSplitWidth = splitDrag.startWidth - (event.clientX - splitDrag.x);
        if (!splitDragFrame) {
            splitDragFrame = window.requestAnimationFrame(flushSplitDrag);
        }
    }
    function endSplitDrag(event: PointerEvent) {
        if (splitDrag?.pointer !== event.pointerId) return;
        const dragInfo = splitDrag;
        const save = event.type === 'pointerup';
        if (save) {
            const finalWidth = dragInfo.startWidth - (event.clientX - dragInfo.x);
            cancelSplitDragFrame();
            setSplitWidth(finalWidth, { notifyResize: false });
        }
        finishSplitDrag(save);
        renderLayout({ notifyResize: false });
        const finalWidthPx = overlay.dataset.layout === 'split'
            ? computeSplitWidth(window.innerWidth, splitRatio).widthPx
            : undefined;
        if (finalWidthPx !== dragInfo.startWidth || dragInfo.previewed) {
            notifyHostResize();
        }
    }
    splitter.addEventListener('pointerdown', event => {
        if (event.button !== 0 || splitDrag || overlay.dataset.layout !== 'split') return;
        splitDrag = {
            pointer: event.pointerId, x: event.clientX, startRatio: splitRatio,
            startWidth: computeSplitWidth(window.innerWidth, splitRatio).widthPx,
            previewed: false
        };
        splitter.setPointerCapture(event.pointerId);
        overlay.dataset.resizing = 'true';
        window.addEventListener('pointermove', moveSplitDrag, { capture: true, signal });
        window.addEventListener('pointerup', endSplitDrag, { capture: true, signal });
        window.addEventListener('pointercancel', endSplitDrag, { capture: true, signal });
    }, { signal });
    function resetSplitRatio() {
        splitRatio = DEFAULT_SPLIT_RATIO;
        clearSplitRatio(storage);
        renderLayout();
    }
    splitter.addEventListener('dblclick', resetSplitRatio, { signal });
    splitter.addEventListener('keydown', event => {
        if (event.key === 'Home') resetSplitRatio();
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            const viewportWidth = window.innerWidth;
            const step = event.key === 'ArrowLeft' ? 0.03 : -0.03;
            setSplitWidth(computeSplitWidth(viewportWidth, splitRatio).widthPx + viewportWidth * step);
            writeSplitRatio(storage, splitRatio);
        } else return;
        event.preventDefault();
    }, { signal });

    function positionMenu() {
        const anchor = pill.getBoundingClientRect();
        const size = menu.getBoundingClientRect();
        const bounds = viewport();
        const below = anchor.bottom + 6;
        const position = clampSwitchPosition({
            left: anchor.left, top: below + size.height <= bounds.height - 8 ? below : anchor.top - size.height - 6
        }, bounds, size);
        menu.style.left = `${position.left}px`;
        menu.style.top = `${position.top}px`;
    }
    function closeMenu() { menu.remove(); }
    pill.addEventListener('contextmenu', event => {
        event.preventDefault();
        compactOption.setAttribute('aria-checked', String(switchStyle === 'compact-badge'));
        recessedOption.setAttribute('aria-checked', String(switchStyle === 'recessed-segmented'));
        splitOption.setAttribute('aria-checked', String(layoutMode === 'split'));
        fullscreenOption.setAttribute('aria-checked', String(layoutMode === 'fullscreen'));
        host.append(menu);
        positionMenu();
        (switchStyle === 'compact-badge' ? compactOption : recessedOption).focus({ preventScroll: true });
    }, { signal });
    compactOption.addEventListener('click', () => setStyle('compact-badge', { broadcast: true }), { signal });
    recessedOption.addEventListener('click', () => setStyle('recessed-segmented', { broadcast: true }), { signal });
    for (const [option, mode] of [[splitOption, 'split'], [fullscreenOption, 'fullscreen']] as const) {
        option.addEventListener('click', () => {
            closeMenu();
            setLayoutMode(mode);
            focusTrigger();
        }, { signal });
    }
    resetOption.addEventListener('click', () => {
        closeMenu();
        resetPosition();
        focusTrigger();
    }, { signal });
    menu.addEventListener('keydown', event => {
        const index = menuItems.indexOf(document.activeElement as HTMLButtonElement);
        const last = menuItems.length - 1;
        let next: number;
        switch (event.key) {
            case 'ArrowDown': next = (index + 1) % menuItems.length; break;
            case 'ArrowUp': next = index <= 0 ? last : index - 1; break;
            case 'Home': next = 0; break;
            case 'End': next = last; break;
            default: return;
        }
        event.preventDefault();
        menuItems[next].focus({ preventScroll: true });
    }, { signal });
    for (const type of ['pointerdown', 'click'] as const) {
        document.addEventListener(type, event => {
            if (menu.isConnected && !menu.contains(event.target as Node)) closeMenu();
        }, { signal, capture: true });
    }
    window.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !menu.isConnected) return;
        event.preventDefault();
        closeMenu();
        focusTrigger();
    }, { signal });
    window.addEventListener('blur', closeMenu, { signal });

    let dismissingSynapse = false;
    let desiredContext: string | undefined;
    let syncedContext: (DshActiveContext & { isGitRepo?: boolean; hasGitCommits?: boolean }) | undefined;
    let revision = 0;
    let syncing = Promise.resolve();
    function syncFrameContext() {
        if (!overlay.hidden && syncedContext) frame?.contentWindow?.postMessage({
            source: 'branch-lens-dsh', type: 'bl:dsh-context', context: syncedContext
        }, window.location.origin);
    }
    function syncWorkspace(force = false) {
        if (overlay.hidden) return;
        const context = extractActiveDshContext(ctx.sessions.list.getSnapshot(), ctx.workspaces.list.getSnapshot());
        const signature = JSON.stringify(context);
        if (signature === desiredContext && !force) return;
        if (signature !== desiredContext) syncedContext = undefined;
        desiredContext = signature;
        const current = ++revision;
        if (signature === '{}') return;
        // 先完成正在处理的切换，只提交最新工作区，避免前一个请求覆盖后一个。
        syncing = syncing.then(async () => {
            if (signal.aborted || current !== revision || overlay.hidden) return;
            try {
                const response = await window.fetch('branch-lens/dsh/sync-repo', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: signature, signal
                });
                if (!response.ok) return;
                const result = await response.json();
                if (!result.ok || signal.aborted || current !== revision) return;
                syncedContext = {
                    ...context,
                    ...(typeof result.isGitRepo === 'boolean' && { isGitRepo: result.isGitRepo }),
                    ...(typeof result.hasGitCommits === 'boolean' && { hasGitCommits: result.hasGitCommits })
                };
                syncFrameContext();
            } catch { /* 自动同步保持静默 */ }
        });
    }
    function readHostTheme(): 'dark' | 'light' {
        return document.body?.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light';
    }
    let lastHostTheme = readHostTheme();
    function syncHostTheme(targetFrame = frame) {
        const mode = readHostTheme();
        lastHostTheme = mode;
        targetFrame?.contentWindow?.postMessage({
            source: 'branch-lens-dsh', type: 'bl:host-theme', mode
        }, window.location.origin);
    }
    function setView(open: boolean) {
        overlay.hidden = !open;
        pill.dataset.active = open ? 'branch-lens' : 'chat';
        compactBtn.setAttribute('aria-pressed', String(open));
        compactLabel.textContent = open ? '← 返回对话' : '打开枝镜';
        dialog.setAttribute('aria-pressed', String(!open));
        workbench.setAttribute('aria-pressed', String(open));
        renderLayout();
        scheduleLayout();
        if (!open) return;
        if (!frame) {
            frame = document.createElement('iframe');
            frame.title = '枝镜 · BranchLens';
            frame.src = 'branch-lens/?host=harness-page';
            frame.addEventListener('load', () => {
                bindFrameShortcut(frame);
                syncHostTheme(frame);
                syncFrameLayout();
                syncFrameContext();
            }, { signal });
            overlay.append(frame);
            syncHostTheme(frame);
        }
        syncWorkspace(true);
    }
    function dismissSynapse() {
        dismissingSynapse = true;
        try {
            document.querySelector<HTMLButtonElement>(`${synapseSwitch} [data-view="dialog"]`)?.click();
        } finally {
            dismissingSynapse = false;
        }
    }
    function openWorkbench() {
        const synapse = document.querySelector(visibleSynapseOverlay);
        const focusedInSynapse = synapse?.contains(document.activeElement);
        if (synapse) dismissSynapse();
        setView(true);
        if (focusedInSynapse) focusTrigger();
    }
    function showDialog() {
        setView(false);
        if (document.querySelector(visibleSynapseOverlay)) dismissSynapse();
    }
    function bindFrameShortcut(iframe: HTMLIFrameElement | null | undefined) {
        iframe?.contentDocument?.defaultView?.addEventListener('keydown', onShortcut, { signal, capture: true });
    }
    function onShortcut(event: KeyboardEvent) {
        if (event.defaultPrevented || event.isComposing || event.repeat || event.ctrlKey || event.metaKey ||
            !event.altKey || !event.shiftKey || event.code !== 'KeyB') return;
        event.preventDefault();
        event.stopPropagation();
        toggleWorkbench();
    }

    function toggleWorkbench() {
        if (overlay.hidden) openWorkbench();
        else showDialog();
    }

    const unsubscribeSessions = ctx.sessions.list.subscribe(() => syncWorkspace());
    const unsubscribeWorkspaces = ctx.workspaces.list.subscribe(() => syncWorkspace());
    compactBtn.addEventListener('click', toggleWorkbench, { signal });
    dialog.addEventListener('click', showDialog, { signal });
    workbench.addEventListener('click', openWorkbench, { signal });
    window.addEventListener('keydown', onShortcut, { signal, capture: true });
    window.addEventListener('resize', () => {
        if (dispatchingResize) return;
        renderLayout();
        scheduleLayout();
    }, { signal });
    window.addEventListener('message', event => {
        if (event.origin !== window.location.origin || event.data?.source !== 'branch-lens-web') return;
        if (frame && event.source && event.source !== frame.contentWindow && event.source !== window) return;
        if (event.data.type === 'bl:switch-style' && isSwitchStyle(event.data.style)) setStyle(event.data.style);
        if (event.data.type === 'bl:branch-count') setBranchCount(event.data.count);
    }, { signal });
    const isSplitOpen = () => !overlay.hidden && overlay.dataset.layout === 'split';
    document.addEventListener('click', event => {
        const target = event.target as Element | null;
        if (!dismissingSynapse && !overlay.hidden && target?.closest?.(synapseSwitch)) {
            setView(false);
            return;
        }
        if (!isSplitOpen()) return;
        const button = target?.closest?.('button, [role="button"]') as HTMLElement | null;
        if (!button) return;
        const sidebarState = readDshRightSidebarToggleState(button, overlay.getBoundingClientRect().left);
        if (sidebarState === 'collapsed') {
            event.preventDefault();
            event.stopImmediatePropagation();
            event.stopPropagation();
            setLayoutMode('fullscreen');
        } else if (sidebarState === 'expanded') {
            // 等宿主的原生点击处理完毕，再在下一帧切换布局。
            window.requestAnimationFrame(() => {
                if (!signal.aborted && isSplitOpen()) setLayoutMode('fullscreen');
            });
        }
    }, { signal, capture: true });
    // Synapse 打开地图后会把键盘焦点移进同源 iframe。
    document.addEventListener('load', ({ target }) => {
        if (target instanceof HTMLIFrameElement && target.closest(synapseOverlay)) bindFrameShortcut(target);
    }, { signal, capture: true });
    bindFrameShortcut(document.querySelector<HTMLIFrameElement>(`${synapseOverlay} iframe`));
    window.addEventListener('message', event => {
        if (event.origin !== window.location.origin || event.data?.source !== 'dsh-synapse' ||
            event.data.type !== 'synapse:map-ready') return;
        const closedFrame = document.querySelector<HTMLIFrameElement>(`${synapseOverlay}[hidden] iframe`);
        if (!closedFrame || event.source !== closedFrame.contentWindow) return;
        // 地图打开时会立即移除 hidden。关闭后迟到的就绪回执会被 0.5.11 当成重新展开。
        event.stopImmediatePropagation();
        dismissSynapse();
    }, { signal, capture: true });

    const synapseHostSelector = '.dsh-synapse-host, .dsh-synapse-switch, .dsh-synapse-overlay';
    let observedSynapseSwitch: Element | null = null;
    let observedSynapseOverlay: Element | null = null;
    let synapseScanTimer = 0;

    const synapseNodeObserver = new MutationObserver(records => {
        if (!overlay.hidden && observedSynapseOverlay && !observedSynapseOverlay.hasAttribute('hidden')) {
            setView(false);
        }
        if (records.some(record => record.target === observedSynapseSwitch)) {
            scheduleLayout();
        }
    });

    function rebindSynapseNodeObserver() {
        synapseNodeObserver.disconnect();
        if (observedSynapseSwitch?.isConnected) {
            synapseNodeObserver.observe(observedSynapseSwitch, {
                attributes: true,
                attributeFilter: ['class', 'style', 'hidden']
            });
        }
        if (observedSynapseOverlay?.isConnected) {
            synapseNodeObserver.observe(observedSynapseOverlay, {
                attributes: true,
                attributeFilter: ['hidden']
            });
        }
    }

    function syncSynapseObservers(relayout = true) {
        if (signal.aborted) return;
        const nextSwitch = document.querySelector(synapseSwitch);
        const nextOverlay = document.querySelector(synapseOverlay);
        const switchChanged = nextSwitch !== observedSynapseSwitch;
        const overlayChanged = nextOverlay !== observedSynapseOverlay;
        if (switchChanged || overlayChanged) {
            observedSynapseSwitch = nextSwitch;
            observedSynapseOverlay = nextOverlay;
            rebindSynapseNodeObserver();
            if (overlayChanged && nextOverlay) {
                bindFrameShortcut(nextOverlay.querySelector<HTMLIFrameElement>('iframe'));
            }
            if (relayout && switchChanged) {
                scheduleLayout();
            }
        }
        if (!overlay.hidden && nextOverlay && !nextOverlay.hasAttribute('hidden')) {
            setView(false);
        }
    }

    function scheduleSynapseScan() {
        if (synapseScanTimer || signal.aborted) return;
        synapseScanTimer = window.setTimeout(() => {
            synapseScanTimer = 0;
            syncSynapseObservers(true);
        }, 150);
    }

    // 宿主深浅色变化：仅监听 document.body 的 data-ds-dark-theme 属性（subtree: false）
    const themeObserver = new MutationObserver(() => {
        const nextTheme = readHostTheme();
        if (nextTheme !== lastHostTheme) syncHostTheme();
    });
    themeObserver.observe(document.body, {
        attributes: true,
        attributeFilter: ['data-ds-dark-theme'],
        subtree: false
    });

    // 全屏状态变化：仅监听 document.documentElement 的 data-fullscreen 属性（subtree: false）
    const fullscreenObserver = new MutationObserver(() => {
        scheduleLayout();
    });
    fullscreenObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-fullscreen'],
        subtree: false
    });

    // Synapse 存在性探测：仅监听 childList，不监听全树 class/style/hidden；
    // body 直系 Synapse 节点即时绑定，其余子树（含挂在 #root 内）150ms 合帧检测
    const isDirectSynapseNode = (node: Node) =>
        node instanceof Element && node.matches(synapseHostSelector);
    const domObserver = new MutationObserver(records => {
        const switchConnected = observedSynapseSwitch?.isConnected ?? false;
        const overlayConnected = observedSynapseOverlay?.isConnected ?? false;
        if (switchConnected && overlayConnected) return;

        let immediateBodySynapse =
            (observedSynapseSwitch !== null && !switchConnected) ||
            (observedSynapseOverlay !== null && !overlayConnected);
        let hasSubtreeChildChange = false;

        if (!immediateBodySynapse) {
            for (const record of records) {
                if (record.target === host || host.contains(record.target)) continue;
                if (record.target === document.body) {
                    for (const node of record.addedNodes) {
                        if (node === host || node === menu) continue;
                        if (isDirectSynapseNode(node)) {
                            immediateBodySynapse = true;
                            break;
                        }
                        hasSubtreeChildChange = true;
                    }
                    if (!immediateBodySynapse) {
                        for (const node of record.removedNodes) {
                            if (node === host || node === menu) continue;
                            if (isDirectSynapseNode(node)) {
                                immediateBodySynapse = true;
                                break;
                            }
                            hasSubtreeChildChange = true;
                        }
                    }
                } else {
                    hasSubtreeChildChange = true;
                }
                if (immediateBodySynapse) break;
            }
        }

        if (immediateBodySynapse) {
            if (synapseScanTimer) {
                window.clearTimeout(synapseScanTimer);
                synapseScanTimer = 0;
            }
            syncSynapseObservers(true);
            return;
        }
        if (hasSubtreeChildChange) {
            scheduleSynapseScan();
        }
    });
    domObserver.observe(document.body, { childList: true, subtree: true });
    syncSynapseObservers(false);

    renderStyle();
    arrange();
    const convergeLater = window.setTimeout(() => convergeMount(host, pill, style, menu), 500);
    function dispose() {
        if (signal.aborted) return;
        lifetime.abort();
        themeObserver.disconnect();
        fullscreenObserver.disconnect();
        synapseNodeObserver.disconnect();
        domObserver.disconnect();
        window.clearTimeout(synapseScanTimer);
        synapseScanTimer = 0;
        finishSplitDrag(false);
        setHostSplit();
        window.clearTimeout(convergeLater);
        window.cancelAnimationFrame(layoutFrame);
        closeMenu();
        unsubscribeSessions();
        unsubscribeWorkspaces();
        host.remove();
        style.remove();
    }
    host.addEventListener(disposeEvent, dispose, { signal });
    return dispose;
}
