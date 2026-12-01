import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { diffPlainHighlightSchema } from '../ai/providers.js';
import { validateBranchRef } from '../git/hygiene.js';
import { GitRefNotFoundError, git, gitRaw, mapLimit, refFileStem, repoHash, resolveRefToSha, safeRefName } from '../git/tree.js';
import { HttpError } from '../http/errors.js';
import type { BranchChangeReport } from '../types.js';
import { dataHome, writePrivateJson } from './configStore.js';
import { parseBranchReportMarkdown, renderBranchReportMarkdown } from './branchReportMarkdown.js';

export { parseBranchReportMarkdown };
export const reportSourceSchema = z.enum(['mcp', 'cli', 'repo-file', 'task']);
const text = z.string().trim();
const list = z.array(text.min(1));
export const reportToolSchema = z.object({
    ref: z.string().min(1), baseRef: z.string().optional(), agentName: text.optional(),
    headSha: text.optional(), baseSha: text.optional(),
    headline: text.optional(), overview: text.optional(), requirementOrigin: text.min(1).optional(),
    plainChanges: z.array(diffPlainHighlightSchema).optional(),
    contractChanges: list.optional(), risks: list.optional(), attentionPoints: list.optional(),
    affectedRoutes: list.optional(), tags: list.optional(), markdown: z.string().optional()
});
const inputSchema = reportToolSchema.extend({
    source: reportSourceSchema.default('cli')
});

export const branchReportSchema = inputSchema.required({
    headSha: true, agentName: true, headline: true, overview: true, plainChanges: true,
    contractChanges: true, risks: true, attentionPoints: true, markdown: true
}).extend({
    source: reportSourceSchema, id: z.string(), repoHash: z.string(), createdAt: z.string(),
    headSha: text.min(1), baseSha: text.min(1).optional(),
    stale: z.boolean().optional(), currentHeadSha: z.string().optional()
});

export function validateReportRef(value: unknown): string {
    return value === '__working__' ? value : validateBranchRef(value);
}

const hashText = (text: string) => createHash('sha256').update(text).digest('hex');
const directory = (repo: string) => path.join(dataHome(), 'branch-reports', repoHash(repo));
function reportFile(repo: string, ref: unknown) {
    return path.join(directory(repo), refFileStem(validateReportRef(ref)) + '.json');
}

function absent(error: unknown) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

export async function saveBranchReport(repo: string, input: unknown, { resolveBaseRef = false } = {}): Promise<BranchChangeReport> {
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) throw new HttpError(400, `分支说明的 ${parsed.error.issues[0].path.join('.')} 字段无效`);
    const { ref, source, markdown = '', ...meta } = parsed.data;
    const file = reportFile(repo, ref);
    const content = parseBranchReportMarkdown(markdown, meta, true);
    if (!content.headline) throw new HttpError(400, '请提供分支说明正文、标题、概述或业务变化');
    if (content.baseRef !== undefined) validateReportRef(content.baseRef);
    const [headSha, baseSha] = await Promise.all([
        content.headSha || resolveRefToSha(repo, ref),
        (resolveBaseRef ? undefined : content.baseSha) || (content.baseRef ? resolveRefToSha(repo, content.baseRef) : undefined)
    ]);
    const report: BranchChangeReport = {
        ...content, markdown: markdown.trim() ? markdown : renderBranchReportMarkdown(content),
        ref, source, headSha, ...(baseSha ? { baseSha } : {}), id: randomUUID(), repoHash: repoHash(repo), createdAt: new Date().toISOString()
    };
    await writePrivateJson(file, report);
    return report;
}

async function readReport(file: string): Promise<BranchChangeReport | null> {
    try {
        return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
        if (absent(error)) return null;
        throw error;
    }
}

export async function getStoredBranchReport(repo: string, ref: unknown) {
    return readReport(reportFile(repo, ref));
}

export async function listStoredBranchReports(repo: string): Promise<BranchChangeReport[]> {
    const dir = directory(repo);
    const names = await fs.readdir(dir).catch(error => {
        if (absent(error)) return [];
        throw error;
    });
    const reports = await Promise.all(names.filter(name => name.endsWith('.json')).map(name => readReport(path.join(dir, name))));
    return reports.filter(report => report !== null);
}

export async function deleteBranchReport(repo: string, ref: unknown) {
    await fs.rm(reportFile(repo, ref), { force: true });
}

interface ReportDocument {
    markdown: string;
    relPath: string;
    headSha: string;
    createdAt: string;
}

const repoDocuments = new Map<string, ReportDocument[]>();

async function readRepoDocuments(repo: string, ref: string, sha: string): Promise<ReportDocument[]> {
    const paths = [...new Set(['.branch-lens/branch-report.md', `.branch-lens/reports/${safeRefName(ref)}.md`, `.branch-lens/reports/${ref}.md`])];
    const working = ref === '__working__';
    const key = !working && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha) ? `${repoHash(repo)}\0${ref}\0${sha}` : null;
    if (key) {
        const hit = repoDocuments.get(key);
        if (hit) {
            repoDocuments.delete(key);
            repoDocuments.set(key, hit);
            return hit;
        }
    }
    const revision = working ? 'HEAD' : sha;
    let candidates = paths;
    if (!working) {
        // 一次查出存在的普通文件，再从同一不可变提交读取原始文本。
        const entries = await git(repo, '--literal-pathspecs', 'ls-tree', '-z', revision, '--', ...paths);
        candidates = entries.split('\0').filter(entry => /^100(?:644|755) blob /.test(entry)).map(entry => entry.split('\t')[1]);
    }
    const documents: ReportDocument[] = [];
    const root = working ? await fs.realpath(repo) : repo;
    for (const relPath of candidates) {
        let markdown: string;
        if (working) {
            const file = await fs.realpath(path.join(root, relPath)).catch(error => {
                if (absent(error) || error.code === 'ENOTDIR') return null;
                throw error;
            });
            if (!file || !file.startsWith(root + path.sep)) continue;
            const stat = await fs.stat(file);
            if (!stat.isFile()) continue;
            markdown = await fs.readFile(file, 'utf8');
            if (await git(repo, '--no-optional-locks', 'status', '--porcelain', '--ignored', '--untracked-files=all', '--', relPath)) {
                documents.push({ markdown, relPath, headSha: sha, createdAt: stat.mtime.toISOString() });
                continue;
            }
        } else {
            markdown = await gitRaw(repo, 'show', `${revision}:${relPath}`);
        }
        const log = await git(repo, 'log', '-1', '--format=%H%x00%cI', revision, '--', relPath);
        if (log) {
            const [headSha, createdAt] = log.split('\0');
            documents.push({ markdown, relPath, headSha, createdAt });
        }
    }
    if (key) {
        repoDocuments.set(key, documents);
        if (repoDocuments.size > 500) repoDocuments.delete(repoDocuments.keys().next().value!);
    }
    return documents;
}

export function isReportFresh(recorded: string, current: string) {
    return recorded === current || (recorded.length >= 7 && !recorded.startsWith('working-') && current.startsWith(recorded));
}

export async function resolveBranchReport(repo: string, ref: string, currentHeadSha?: string): Promise<BranchChangeReport | null> {
    const file = reportFile(repo, ref);
    const sha = currentHeadSha ?? await resolveRefToSha(repo, ref).catch(error => {
        if (error instanceof GitRefNotFoundError) return null;
        throw error;
    });
    if (!sha) return null;
    const [stored, documents] = await Promise.all([readReport(file), readRepoDocuments(repo, ref, sha)]);
    const reports = stored ? [stored] : [];
    for (const doc of documents) {
        const content = parseBranchReportMarkdown(doc.markdown);
        if (!content.headline) continue;
        reports.push({
            ...content, id: hashText([ref, doc.relPath, doc.headSha, doc.createdAt, doc.markdown].join('\0')),
            ref, repoHash: repoHash(repo), source: 'repo-file', headSha: content.headSha || doc.headSha, createdAt: doc.createdAt
        });
    }
    return reports.map(report => ({ ...report, stale: !isReportFresh(report.headSha, sha), currentHeadSha: sha })).sort((a, b) => Number(a.stale) - Number(b.stale) || Date.parse(b.createdAt) - Date.parse(a.createdAt))[0] ?? null;
}

export async function listResolvedBranchReports(repo: string, branches: { ref: string; sha?: string }[]) {
    const reports = await mapLimit(branches, 6, b => resolveBranchReport(repo, b.ref, b.ref === '__working__' ? undefined : b.sha));
    return reports.filter(report => report !== null);
}
