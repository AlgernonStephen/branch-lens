import {
    clampSwitchPosition, clearSwitchPosition, computeAvoidancePosition, extractActiveWorkspacePath,
    readSwitchPosition, writeSwitchPosition, type Position, type SessionsSnapshot, type WorkspacesSnapshot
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
const styleText = `
    .bl-dsh-switch {
        position:fixed; z-index:205;
        top:calc(var(--dsh-frame-chrome-top,var(--dsh-frame-top-clearance,0px)) + 12px);
        left:50%; transform:translateX(-50%); display:flex; align-items:center; gap:2px;
        border:1px solid #d1d5db; border-radius:999px; padding:3px;
        background:rgba(255,255,255,.94); backdrop-filter:blur(10px);
        box-shadow:0 2px 8px rgba(17,24,39,.12); color:#4b5563;
        -webkit-app-region:no-drag;
    }
    .bl-dsh-switch button {
        border:0; border-radius:999px; background:transparent; height:28px; padding:0 10px;
        font:600 12px system-ui,sans-serif; color:inherit; white-space:nowrap; cursor:pointer;
        -webkit-app-region:no-drag;
    }
    .bl-dsh-switch button:hover { background:#f3f4f6; }
    .bl-dsh-switch button[aria-pressed="true"] { background:#1f2937; color:#fff; }
    .bl-dsh-switch button:focus-visible { outline:2px solid #697586; outline-offset:2px; }
    .bl-dsh-switch .bl-dsh-grip { padding:0 4px; cursor:grab; touch-action:none; }
    .bl-dsh-switch[data-dragging] .bl-dsh-grip { cursor:grabbing; }
    .bl-dsh-overlay {
        position:fixed; z-index:105;
        inset:var(--dsh-frame-chrome-top,var(--dsh-frame-top-clearance,0px)) 0 0;
        background:#f5f7fa; -webkit-app-region:no-drag;
    }
    .bl-dsh-overlay[hidden] { display:none; }
    .bl-dsh-overlay iframe { display:block; width:100%; height:100%; border:0; -webkit-app-region:no-drag; }
    body[data-ds-dark-theme] .bl-dsh-switch { background:rgba(31,41,55,.95); border-color:#4b5563; color:#e5e7eb; }
    body[data-ds-dark-theme] .bl-dsh-switch button:hover { background:#374151; }
    body[data-ds-dark-theme] .bl-dsh-switch button[aria-pressed="true"] { background:#e5e7eb; color:#111827; }
    body[data-ds-dark-theme] .bl-dsh-overlay { background:#111827; }
    html[data-fullscreen] .bl-dsh-switch { top:12px; }
    html[data-fullscreen] .bl-dsh-overlay { top:0; }
`;

function convergeMount(host?: HTMLElement, pill?: HTMLElement, style?: HTMLStyleElement) {
    for (const stale of document.querySelectorAll('.bl-dsh-host, .bl-dsh-switch, style[data-bl-dsh-style]')) {
        if (stale === host || stale === pill || stale === style) continue;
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
    const host = document.createElement('div');
    host.className = 'bl-dsh-host';
    host.innerHTML = `
        <div class="bl-dsh-switch" role="group" aria-label="枝镜视图切换">
            <button class="bl-dsh-grip" type="button" aria-label="移动切换入口" title="拖动位置（双击复位，方向键微调）">⋮⋮</button>
            <button type="button" data-view="dialog" aria-pressed="true">对话</button>
            <button type="button" data-view="branch-lens" aria-pressed="false">枝镜</button>
        </div>
        <section class="bl-dsh-overlay" aria-label="枝镜工作台" hidden></section>
    `;
    const pill = host.querySelector<HTMLElement>('.bl-dsh-switch')!;
    pill.dataset.mountedAt = String(Date.now());
    const grip = host.querySelector<HTMLButtonElement>('.bl-dsh-grip')!;
    const dialog = host.querySelector<HTMLButtonElement>('[data-view="dialog"]')!;
    const workbench = host.querySelector<HTMLButtonElement>('[data-view="branch-lens"]')!;
    const overlay = host.querySelector<HTMLElement>('.bl-dsh-overlay')!;
    document.head.append(style);
    document.body.append(host);

    const storage = window.localStorage;
    let manual = readSwitchPosition(storage);
    let drag: { pointer: number; x: number; y: number; start: Position; moved: boolean } | undefined;
    let layoutFrame = 0;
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
        const other = document.querySelector(synapseSwitch)?.getBoundingClientRect();
        if (other?.width && other.height) {
            place(computeAvoidancePosition(pill.getBoundingClientRect(), other, viewport()));
        }
    }
    function scheduleLayout() {
        if (!layoutFrame) layoutFrame = window.requestAnimationFrame(() => {
            layoutFrame = 0;
            arrange();
        });
    }
    function commitPosition(position: Position) {
        manual = clamp(position);
        place(manual);
        writeSwitchPosition(storage, manual);
    }

    grip.addEventListener('pointerdown', event => {
        if (event.button !== 0 || drag) return;
        drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY,
            start: pill.getBoundingClientRect(), moved: false };
        grip.setPointerCapture(event.pointerId);
        pill.dataset.dragging = '';
    }, { signal });
    grip.addEventListener('pointermove', event => {
        if (!drag || event.pointerId !== drag.pointer) return;
        const dx = event.clientX - drag.x;
        const dy = event.clientY - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) < 3) return;
        drag.moved = true;
        place(clamp({ left: drag.start.left + dx, top: drag.start.top + dy }));
    }, { signal });
    function finishDrag(event: PointerEvent) {
        if (!drag || event.pointerId !== drag.pointer) return;
        const { moved } = drag;
        drag = undefined;
        delete pill.dataset.dragging;
        if (moved) commitPosition(pill.getBoundingClientRect());
        else arrange();
    }
    grip.addEventListener('pointerup', finishDrag, { signal });
    grip.addEventListener('pointercancel', finishDrag, { signal });
    grip.addEventListener('lostpointercapture', finishDrag, { signal });
    grip.addEventListener('dblclick', () => {
        manual = null;
        clearSwitchPosition(storage);
        arrange();
    }, { signal });
    const directions = new Map([
        ['ArrowLeft', [-8, 0]], ['ArrowRight', [8, 0]], ['ArrowUp', [0, -8]], ['ArrowDown', [0, 8]]
    ]);
    grip.addEventListener('keydown', event => {
        const step = directions.get(event.key);
        if (!step) return;
        event.preventDefault();
        const { left, top } = pill.getBoundingClientRect();
        commitPosition({ left: left + step[0], top: top + step[1] });
    }, { signal });

    let frame: HTMLIFrameElement | undefined;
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
    function setView(open: boolean) {
        overlay.hidden = !open;
        dialog.setAttribute('aria-pressed', String(!open));
        workbench.setAttribute('aria-pressed', String(open));
        if (!open) return;
        if (!frame) {
            frame = document.createElement('iframe');
            frame.title = '枝镜 · BranchLens';
            frame.src = 'branch-lens/?host=harness-page';
            frame.addEventListener('load', () => bindFrameShortcut(frame), { signal });
            overlay.append(frame);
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
        if (focusedInSynapse) workbench.focus({ preventScroll: true });
    }
    function showDialog() {
        setView(false);
        if (document.querySelector(visibleSynapseOverlay)) dismissSynapse();
    }
    function bindFrameShortcut(iframe: HTMLIFrameElement | null | undefined) {
        iframe?.contentDocument?.defaultView?.addEventListener('keydown', onShortcut, { signal });
    }
    function onShortcut(event: KeyboardEvent) {
        const target = event.target as Element | null;
        if (event.defaultPrevented || event.isComposing || event.repeat || event.ctrlKey || event.metaKey ||
            !event.altKey || !event.shiftKey || event.code !== 'KeyB' ||
            target?.closest?.('input, textarea, select, [role="textbox"], [contenteditable]:not([contenteditable="false"])')) return;
        event.preventDefault();
        if (overlay.hidden) openWorkbench();
        else showDialog();
    }

    const unsubscribeSessions = ctx.sessions.list.subscribe(() => syncWorkspace());
    const unsubscribeWorkspaces = ctx.workspaces.list.subscribe(() => syncWorkspace());
    dialog.addEventListener('click', showDialog, { signal });
    workbench.addEventListener('click', openWorkbench, { signal });
    window.addEventListener('keydown', onShortcut, { signal });
    window.addEventListener('resize', scheduleLayout, { signal });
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
        const isSynapse = (node: Node) => node instanceof Element &&
            (node.matches(synapseSwitch) || node.querySelector(synapseSwitch) !== null);
        if (records.some(record => record.type === 'childList'
            ? [...record.addedNodes, ...record.removedNodes].some(isSynapse)
            : record.target === document.documentElement || (record.target as Element).matches(synapseSwitch))) {
            scheduleLayout();
        }
    });
    observer.observe(document.documentElement, {
        subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'data-fullscreen']
    });
    arrange();
    const convergeLater = window.setTimeout(() => convergeMount(host, pill, style), 500);
    function dispose() {
        if (signal.aborted) return;
        lifetime.abort();
        observer.disconnect();
        window.clearTimeout(convergeLater);
        window.cancelAnimationFrame(layoutFrame);
        unsubscribeSessions();
        unsubscribeWorkspaces();
        host.remove();
        style.remove();
    }
    host.addEventListener(disposeEvent, dispose, { signal });
    return dispose;
}
