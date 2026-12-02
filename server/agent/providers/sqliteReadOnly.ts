import { constants } from 'node:fs';
import { copyFile, lstat, mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DatabaseSync, StatementSync } from 'node:sqlite';

export interface ReadOnlySqliteDb {
    prepare(sql: string): Pick<StatementSync, 'get' | 'all'>;
}

const sqliteModule = 'node:sqlite';
let sqlite: Promise<typeof import('node:sqlite') | undefined> | undefined;

function loadSqlite() {
    // 早期实验版接受但忽略 readOnly。保留动态模块名，使 Node 20 的构建也保留 node: 前缀。
    const [major, minor] = process.versions.node.split('.').map(Number);
    if (major < 22 || (major === 22 && minor < 12) || (major === 23 && minor < 2)) return;
    return sqlite ??= import(sqliteModule).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw error;
        return undefined;
    });
}

export async function isSqliteSupported(): Promise<boolean> {
    return !!await loadSqlite();
}

export class SqliteSnapshotUnavailable extends Error {}

export function unavailableSqlite(error: unknown) {
    if (error instanceof SqliteSnapshotUnavailable) return true;
    if (!(error instanceof Error)) return false;
    const { code, errcode } = error as NodeJS.ErrnoException & { errcode?: number };
    if (['SQLITE_BUSY', 'SQLITE_LOCKED', 'SQLITE_CORRUPT', 'SQLITE_NOTADB', 'SQLITE_CANTOPEN'].includes(code ?? '')) return true;
    // node:sqlite 将原生结果码放在 errcode 中，低八位为主结果码。
    return code === 'ERR_SQLITE_ERROR' && ((errcode !== undefined && [5, 6, 10, 11, 14, 26].includes(errcode & 255)) ||
        /^no such table:/i.test(error.message));
}

// WAL 快照需要复制整个文件，限制每个源文件，避免大型数据库耗尽临时卷。
const maxSnapshotFileBytes = 512n * 1024n * 1024n;

async function fileVersion(file: string, snapshot = false) {
    const s = await lstat(file, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
    });
    if (s && !s.isFile()) throw new SqliteSnapshotUnavailable('数据库及其 WAL 必须为普通文件');
    if (snapshot && s && s.size > maxSnapshotFileBytes) throw new SqliteSnapshotUnavailable('数据库快照文件超过读取上限');
    return s && `${s.ino}/${s.size}/${s.mtimeNs}/${s.ctimeNs}`;
}

export async function sqliteVersion(dbPath: string) {
    const [db, wal] = await Promise.all([fileVersion(dbPath), fileVersion(dbPath + '-wal')]);
    return db && JSON.stringify([db, wal]);
}

export async function withSqliteSnapshot<T>(dbPath: string, read: (snapshot: string) => T): Promise<T> {
    if (!await isSqliteSupported()) throw new SqliteSnapshotUnavailable('当前 Node.js 不支持只读 SQLite 连接');
    const wal = dbPath + '-wal';
    const [dbVersion, walVersion] = await Promise.all([fileVersion(dbPath, true), fileVersion(wal, true)]);
    if (!dbVersion) throw new SqliteSnapshotUnavailable('数据库文件不存在');
    const dir = await mkdtemp(path.join(tmpdir(), 'branch-lens-sqlite-'));
    const snapshot = path.join(dir, 'state.sqlite');
    try {
        await copyFile(dbPath, snapshot, constants.COPYFILE_FICLONE);
        if (walVersion) await copyFile(wal, snapshot + '-wal', constants.COPYFILE_FICLONE);
        if (JSON.stringify([dbVersion, walVersion]) !== await sqliteVersion(dbPath)) throw new SqliteSnapshotUnavailable('数据库在读取期间发生变化');
        return await read(snapshot);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

export async function withReadOnlySqlite<T>(dbPath: string, fn: (db: ReadOnlySqliteDb) => T): Promise<T | undefined> {
    const module = await loadSqlite();
    if (!module) return;
    const query = async (file: string) => {
        const db: DatabaseSync = new module.DatabaseSync(file, { readOnly: true });
        try {
            db.exec('BEGIN');
            return await fn(db);
        } finally {
            db.close();
        }
    };
    try {
        if (!await fileVersion(dbPath)) return;
        const file = await open(dbPath, constants.O_RDONLY | constants.O_NOFOLLOW);
        const header = Buffer.alloc(20);
        try { await file.read(header, 0, header.length, 0); }
        finally { await file.close(); }
        if (header.toString('latin1', 0, 16) !== 'SQLite format 3\0') return;
        // WAL 库只在私有临时副本上打开，SQLite 重建或更新共享索引时不会触碰原始边车。
        if (header[18] === 2 || header[19] === 2) return await withSqliteSnapshot(dbPath, query);
        return await query(dbPath);
    } catch (error) {
        if (!unavailableSqlite(error) && !['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    }
}
