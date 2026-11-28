import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { git, repoHash, resolveRefToSha } from '../git/tree.js';
import { HttpError } from '../http/errors.js';
import type { AgentChronicleInput, ChronicleGranularity, ProjectChronicle, StoredAgentChronicle } from '../types.js';
import { isReportFresh } from './branchReportStore.js';
import { dataHome, writePrivateJson } from './configStore.js';
import { createRepoLock } from '../core/repoLock.js';

const text = z.string().trim().min(1);
const optionalText = text.optional();
const phaseSchema = z.object({
    id: optionalText, title: text, goal: optionalText, summary: optionalText, order: z.number().int().optional()
});
const sha = z.string().trim().regex(/^[a-f0-9]{7,64}$/i).transform(value => value.toLowerCase());
const entrySchema = z.object({
    ref: optionalText, title: optionalText, phaseTitle: optionalText, phaseId: optionalText,
    requirementOrigin: optionalText, summary: optionalText, improvements: z.array(text).optional(),
    sha: sha.optional(), commitShas: z.array(sha).optional()
}).refine(entry => !!(entry.ref || entry.title || entry.sha || entry.commitShas?.length || entry.summary ||
    entry.requirementOrigin || entry.improvements?.length), '请提供节点定位或历程内容');

const contentSchema = z.object({
    agentName: optionalText.describe('开发 Agent 或团队名称'),
    overview: z.string().trim().optional().describe('项目整体历程概述'),
    phases: z.array(phaseSchema).optional().describe('演进阶段，包括标题、目标、概述和排序'),
    entries: z.array(entrySchema).optional().describe('历程条目，可用分支、提交 SHA 或标题定位'),
    markdown: z.string().optional().describe('原始 Markdown 历程，支持 Frontmatter、二级标题和要点列表')
});
const emptyMessage = '请提供非空的历程 Markdown、概述、阶段或条目';
const hasContent = (input: AgentChronicleInput) => !!(input.markdown?.trim() || input.overview || input.phases?.length || input.entries?.length);
export const chronicleToolSchema = contentSchema.refine(hasContent, emptyMessage);

export function parseChronicleInput(input: unknown) {
    const parsed = chronicleToolSchema.safeParse(input);
    if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new HttpError(400, issue.path.length ? `项目历程的 ${issue.path.join('.')} 字段无效` : emptyMessage);
    }
    return parsed.data;
}

const metadataSchema = z.object({
    headSha: sha.optional(), createdAt: z.iso.datetime({ offset: true }).optional(),
    updatedAt: z.iso.datetime({ offset: true }).optional()
});
const storedSchema = contentSchema.extend({
    ...metadataSchema.shape, id: text, repoHash: text, headSha: sha, createdAt: z.iso.datetime({ offset: true }),
    source: z.enum(['mcp', 'cli', 'http', 'repo-file'])
}).refine(hasContent, emptyMessage);

function parseMarkdown(markdown: string) {
    const normalized = markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const header = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(normalized);
    const fields = new Map<string, string>();
    for (const line of header?.[1].split('\n') ?? []) {
        const field = /^(\w+):[ \t]*(.+?)\s*$/.exec(line);
        if (field) fields.set(field[1], field[2].replace(/^(["'])(.*)\1$/, '$2').trim());
    }

    interface Section { title: string; lines: string[]; bullets: string[] }
    const intro: Section = { title: '', lines: [], bullets: [] };
    const sections: Section[] = [];
    let section = intro;
    let fence = '';
    for (const line of (header ? normalized.slice(header[0].length) : normalized).split('\n')) {
        const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
        if (marker && (!fence || marker.startsWith(fence))) {
            fence = fence ? '' : marker;
            continue;
        }
        if (fence) continue;
        const title = /^ {0,3}##\s+(.+?)\s*#*\s*$/.exec(line)?.[1].trim();
        if (title) {
            section = { title, lines: [], bullets: [] };
            sections.push(section);
        } else if (!/^ {0,3}#\s/.test(line)) {
            const bullet = /^\s*[-*]\s+(.+)$/.exec(line)?.[1]?.trim();
            if (bullet) section.bullets.push(bullet);
            else section.lines.push(line);
        }
    }

    const overviewSection = sections.find(part => /^(?:项目)?(?:概述|总览|简介|overview|summary)$/i.test(part.title));
    const stages = sections.filter(part => part !== overviewSection);
    const phases = stages.map((part, index) => ({
        id: `markdown-${index + 1}`, title: part.title,
        summary: part.lines.join('\n').trim() || undefined, order: index + 1
    }));
    const entries = stages.flatMap((part, index) => part.bullets.map(bullet => {
        const split = /^(.+?)[：:]\s*(.+)$/.exec(bullet);
        const title = (split?.[1] ?? bullet).trim().replace(/^(?:\*\*(.+)\*\*|`(.+)`)$/, '$1$2').trim() || bullet;
        const commitSha = sha.safeParse(title).data;
        return { title, phaseId: phases[index].id, summary: split?.[2] ?? bullet, improvements: [split?.[2] ?? bullet],
            ...(commitSha ? { sha: commitSha } : {}) };
    }));
    return {
        agentName: fields.get('agentName') || fields.get('agent'),
        headSha: sha.safeParse(fields.get('headSha')).data,
        createdAt: metadataSchema.shape.createdAt.safeParse(fields.get('createdAt')).data,
        overview: fields.get('overview') || (overviewSection && [...overviewSection.lines,
            ...overviewSection.bullets.map(bullet => '- ' + bullet)].join('\n').trim()) ||
            [...intro.lines, ...intro.bullets.map(bullet => '- ' + bullet)].join('\n').trim() || undefined,
        phases: phases.length ? phases : undefined,
        entries: entries.length ? entries : undefined
    };
}

function normalizeContent(input: AgentChronicleInput) {
    const { headSha, createdAt, ...parsed } = parseMarkdown(input.markdown ?? '');
    return {
        headSha, createdAt,
        content: {
            ...input,
            agentName: input.agentName || parsed.agentName,
            overview: input.overview || parsed.overview,
            phases: input.phases?.length ? input.phases : parsed.phases,
            entries: input.entries?.length ? input.entries : parsed.entries
        }
    };
}

const directory = (root: string) => path.join(dataHome(), 'chronicles', repoHash(root));
const chronicleFile = (root: string) => path.join(directory(root), 'agent-chronicle.json');
export const chronicleCacheFile = (root: string, granularity: ChronicleGranularity = 'commit') =>
    path.join(directory(root), granularity === 'commit' ? 'chronicle-cache.json' : `project-chronicle-${granularity}.json`);
export const chronicleNodeCacheFile = (root: string) => path.join(directory(root), 'node-ai-cache.json');

const lock = createRepoLock(key => key);
export const withChronicleCacheLock = <T>(root: string, run: () => Promise<T>) => lock(directory(root), run);

interface ChronicleJob {
    preview: ProjectChronicle;
    controller: AbortController;
    owner?: AbortSignal;
    onSaved?: () => void | Promise<void>;
    completion: Promise<ProjectChronicle>;
}
const chronicleJobs = new Map<string, ChronicleJob>();
const activeChronicleJobs = new Set<ChronicleJob>();

export const getChronicleJob = (file: string) => chronicleJobs.get(file);
export const finishChronicleJob = (file: string) => chronicleJobs.delete(file);

export function cancelChronicleJob(file: string) {
    chronicleJobs.get(file)?.controller.abort();
    chronicleJobs.delete(file);
}

export function startChronicleJob(file: string, preview: ProjectChronicle, owner: AbortSignal | undefined,
    onSaved: ChronicleJob['onSaved'], run: (signal: AbortSignal, notify: () => void | Promise<void>) => Promise<ProjectChronicle>): ChronicleJob {
    const controller = new AbortController();
    const signal = owner ? AbortSignal.any([owner, controller.signal]) : controller.signal;
    const completion = Promise.resolve().then(() => run(signal, () => job.onSaved?.())).finally(() => {
        if (chronicleJobs.get(file) === job) chronicleJobs.delete(file);
        activeChronicleJobs.delete(job);
    });
    const job: ChronicleJob = { preview, controller, owner, onSaved, completion };
    chronicleJobs.set(file, job);
    activeChronicleJobs.add(job);
    return job;
}

export async function drainChronicleJobs(owner: AbortSignal) {
    await Promise.allSettled([...activeChronicleJobs].filter(job => job.owner === owner).map(job => job.completion));
}

const repoRoot = (repo: string) => git(repo, 'rev-parse', '--show-toplevel');
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

export async function invalidateChronicleCache(root: string) {
    await withChronicleCacheLock(root, async () => {
        const files = (['commit', 'branch', 'requirement'] as const).map(granularity => chronicleCacheFile(root, granularity));
        for (const file of files) cancelChronicleJob(file);
        await Promise.all(files.map(file => fs.rm(file, { force: true })));
    });
}

export async function saveAgentChronicle(repo: string, input: AgentChronicleInput & { source: StoredAgentChronicle['source'] }) {
    const { content, headSha } = normalizeContent(parseChronicleInput(input));
    const root = await repoRoot(repo);
    const currentHeadSha = await resolveRefToSha(root, 'HEAD');
    const stored: StoredAgentChronicle = {
        ...content, id: randomUUID(), repoHash: repoHash(root), source: input.source,
        headSha: headSha ?? currentHeadSha, createdAt: new Date().toISOString()
    };
    await writePrivateJson(chronicleFile(root), stored);
    await invalidateChronicleCache(root);
    return stored;
}

async function readStored(root: string): Promise<StoredAgentChronicle | null> {
    const raw = await fs.readFile(chronicleFile(root), 'utf8').catch(error => {
        if (missing(error)) return null;
        throw error;
    });
    return raw === null ? null : storedSchema.parse(JSON.parse(raw));
}

export async function getStoredAgentChronicle(repo: string) {
    return readStored(await repoRoot(repo));
}

export async function deleteStoredAgentChronicle(repo: string) {
    const root = await repoRoot(repo);
    const deleted = await fs.unlink(chronicleFile(root)).then(() => true, error => {
        if (missing(error)) return false;
        throw error;
    });
    await invalidateChronicleCache(root);
    return deleted;
}

async function readRepoChronicle(root: string, realRoot: string, relPath: string, head: string): Promise<StoredAgentChronicle | null> {
    const file = await fs.realpath(path.join(realRoot, relPath)).catch(error => {
        if (missing(error) || error.code === 'ENOTDIR' || error.code === 'ELOOP') return null;
        throw error;
    });
    if (!file || !file.startsWith(realRoot + path.sep)) return null;
    const stat = await fs.stat(file);
    if (!stat.isFile()) return null;

    const raw = await fs.readFile(file, 'utf8');
    let input: unknown = { markdown: raw };
    if (relPath.endsWith('.json')) {
        try {
            input = JSON.parse(raw.replace(/^\uFEFF/, ''));
        } catch (error) {
            if (error instanceof SyntaxError) return null;
            throw error;
        }
    }
    const parsed = chronicleToolSchema.safeParse(input);
    if (!parsed.success) return null;

    const { content, headSha, createdAt } = normalizeContent(parsed.data);
    const metadata = metadataSchema.safeParse(input).data;
    const trackedPath = path.relative(realRoot, file);
    const dirty = await git(root, '--no-optional-locks', '--literal-pathspecs', 'status', '--porcelain', '--ignored', '--untracked-files=all', '--', trackedPath);
    const lastCommit = dirty ? '' : await git(root, '--literal-pathspecs', 'log', '-1', '--format=%H%x00%cI', head, '--', trackedPath);
    const [trackedSha, trackedAt] = lastCommit.split('\0');
    return {
        ...content, source: 'repo-file', repoHash: repoHash(root),
        headSha: metadata?.headSha ?? headSha ?? (trackedSha || head),
        createdAt: metadata?.createdAt ?? createdAt ?? trackedAt ?? stat.mtime.toISOString(),
        updatedAt: metadata?.updatedAt,
        id: createHash('sha256').update(relPath).update('\0').update(raw).digest('hex')
    };
}

export async function resolveAgentChronicles(repo: string) {
    const root = await repoRoot(repo);
    const [currentHeadSha, realRoot, stored] = await Promise.all([
        resolveRefToSha(root, 'HEAD'), fs.realpath(root), readStored(root)
    ]);
    const docs = await Promise.all(['.branch-lens/chronicle.json', '.branch-lens/chronicle.md']
        .map(file => readRepoChronicle(root, realRoot, file, currentHeadSha)));
    return [stored, ...docs].filter(record => record !== null)
        .map(chronicle => ({ chronicle, currentHeadSha, stale: !isReportFresh(chronicle.headSha, currentHeadSha) }))
        .sort((a, b) => Number(a.stale) - Number(b.stale) || Date.parse(b.chronicle.createdAt) - Date.parse(a.chronicle.createdAt));
}

export async function resolveAgentChronicle(repo: string) {
    return (await resolveAgentChronicles(repo))[0] ?? null;
}
