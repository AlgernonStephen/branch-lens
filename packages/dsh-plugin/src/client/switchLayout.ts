export const SWITCH_POSITION_KEY = 'branch-lens-dsh:switch-position:v1';
export const SWITCH_STYLE_KEY = 'branch-lens:dsh-switch-style';
export type SwitchStyle = 'compact-badge' | 'recessed-segmented';
export const DEFAULT_SWITCH_STYLE: SwitchStyle = 'compact-badge';
export const WORKBENCH_LAYOUT_KEY = 'branch-lens-dsh:layout-mode:v1';
export const WORKBENCH_SPLIT_RATIO_KEY = 'branch-lens-dsh:split-ratio:v1';
export type WorkbenchLayoutMode = 'split' | 'fullscreen';
export const DEFAULT_SPLIT_RATIO = 0.62;
const margin = 8;

export interface Position { left: number; top: number }
interface Size { width: number; height: number }
type Rect = Position & Size & { right: number; bottom: number };
type StorageAccess = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const pluginControls = '.bl-dsh-host, .bl-dsh-switch, .bl-dsh-menu, .dsh-synapse-host, .dsh-synapse-switch, .dsh-synapse-overlay';
const unrelatedControl = /新建|new|更多|more|menu|ellipsis|\.{3}|…|关闭(?![右侧边\s]*(?:栏|面板))|close[\s_-]*window|搜索|search|设置|setting/i;
const rightSidebarLabel = /右.*侧边栏|右侧栏|right.*sidebar|sidebar.*right|side.?panel/i;

function readControlLabel(button: HTMLElement): string {
    const descriptions = (button.getAttribute('aria-describedby')?.match(/\S+/g) ?? [])
        .map(id => button.ownerDocument.getElementById(id));
    return [button, ...descriptions].flatMap(element => element ? [
        element.getAttribute('aria-label'), element.getAttribute('title'), element.textContent,
        element.getAttribute('data-testid')
    ] : []).join(' ');
}

function isInDshTopbar(rect: Rect, overlayLeft: number): boolean {
    return rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.bottom <= 88 && rect.right <= overlayLeft + 6;
}

function isCompactControl(button: Element, rect: Rect): boolean {
    return rect.width <= 48 && rect.height <= 48 && button.textContent!.trim() === '';
}

export function readDshRightSidebarToggleState(button: HTMLElement, overlayLeft: number): 'expanded' | 'collapsed' | null {
    if (button.closest(pluginControls)) return null;
    const rect = button.getBoundingClientRect();
    if (!isInDshTopbar(rect, overlayLeft)) return null;

    const label = readControlLabel(button);
    const onLeftHalf = rect.left < overlayLeft * 0.5;
    if (unrelatedControl.test(label) || (onLeftHalf && !/右|right/i.test(label))) return null;

    if (!rightSidebarLabel.test(label)) {
        if (onLeftHalf || overlayLeft - rect.right > 56 || !isCompactControl(button, rect)) return null;
        const icon = button.querySelector('svg');
        if (icon && icon.querySelectorAll('circle').length === 3 && !icon.querySelector('rect, path, line')) return null;
        if (!/侧边栏|sidebar|面板|panel/i.test(label)) {
            if (!icon) return null;
            const hasIconToRight = [...button.ownerDocument.querySelectorAll('button, [role="button"]')].some(other => {
                if (other === button || other.closest(pluginControls) || !other.querySelector('svg')) return false;
                const otherRect = other.getBoundingClientRect();
                return otherRect.right > rect.right && isInDshTopbar(otherRect, overlayLeft) && isCompactControl(other, otherRect);
            });
            if (hasIconToRight) return null;
        }
    }

    const active = button.getAttribute('data-active');
    const isExpanded = button.getAttribute('aria-pressed') === 'true' || button.getAttribute('aria-expanded') === 'true' ||
        /^(open|on|active|true)$/i.test(button.getAttribute('data-state') ?? '') ||
        (active !== null && active !== 'false' && active !== '0') ||
        /收起|关闭|隐藏|collapse|close|hide/i.test(label);
    return isExpanded ? 'expanded' : 'collapsed';
}

export function computeSplitWidth(viewportWidth: number, ratio: number): {
    effectiveMode: WorkbenchLayoutMode; widthPx: number; leftChatPx: number
} {
    if (viewportWidth < 800) return { effectiveMode: 'fullscreen', widthPx: viewportWidth, leftChatPx: 0 };
    const maxWidth = Math.min(Math.floor(viewportWidth * 0.82), viewportWidth - 320);
    const widthPx = Math.max(460, Math.min(Math.round(viewportWidth * ratio), maxWidth));
    return { effectiveMode: 'split', widthPx, leftChatPx: viewportWidth - widthPx };
}

export function readLayoutMode(storage: Pick<Storage, 'getItem'>): WorkbenchLayoutMode {
    try {
        if (storage.getItem(WORKBENCH_LAYOUT_KEY) === 'fullscreen') return 'fullscreen';
    } catch { /* 存储不可用 */ }
    return 'split';
}

export function writeLayoutMode(storage: Pick<Storage, 'setItem'>, mode: WorkbenchLayoutMode): void {
    try { storage.setItem(WORKBENCH_LAYOUT_KEY, mode); } catch { /* 存储不可用 */ }
}

export function readSplitRatio(storage: Pick<Storage, 'getItem'>): number {
    try {
        const ratio: unknown = JSON.parse(storage.getItem(WORKBENCH_SPLIT_RATIO_KEY) ?? 'null');
        if (typeof ratio === 'number' && ratio > 0 && ratio <= 1) return ratio;
    } catch { /* 存储不可用或含有无效值 */ }
    return DEFAULT_SPLIT_RATIO;
}

export function writeSplitRatio(storage: Pick<Storage, 'setItem'>, ratio: number): void {
    try { storage.setItem(WORKBENCH_SPLIT_RATIO_KEY, String(ratio)); } catch { /* 存储不可用 */ }
}

export function clearSplitRatio(storage: Pick<Storage, 'removeItem'>): void {
    try { storage.removeItem(WORKBENCH_SPLIT_RATIO_KEY); } catch { /* 存储不可用 */ }
}

export function isSwitchStyle(value: unknown): value is SwitchStyle {
    return value === 'compact-badge' || value === 'recessed-segmented';
}

export function formatShortcutHint(
    nav: { platform?: string; userAgent?: string; userAgentData?: { platform?: string } } | undefined =
        typeof navigator !== 'undefined' ? navigator : undefined
): '⌥⇧B' | 'Alt+Shift+B' {
    const platform = (nav?.platform ?? '').trim() || (nav?.userAgentData?.platform ?? '').trim();
    if (platform) return /mac|darwin|iphone|ipad|ipod/i.test(platform) ? '⌥⇧B' : 'Alt+Shift+B';
    const userAgent = nav?.userAgent ?? '';
    return /mac|darwin|iphone|ipad|ipod/i.test(userAgent) ? '⌥⇧B' : 'Alt+Shift+B';
}

export function readSwitchStyle(storage: Pick<Storage, 'getItem'>): SwitchStyle {
    try {
        const value = storage.getItem(SWITCH_STYLE_KEY);
        if (isSwitchStyle(value)) return value;
    } catch { /* 存储不可用 */ }
    return DEFAULT_SWITCH_STYLE;
}

export function writeSwitchStyle(storage: Pick<Storage, 'setItem'>, style: SwitchStyle): void {
    try { storage.setItem(SWITCH_STYLE_KEY, style); } catch { /* 存储不可用 */ }
}

export function clampSwitchPosition(position: Position, viewport: Size, size: Size): Position {
    return {
        left: Math.round(Math.max(margin, Math.min(position.left, Math.floor(viewport.width - size.width - margin)))),
        top: Math.round(Math.max(margin, Math.min(position.top, Math.floor(viewport.height - size.height - margin))))
    };
}

export function readSwitchPosition(storage: Pick<StorageAccess, 'getItem'>): Position | null {
    try {
        const value = JSON.parse(storage.getItem(SWITCH_POSITION_KEY) ?? 'null') as Position | null;
        if (value && Number.isFinite(value.left) && Number.isFinite(value.top)) {
            return { left: Math.round(value.left), top: Math.round(value.top) };
        }
    } catch {
        // 存储可能被浏览器禁用，也可能包含旧的无效数据。
    }
    return null;
}

export function writeSwitchPosition(storage: Pick<StorageAccess, 'setItem'>, position: Position) {
    try { storage.setItem(SWITCH_POSITION_KEY, JSON.stringify(position)); } catch { /* 存储不可用 */ }
}

export function clearSwitchPosition(storage: Pick<StorageAccess, 'removeItem'>) {
    try { storage.removeItem(SWITCH_POSITION_KEY); } catch { /* 存储不可用 */ }
}

export function computeAvoidancePosition(
    baseRect: Rect, obstacles: Rect | Rect[] | null | undefined, viewport: Size, gap = 12, dockWidth?: number
): Position | null {
    const rects = Array.isArray(obstacles) ? obstacles : obstacles ? [obstacles] : [];
    const overlaps = ({ left, top }: Position) => rects.some(rect =>
        left < rect.right + gap && left + baseRect.width + gap > rect.left &&
        top < rect.bottom + gap && top + baseRect.height + gap > rect.top);
    const candidates = (base: Position) => rects.flatMap(rect => [
        { left: Math.ceil(rect.right + gap), top: base.top },
        { left: Math.floor(rect.left - baseRect.width - gap), top: base.top },
        // 窄窗口横向放不下两个胶囊时，保留可点击的上下位置。
        { left: base.left, top: Math.ceil(rect.bottom + gap) },
        { left: base.left, top: Math.floor(rect.top - baseRect.height - gap) }
    ]);
    if (dockWidth !== undefined && dockWidth >= baseRect.width + 2 * margin) {
        const bounds = { ...viewport, width: dockWidth };
        const dock = clampSwitchPosition({ left: (dockWidth - baseRect.width) / 2, top: baseRect.top }, bounds, baseRect);
        if (!overlaps(dock)) return dock;
        const position = candidates(dock)
            .map(candidate => clampSwitchPosition(candidate, bounds, baseRect))
            .find(candidate => !overlaps(candidate));
        if (position) return position;
    }

    if (!overlaps(baseRect)) return null;
    const clamped = candidates(baseRect).map(position => clampSwitchPosition(position, viewport, baseRect));
    return clamped.find(position => !overlaps(position)) ?? clamped[1];
}

export interface SessionsSnapshot {
    byId: Readonly<Record<string, {
        id: string; cwd?: string | null; displayTitle?: string | null; title?: string | null;
        retainedBy?: { mainView?: number }
    }>>;
}

export interface WorkspacesSnapshot {
    items: readonly { sessionIds: readonly string[]; path?: string | null; workspaceId?: string; title?: string }[];
}

export interface DshActiveContext {
    cwd?: string;
    sessionId?: string;
    sessionTitle?: string;
    workspaceId?: string;
    workspaceTitle?: string;
}

export function extractActiveDshContext(
    sessionsSnapshot: SessionsSnapshot, workspacesSnapshot: WorkspacesSnapshot
): DshActiveContext {
    const session = Object.values(sessionsSnapshot.byId).find(row => (row.retainedBy?.mainView ?? 0) > 0);
    const { items } = workspacesSnapshot;
    const matchesSession = (item: WorkspacesSnapshot['items'][number]) => !!session && item.sessionIds.includes(session.id);
    const workspace = items.find(item => item.path && matchesSession(item)) ?? items.find(matchesSession);
    return {
        cwd: session?.cwd || workspace?.path || items.find(item => item.path)?.path || undefined,
        sessionId: session?.id,
        sessionTitle: session?.displayTitle || session?.title || undefined,
        workspaceId: workspace?.workspaceId,
        workspaceTitle: workspace?.title
    };
}

export function extractActiveWorkspacePath(sessionsSnapshot: SessionsSnapshot, workspacesSnapshot: WorkspacesSnapshot) {
    return extractActiveDshContext(sessionsSnapshot, workspacesSnapshot).cwd;
}
