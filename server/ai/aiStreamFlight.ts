import type { AiStreamEvent } from '../types.js';

export type { AiStreamEvent } from '../types.js';

export interface AiFlightOptions<T> {
    priority?: 'foreground' | 'background';
    scopeKey?: string;
    signal?: AbortSignal;
    onEvent?: (event: AiStreamEvent<T>) => void;
}

type Progress = Extract<AiStreamEvent, { type: 'status' | 'delta' }>;
type Executor<T> = (signal: AbortSignal, emit: (event: Progress) => void) => Promise<T>;

export function explanationStreamProgress(emit: (event: Progress) => void, onPhase?: (phase: 'thinking' | 'streaming') => void) {
    let phase: 'thinking' | 'streaming' | undefined;
    return {
        onReasoning(_chunk: string, totalChars: number) {
            if (phase === 'streaming') return;
            const first = phase === undefined;
            if (first) {
                phase = 'thinking';
                onPhase?.(phase);
            }
            emit({ type: 'status', message: first ? 'AI 正在思考中…' : `AI 正在思考中（已思考 ${totalChars} 字）…` });
        },
        onDelta(text: string) {
            if (phase !== 'streaming') {
                phase = 'streaming';
                onPhase?.(phase);
            }
            emit({ type: 'delta', text });
        }
    };
}

interface Flight<T> {
    key: string;
    priority: 'foreground' | 'background';
    scopeKey?: string;
    coveredKeys?: ReadonlySet<string>;
    startedInBackground: boolean;
    started: boolean;
    chunks: Progress[];
    bufferedChars: number;
    listeners: Set<(event: AiStreamEvent<T>) => void>;
    subscribers: number;
    abortController: AbortController;
    promise: Promise<T>;
    start: () => void;
    reject: (error: unknown) => void;
}

// 同一个键的调用方共享同一结果类型。注册表容纳差异、单点和批量三类任务。
const inFlight = new Map<string, Flight<any>>();
let activeBackground: Flight<any> | undefined;
const maxChunks = 2048;
const maxBufferedChars = 64 * 1024;

export const aiAbortError = () => new DOMException('AI 讲解已取消', 'AbortError');
export const isAiAbort = (error: unknown) => error instanceof Error && error.name === 'AbortError';

export function getFlightStatus(key: string): 'in-flight' | 'idle' {
    return inFlight.has(key) ? 'in-flight' : 'idle';
}

export function getFlightCompletion(key: string): Promise<unknown> | undefined {
    return inFlight.get(key)?.promise;
}

export function getCoveringFlightKey(key: string): string | undefined {
    for (const flight of inFlight.values()) {
        if (flight.coveredKeys?.has(key)) return flight.key;
    }
}

function publish<T>(listener: (event: AiStreamEvent<T>) => void, event: AiStreamEvent<T>) {
    try {
        listener(event);
    } catch {
        // 订阅端回调失败不影响生成或其他订阅者。
    }
}

function drainBackground() {
    if (activeBackground) return;
    for (const flight of inFlight.values()) {
        if (flight.priority === 'background' && !flight.started) {
            activeBackground = flight;
            flight.start();
            return;
        }
    }
}

function abortFlight<T>(flight: Flight<T>) {
    if (inFlight.get(flight.key) !== flight) return;
    inFlight.delete(flight.key);
    flight.abortController.abort(aiAbortError());
    flight.reject(flight.abortController.signal.reason);
    flight.listeners.clear();
    flight.chunks.length = 0;
}

function cancelMatching(matches: (flight: Flight<unknown>) => boolean) {
    let cancelled = 0;
    for (const flight of inFlight.values()) {
        if (matches(flight)) {
            abortFlight(flight);
            cancelled++;
        }
    }
    return cancelled;
}

export function cancelBackgroundFlights(scopeKey?: string): number {
    return cancelMatching(flight => flight.priority === 'background' && (scopeKey === undefined || flight.scopeKey === scopeKey));
}

export function cancelScopedFlights(scopeKey: string): number {
    return cancelMatching(flight => flight.scopeKey === scopeKey);
}

export function resetAiFlightsForTest(): void {
    for (const flight of inFlight.values()) abortFlight(flight);
    activeBackground = undefined;
}

function subscribe<T>(flight: Flight<T>, options: AiFlightOptions<T>): Promise<T> {
    const { onEvent, signal } = options;
    const listener = onEvent && ((event: AiStreamEvent<T>) => publish(onEvent, event));
    return new Promise((resolve, reject) => {
        flight.subscribers++;
        const detach = () => {
            flight.subscribers--;
            if (listener) flight.listeners.delete(listener);
            signal?.removeEventListener('abort', onAbort);
        };
        const onAbort = () => {
            detach();
            reject(aiAbortError());
            if (!flight.subscribers && !flight.startedInBackground) abortFlight(flight);
        };
        const settle = (callback: () => void) => {
            if (signal?.aborted) return;
            detach();
            callback();
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        flight.promise.then(result => settle(() => resolve(result)), error => settle(() => reject(error)));
        if (listener) {
            for (const chunk of flight.chunks) {
                if (signal?.aborted) break;
                listener(chunk);
            }
            if (!signal?.aborted) flight.listeners.add(listener);
        }
    });
}

export function promoteFlight(key: string): boolean {
    const flight = inFlight.get(key);
    if (flight?.priority !== 'background') return false;
    flight.priority = 'foreground';
    if (activeBackground === flight) activeBackground = undefined;
    flight.start();
    drainBackground();
    return true;
}

export function joinFlight<T>(key: string, options: AiFlightOptions<T> = {}): Promise<T> | undefined {
    const flight = inFlight.get(key) as Flight<T> | undefined;
    if (!flight) return;
    if (options.signal?.aborted) return Promise.reject(aiAbortError());
    if (options.priority !== 'background') promoteFlight(key);
    return subscribe(flight, options);
}

export function runFlight<T>(
    key: string, options: AiFlightOptions<T> & { coveredKeys?: ReadonlySet<string>; preserveFlightKeys?: ReadonlySet<string> },
    executor: Executor<T>
): Promise<T> {
    if (options.signal?.aborted) return Promise.reject(aiAbortError());
    const existing = joinFlight<T>(key, options);
    if (existing) return existing;
    const priority = options.priority ?? 'foreground';
    cancelMatching(flight => flight.priority === 'background' && !options.preserveFlightKeys?.has(flight.key)
        && (priority === 'foreground' || flight.scopeKey !== options.scopeKey));

    let resolve!: (result: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    const abortController = new AbortController();
    const { signal } = abortController;
    const flight: Flight<T> = {
        key, priority, scopeKey: options.scopeKey, coveredKeys: options.coveredKeys,
        startedInBackground: priority === 'background', started: false,
        chunks: [], bufferedChars: 0, listeners: new Set(), subscribers: 0, abortController, promise, reject,
        start() {
            if (flight.started) return;
            flight.started = true;
            void execute();
        }
    };
    const emit = (event: Progress) => {
        if (signal.aborted) return;
        const length = (chunk: Progress) => chunk.type === 'delta' ? chunk.text.length : chunk.message.length;
        if (length(event) <= maxBufferedChars) {
            flight.chunks.push(event);
            flight.bufferedChars += length(event);
            while (flight.chunks.length > maxChunks || flight.bufferedChars > maxBufferedChars) {
                flight.bufferedChars -= length(flight.chunks.shift()!);
            }
        }
        for (const listener of flight.listeners) listener(event);
    };
    const finish = (event: AiStreamEvent<T>) => {
        inFlight.delete(key);
        for (const listener of flight.listeners) listener(event);
        flight.listeners.clear();
        flight.chunks.length = 0;
    };
    async function execute() {
        try {
            // 等待注册完成，让所有同一轮调用都能先订阅。
            await Promise.resolve();
            signal.throwIfAborted();
            const result = await executor(signal, emit);
            signal.throwIfAborted();
            const cached = typeof result === 'object' && result !== null && 'cached' in result && result.cached === true;
            finish({ type: 'done', result, cached });
            resolve(result);
        } catch (error) {
            if (!signal.aborted) {
                finish({ type: 'error', message: 'AI 讲解生成失败，请重试' });
                reject(error);
            }
        } finally {
            if (activeBackground === flight) activeBackground = undefined;
            drainBackground();
        }
    }

    inFlight.set(key, flight);
    const result = subscribe(flight, options);
    if (priority === 'foreground') flight.start();
    else drainBackground();
    return result;
}
