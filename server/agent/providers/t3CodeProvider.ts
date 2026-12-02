import { homedir } from 'node:os';
import path from 'node:path';
import { localProvider, lru } from './localSessions.js';
import { relationalEvents, relationalIndex, type SessionTables } from './relationalSessions.js';
import { byUpdated, databaseFiles, databaseSession, databaseVersions } from './sqliteSessions.js';
import { withReadOnlySqlite } from './sqliteReadOnly.js';

const home = () => path.resolve(process.env.BRANCH_LENS_T3CODE_HOME || process.env.T3CODE_HOME || path.join(homedir(), '.t3'));
const tables: SessionTables = {
    projects: ['projection_projects', 'projects'],
    sessions: ['projection_threads', 'threads'],
    turns: ['projection_turns', 'turns'],
    messages: ['projection_thread_messages', 'messages']
};
const dbs = (root: string) => databaseFiles(root, [path.join(root, 'userdata', 'statev2.sqlite')]);
const index = lru<ReturnType<typeof relationalIndex>>(12);

export const t3CodeProvider = localProvider('t3-code', () => [home()], async (matcher, requested) => {
    const sessions = [];
    for (const info of await dbs(home())) {
        const rows = await index(info.file + ':' + info.version, async () => await withReadOnlySqlite(info.file, db => relationalIndex(db, tables)) ?? []);
        for (const row of rows.sort(byUpdated)) {
            if ((!requested || requested === row.id) && await matcher(row.cwd)) {
                sessions.push(databaseSession(info, row, db => relationalEvents(db, tables, row.id)));
            }
        }
    }
    return sessions;
}, async () => databaseVersions(await dbs(home())));
