import {
    clampSwitchPosition, clearSwitchPosition, computeAvoidancePosition, extractActiveWorkspacePath,
    formatShortcutHint, isSwitchStyle, readSwitchPosition, readSwitchStyle, writeSwitchPosition, writeSwitchStyle,
    type Position, type SessionsSnapshot, type SwitchStyle, type WorkspacesSnapshot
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
const branchSvg = '<svg class="bl-dsh-branch-svg" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="4" cy="4" r="1.6"/><circle cx="12" cy="4" r="1.6"/><circle cx="4" cy="12" r="1.6"/><path d="M4 5.6v4.8M12 5.6c0 3-4 2.2-8 4.8"/></svg>';
const styleText = `
    .bl-dsh-switch {
        position:fixed; z-index:205;
        top:calc(var(--dsh-frame-chrome-top,var(--dsh-frame-top-clearance,0px)) + 12px);
        left:50%; transform:translateX(-50%); -webkit-app-region:no-drag;
        user-select:none;
    }
    .bl-dsh-switch button, .bl-dsh-menu button {
        box-sizing:border-box; font:600 12px system-ui,-apple-system,sans-serif;
        white-space:nowrap; cursor:pointer; -webkit-app-region:no-drag;
    }
    .bl-dsh-switch button:focus-visible, .bl-dsh-menu button:focus-visible {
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
        display:grid; place-items:center; width:20px; height:20px; border-radius:999px;
        background:rgba(37,99,235,.10); color:#2563eb;
    }
    .bl-dsh-compact-kbd {
        font:500 10px/1.2 ui-monospace,monospace; opacity:.55;
        padding:1px 5px; border-radius:999px; border:1px solid currentColor;
    }
    .bl-dsh-switch[data-active="branch-lens"] .bl-dsh-compact-btn {
        background:#0f172a; border-color:#1e293b; color:#f8fafc; box-shadow:0 4px 14px rgba(15,23,42,.28);
    }
    .bl-dsh-switch[data-active="branch-lens"] .bl-dsh-compact-icon {
        background:rgba(255,255,255,.14); color:#93c5fd;
    }
    .bl-dsh-switch:not([data-dragging]) .bl-dsh-compact-btn:hover {
        transform:translateY(-1px); box-shadow:0 6px 16px rgba(37,99,235,.18);
    }
    body[data-ds-dark-theme] .bl-dsh-compact-btn {
        background:rgba(30,41,59,.92); border-color:rgba(96,165,250,.32); color:#e2e8f0;
        box-shadow:0 4px 14px rgba(0,0,0,.36);
    }
    body[data-ds-dark-theme] .bl-dsh-compact-icon { background:rgba(96,165,250,.18); color:#93c5fd; }
    body[data-ds-dark-theme] .bl-dsh-switch[data-active="branch-lens"] .bl-dsh-compact-btn {
        background:#e2e8f0; border-color:#f8fafc; color:#0f172a; box-shadow:0 4px 14px rgba(0,0,0,.36);
    }
    body[data-ds-dark-theme] .bl-dsh-switch[data-active="branch-lens"] .bl-dsh-compact-icon {
        background:rgba(15,23,42,.12); color:#2563eb;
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
        inset:var(--dsh-frame-chrome-top,var(--dsh-frame-top-clearance,0px)) 0 0;
        background:#f5f7fa; -webkit-app-region:no-drag;
    }
    .bl-dsh-overlay[hidden] { display:none; }
    .bl-dsh-overlay iframe { display:block; width:100%; height:100%; border:0; -webkit-app-region:no-drag; }
    body[data-ds-dark-theme] .bl-dsh-overlay { background:#111827; }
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
        </div>
        <div class="bl-dsh-menu" role="menu" aria-label="枝镜切换入口设置">
            <button type="button" role="menuitemradio" tabindex="-1" data-style-option="compact-badge" aria-checked="false"><span data-check aria-hidden="true">✓</span>极简单键</button>
            <button type="button" role="menuitemradio" tabindex="-1" data-style-option="recessed-segmented" aria-checked="false"><span data-check aria-hidden="true">✓</span>内凹白键（含分支角标）</button>
            <div role="separator"></div>
            <button type="button" role="menuitem" tabindex="-1" data-action="reset-position">复位位置</button>
        </div>
        <section class="bl-dsh-overlay" aria-label="枝镜工作台" hidden></section>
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
    const menu = host.querySelector<HTMLElement>('.bl-dsh-menu')!;
    const menuItems = [...menu.querySelectorAll<HTMLButtonElement>('button')];
    const [compactOption, recessedOption, resetOption] = menuItems;
    menu.remove();
    document.head.append(style);
    document.body.append(host);

    const storage = window.localStorage;
    let switchStyle = readSwitchStyle(storage);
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
        if (manual) {
            place(clamp(manual));
            return;
        }
        place(null);
        const base = pill.getBoundingClientRect();
        const other = document.querySelector(synapseSwitch)?.getBoundingClientRect();
        const bounds = viewport();
        const position = computeAvoidancePosition(base, other?.width && other.height ? other : null, bounds)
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
        place(manual);
        writeSwitchPosition(storage, manual);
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
            const response = await window.fetch('branch-lens/api/repo/tree', { signal });
            if (!response?.ok) return;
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
        host.append(menu);
        positionMenu();
        (switchStyle === 'compact-badge' ? compactOption : recessedOption).focus({ preventScroll: true });
    }, { signal });
    compactOption.addEventListener('click', () => setStyle('compact-badge', { broadcast: true }), { signal });
    recessedOption.addEventListener('click', () => setStyle('recessed-segmented', { broadcast: true }), { signal });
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
    let desiredPath: string | undefined;
    let revision = 0;
    let syncing = Promise.resolve();
    function syncWorkspace(force = false) {
        if (overlay.hidden) return;
        const repoPath = extractActiveWorkspacePath(ctx.sessions.list.getSnapshot(), ctx.workspaces.list.getSnapshot());
        if (!force && repoPath === desiredPath) return;
        desiredPath = repoPath;
        const current = ++revision;
        if (!repoPath) return;
        // 先完成正在处理的切换，只提交最新工作区，避免前一个请求覆盖后一个。
        syncing = syncing.then(async () => {
            if (signal.aborted || current !== revision || overlay.hidden) return;
            try {
                await window.fetch('branch-lens/dsh/sync-repo', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ repoPath }), signal
                });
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
        scheduleLayout();
        if (!open) return;
        if (!frame) {
            frame = document.createElement('iframe');
            frame.title = '枝镜 · BranchLens';
            frame.src = 'branch-lens/?host=harness-page';
            frame.addEventListener('load', () => {
                bindFrameShortcut(frame);
                syncHostTheme(frame);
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
    window.addEventListener('resize', scheduleLayout, { signal });
    window.addEventListener('message', event => {
        if (event.origin !== window.location.origin || event.data?.source !== 'branch-lens-web') return;
        if (frame && event.source && event.source !== frame.contentWindow && event.source !== window) return;
        if (event.data.type === 'bl:switch-style' && isSwitchStyle(event.data.style)) setStyle(event.data.style);
        if (event.data.type === 'bl:branch-count') setBranchCount(event.data.count);
    }, { signal });
    document.addEventListener('click', event => {
        if (!dismissingSynapse && !overlay.hidden && (event.target as Element).closest?.(synapseSwitch)) setView(false);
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

    const observer = new MutationObserver(records => {
        if (!overlay.hidden && document.querySelector(visibleSynapseOverlay)) setView(false);
        if (records.some(record => record.type === 'attributes' &&
            record.target === document.body && record.attributeName === 'data-ds-dark-theme')) {
            const nextTheme = readHostTheme();
            if (nextTheme !== lastHostTheme) syncHostTheme();
        }
        const isSynapse = (node: Node) => node instanceof Element &&
            (node.matches(synapseSwitch) || node.querySelector(synapseSwitch) !== null);
        if (records.some(record => record.type === 'childList'
            ? [...record.addedNodes, ...record.removedNodes].some(isSynapse)
            : record.target === document.documentElement || (record.target as Element).matches(synapseSwitch))) {
            scheduleLayout();
        }
    });
    observer.observe(document.documentElement, {
        subtree: true, childList: true, attributes: true,
        attributeFilter: ['class', 'style', 'hidden', 'data-fullscreen', 'data-ds-dark-theme']
    });
    renderStyle();
    arrange();
    const convergeLater = window.setTimeout(() => convergeMount(host, pill, style, menu), 500);
    function dispose() {
        if (signal.aborted) return;
        lifetime.abort();
        observer.disconnect();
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
