import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const MIN_WINDOW_WIDTH = 720;
export const MIN_WINDOW_HEIGHT = 520;
export type CloseBehavior = 'ask' | 'minimize-to-tray' | 'quit';
type WindowBounds = { x?: number; y?: number; width: number; height: number };
export interface DesktopState {
    bounds: WindowBounds;
    closeBehavior: CloseBehavior;
}

function normalizeState(value: unknown): DesktopState {
    const state = value as Partial<DesktopState> | null;
    const { width, height, x, y } = state?.bounds ?? {};
    const behavior = state?.closeBehavior;
    return {
        bounds: {
            width: typeof width === 'number' && Number.isFinite(width) ? Math.max(MIN_WINDOW_WIDTH, Math.round(width)) : 1280,
            height: typeof height === 'number' && Number.isFinite(height) ? Math.max(MIN_WINDOW_HEIGHT, Math.round(height)) : 800,
            ...(Number.isInteger(x) && Number.isInteger(y) ? { x, y } : {})
        },
        closeBehavior: behavior === 'minimize-to-tray' || behavior === 'quit' ? behavior : 'ask'
    };
}

export function readDesktopState(dataHome: string): DesktopState {
    try {
        const contents = readFileSync(path.join(dataHome, 'desktop-state.json'), 'utf8');
        return normalizeState(JSON.parse(contents));
    } catch (error) {
        if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') {
            return normalizeState(null);
        }
        throw error;
    }
}

export function writeDesktopState(dataHome: string, state: DesktopState): void {
    mkdirSync(dataHome, { recursive: true });
    const file = path.join(dataHome, 'desktop-state.json');
    const temporary = file + '.tmp';
    try {
        writeFileSync(temporary, JSON.stringify(normalizeState(state), null, 2) + '\n', { mode: 0o600 });
        renameSync(temporary, file);
    } finally {
        rmSync(temporary, { force: true });
    }
}

export function decideCloseAction(input: {
    closeBehavior: CloseBehavior;
    reusedServer: boolean;
    isQuitting: boolean;
}): 'allow' | 'hide' | 'quit' | 'ask-shared' | 'ask-owned' {
    if (input.isQuitting) return 'allow';
    if (input.closeBehavior === 'minimize-to-tray') return 'hide';
    if (input.closeBehavior === 'quit') return 'quit';
    return input.reusedServer ? 'ask-shared' : 'ask-owned';
}
