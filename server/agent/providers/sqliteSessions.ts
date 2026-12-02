import path from 'node:path';
import type { SQLInputValue } from 'node:sqlite';
import { conversationFileWithin, MiB, traceReadLimits } from '../conversationFiles.js';
import { available, timestamp, type LocalEvent, type LocalSession, type Row } from './localSessions.js';
import { sqliteVersion, withReadOnlySqlite, type ReadOnlySqliteDb } from './sqliteReadOnly.js';

export async function databaseFiles(home: string, paths: string[]) {
    const found: DatabaseFile[] = [];
    for (const file of paths) {
        const info = await available(() => conversationFileWithin(home, file));
        if (!info) continue;
        const version = await available(() => sqliteVersion(info.file));
        if (version) found.push({ home, ...info, version });
    }
    return found.sort((a, b) => b.mtimeMs - a.mtimeMs || a.file.localeCompare(b.file));
}

export interface DatabaseFile {
    home: string;
    file: string;
    mtimeMs: number;
    version: string;
}

export function databaseSession(info: DatabaseFile, identity: Omit<LocalSession, 'version' | 'current' | 'read'>,
    read: (db: ReadOnlySqliteDb) => LocalEvent[], dependency?: { version: string; current(): Promise<boolean> }): LocalSession {
    return {
        ...identity,
        updatedAt: identity.updatedAt ?? timestamp(info.mtimeMs),
        version: JSON.stringify([info.file, info.version, identity.cwd, dependency?.version]),
        async current() {
            return !!await conversationFileWithin(info.home, info.file) && await sqliteVersion(info.file) === info.version &&
                (!dependency || await dependency.current());
        },
        read: () => withReadOnlySqlite(info.file, read)
    };
}

export const databaseVersions = (files: DatabaseFile[]) => files.map(file => [file.file, file.version]);

const quote = (identifier: string) => '"' + identifier.replaceAll('"', '""') + '"';
export const sqlName = quote;

export function tableColumns(db: ReadOnlySqliteDb, table: string) {
    return new Set(db.prepare('PRAGMA table_info(' + quote(table) + ')').all().map(row => String(row.name)));
}

export function tableSet(db: ReadOnlySqliteDb, names: string[]) {
    return new Set(db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${names.map(() => '?').join(',')})`)
        .all(...names).map(row => String(row.name)));
}

export function column(columns: Set<string>, ...names: string[]) {
    return names.find(name => columns.has(name));
}

export function projection(columns: Set<string>, names: string[]) {
    return [...new Set(names)].filter(name => columns.has(name)).map(quote).join(',');
}

export function boundedRows(db: ReadOnlySqliteDb, sql: string, args: SQLInputValue[] = []): Row[] {
    const pageSize = 16;
    const query = db.prepare(sql + ' LIMIT ? OFFSET ?');
    const rows: Row[] = [];
    let bytes = 0;
    for (let offset = 0; ; offset += pageSize) {
        const page = query.all(...args, pageSize, offset);
        for (const row of page) {
            bytes += 128;
            for (const value of Object.values(row)) {
                bytes += typeof value === 'string' ? Buffer.byteLength(value) : value instanceof Uint8Array ? value.byteLength : 8;
            }
            if (bytes > traceReadLimits.output) return rows;
            rows.push(row);
        }
        if (page.length < pageSize) return rows;
    }
}

// 数据段超限时跳过该行。分页查询每次最多读取 16 段。
export const boundedPayload = (name: string) => `length(CAST(${quote(name)} AS BLOB)) <= ${MiB}`;
export const singlePayload = (name: string) => `length(CAST(${quote(name)} AS BLOB)) <= ${traceReadLimits.input}`;

export function grouped<T>(rows: T[], keyOf: (row: T) => unknown) {
    const result = new Map<unknown, T[]>();
    for (const row of rows) {
        const key = keyOf(row);
        const current = result.get(key);
        if (current) current.push(row);
        else result.set(key, [row]);
    }
    return result;
}

export const byUpdated = (a: { updatedAt?: string }, b: { updatedAt?: string }) =>
    (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '');
