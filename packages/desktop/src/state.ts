import { mkdirSync, promises as fs, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const MIN_WINDOW_WIDTH = 720;
export const MIN_WINDOW_HEIGHT = 520;
export const STATE_WRITE_DEBOUNCE_MS = 300;
export type CloseBehavior = 'ask' | 'minimize-to-tray' | 'quit';
type WindowBounds = { x?: number; y?: number; width: number; height: number };
export interface DesktopState {
    bounds: WindowBounds;
    closeBehavior: CloseBehavior;
}
type DesktopStateSource = DesktopState | (() => DesktopState | null);

let asyncWriteCounter = 0;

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
    const temporary = `${file}.${process.pid}.sync.tmp`;
    try {
        writeFileSync(temporary, JSON.stringify(normalizeState(state), null, 2) + '\n', { mode: 0o600 });
        renameSync(temporary, file);
    } finally {
        rmSync(temporary, { force: true });
    }
}

export async function writeDesktopStateAsync(
    dataHome: string,
    state: DesktopState,
    shouldCommit?: () => boolean
): Promise<boolean> {
    await fs.mkdir(dataHome, { recursive: true });
    const file = path.join(dataHome, 'desktop-state.json');
    const temporary = `${file}.${process.pid}.${++asyncWriteCounter}.tmp`;
    try {
        const payload = JSON.stringify(normalizeState(state), null, 2) + '\n';
        await fs.writeFile(temporary, payload, { mode: 0o600 });
        if (shouldCommit && !shouldCommit()) return false;
        await fs.rename(temporary, file);
        return true;
    } finally {
        await fs.rm(temporary, { force: true }).catch(() => {});
    }
}

export interface DesktopStatePersister {
    schedule: (state: DesktopStateSource) => void;
    flush: () => Promise<void>;
    flushSync: (state?: DesktopState) => void;
    cancel: () => void;
}

export function createDesktopStatePersister(
    dataHome: string,
    options?: {
        debounceMs?: number;
        onError?: (error: unknown) => void;
        writeAsync?: (dataHome: string, state: DesktopState, shouldCommit?: () => boolean) => Promise<boolean | void>;
        writeSync?: (dataHome: string, state: DesktopState) => void;
    }
): DesktopStatePersister {
    const debounceMs = options?.debounceMs ?? STATE_WRITE_DEBOUNCE_MS;
    const writeAsync = options?.writeAsync ?? writeDesktopStateAsync;
    const writeSync = options?.writeSync ?? writeDesktopState;

    let latestState: DesktopStateSource | null = null;
    let latestSeq = 0;
    let dirty = false;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlight: Promise<void> = Promise.resolve();

    const clearTimer = () => {
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
    };

    const resolveState = (source: DesktopStateSource): DesktopState | null => {
        if (typeof source !== 'function') return source;
        const state = source();
        return state === null ? null : normalizeState(state);
    };

    const enqueueWrite = (): Promise<void> => {
        if (disposed || !dirty || !latestState) return inFlight;
        const source = latestState;
        const seq = latestSeq;
        dirty = false;

        inFlight = inFlight.then(async () => {
            if (disposed || seq !== latestSeq) return;
            try {
                const snapshot = resolveState(source);
                if (snapshot !== null) {
                    await writeAsync(dataHome, snapshot, () => !disposed && seq === latestSeq);
                }
            } catch (error) {
                if (seq === latestSeq && !disposed) {
                    dirty = true;
                    options?.onError?.(error);
                }
            }
        });
        return inFlight;
    };

    return {
        schedule(state) {
            if (disposed) return;
            latestState = typeof state === 'function' ? state : normalizeState(state);
            latestSeq += 1;
            dirty = true;
            clearTimer();
            timer = setTimeout(() => {
                timer = null;
                void enqueueWrite();
            }, debounceMs);
            timer.unref?.();
        },
        flush() {
            clearTimer();
            return enqueueWrite();
        },
        flushSync(state?: DesktopState) {
            clearTimer();
            if (state !== undefined) {
                latestState = normalizeState(state);
                latestSeq += 1;
                dirty = true;
            } else if (dirty) {
                // 递增序号使任何在途异步写入放弃 rename，避免覆盖同步落盘结果
                latestSeq += 1;
            }
            if (!dirty || !latestState) return;
            const snapshot = resolveState(latestState);
            dirty = false;
            if (snapshot !== null) writeSync(dataHome, snapshot);
        },
        cancel() {
            clearTimer();
            disposed = true;
            dirty = false;
            latestSeq += 1;
        }
    };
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
