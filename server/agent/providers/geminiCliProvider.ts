import { homedir } from 'node:os';
import path from 'node:path';
import { mapLimit } from '../../git/tree.js';
import { conversationFileWithin } from '../conversationFiles.js';
import {
    array, available, directories, fileProvider, files, headRows, localPath, lru, object, readHead, readJson,
    readRows, string, timestamp
} from './localSessions.js';
import { messageEvent, messageRow } from './messageEvents.js';

const home = () => path.resolve(process.env.BRANCH_LENS_GEMINI_CLI_HOME || process.env.GEMINI_CLI_HOME || path.join(homedir(), '.gemini'));
const projectsRoot = (root: string) => path.join(root, 'tmp');
const projects = (root: string) => directories(projectsRoot(root));
const projectRoot = (dir: string) => path.join(dir, '.project_root');
const isJson = (file: string) => file.endsWith('.json');
const metadata = lru<ReturnType<typeof summarize>>(256);

function summarize(rows: ReturnType<typeof object>[]) {
    let cwd: string | undefined, id: string | undefined, title: string | undefined, branch: string | undefined, startedAt: string | undefined;
    for (const row of rows) {
        const body = messageRow(row);
        cwd ??= localPath(body.cwd ?? body.projectRoot ?? body.workspacePath);
        id ??= string(body.sessionId ?? body.session_id);
        title ??= string(body.title);
        branch ??= string(body.gitBranch ?? body.branch);
        startedAt ??= timestamp(body.startTime ?? body.timestamp);
    }
    return { cwd, id, title, branch, startedAt };
}

export const geminiCliProvider = fileProvider('gemini-cli', {
    home,
    detect: projectsRoot,
    async paths(root) {
        return (await mapLimit(await projects(root), 12, project => files(path.join(project, 'chats'), /^session-.*\.(?:json|jsonl)$/))).flat();
    },
    dependencies: async root => (await projects(root)).map(projectRoot),
    async identify(info, matcher, root) {
        const meta = await metadata(info.file + ':' + info.version, async () => summarize(isJson(info.file) ?
            [object(await readJson(info))] : await headRows(info)));
        const marker = projectRoot(path.dirname(path.dirname(info.file)));
        const dependency = await available(() => conversationFileWithin(root, marker));
        const markerCwd = dependency && dependency.size <= 8192 ? localPath((await readHead(dependency, 8192)).trim()) : undefined;
        const cwd = meta.cwd ?? markerCwd;
        if (!cwd || !await matcher(cwd)) return;
        return { ...meta, id: meta.id ?? path.basename(info.file, path.extname(info.file)), cwd, dependency };
    },
    async events(info, matcher) {
        const rows = isJson(info.file) ? [object(await readJson(info))] : await readRows(info);
        const cwd = summarize(rows).cwd;
        if (cwd && !await matcher(cwd)) return;
        const messages = rows.flatMap(row => Array.isArray(row.messages) ? array(row.messages).map(object) : [messageRow(row)]);
        const result = [];
        for (const row of messages) {
            const candidate = localPath(row.cwd ?? row.projectRoot ?? row.workspacePath);
            if (candidate && !await matcher(candidate)) continue;
            const event = messageEvent(row);
            if (event) result.push(event);
        }
        return result;
    }
});
