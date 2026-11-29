export const SWITCH_POSITION_KEY = 'branch-lens-dsh:switch-position:v1';
export const SWITCH_STYLE_KEY = 'branch-lens:dsh-switch-style';
export type SwitchStyle = 'compact-badge' | 'recessed-segmented';
export const DEFAULT_SWITCH_STYLE: SwitchStyle = 'compact-badge';
const margin = 8;

export interface Position { left: number; top: number }
interface Size { width: number; height: number }
type Rect = Position & Size & { right: number; bottom: number };
type StorageAccess = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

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
    baseRect: Rect, synapseRect: Rect | null | undefined, viewport: Size, gap = 12
): Position | null {
    if (!synapseRect) return null;
    const overlaps = ({ left, top }: Position) =>
        left < synapseRect.right + gap && left + baseRect.width + gap > synapseRect.left &&
        top < synapseRect.bottom + gap && top + baseRect.height + gap > synapseRect.top;
    if (!overlaps(baseRect)) return null;

    const candidates: Position[] = [
        { left: Math.ceil(synapseRect.right + gap), top: baseRect.top },
        { left: Math.floor(synapseRect.left - baseRect.width - gap), top: baseRect.top },
        // 窄窗口横向放不下两个胶囊时，保留可点击的上下位置。
        { left: baseRect.left, top: Math.ceil(synapseRect.bottom + gap) },
        { left: baseRect.left, top: Math.floor(synapseRect.top - baseRect.height - gap) }
    ];
    const clamped = candidates.map(position => clampSwitchPosition(position, viewport, baseRect));
    return clamped.find(position => !overlaps(position)) ?? clamped[1];
}

export interface SessionsSnapshot {
    byId: Readonly<Record<string, { id: string; cwd?: string | null; retainedBy?: { mainView?: number } }>>;
}

export interface WorkspacesSnapshot {
    items: readonly { sessionIds: readonly string[]; path?: string | null }[];
}

export function extractActiveWorkspacePath(sessionsSnapshot: SessionsSnapshot, workspacesSnapshot: WorkspacesSnapshot) {
    const session = Object.values(sessionsSnapshot.byId).find(row => (row.retainedBy?.mainView ?? 0) > 0);
    if (session?.cwd) return session.cwd;
    const { items } = workspacesSnapshot;
    return (session && items.find(item => item.path && item.sessionIds.includes(session.id))?.path) ||
        items.find(item => item.path)?.path || undefined;
}
