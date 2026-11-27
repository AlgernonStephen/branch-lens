import type { CodexSessionMode } from '../types.js';

export function isCodexSessionMode(value: unknown): value is CodexSessionMode {
    return value === 'new' || value === 'fork' || value === 'resume';
}

export function isSafeCodexId(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= 128
        && !value.startsWith('-') && !/[\s\p{Cc}]/u.test(value);
}

export function sessionTitle(value: string): string {
    return Array.from(value.trim()).slice(0, 160).join('');
}
