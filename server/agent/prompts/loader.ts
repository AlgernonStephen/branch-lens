import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

async function resolvePromptsDir(): Promise<string> {
    const moduleDir = path.dirname(fileURLToPath(import.meta.url));
    const override = process.env.BRANCH_LENS_PROMPTS_DIR;
    const { resourcesPath } = process as NodeJS.Process & { resourcesPath?: string };
    const candidates = [
        ...(override ? [path.resolve(override)] : []),
        ...(resourcesPath ? [path.join(resourcesPath, 'prompts')] : []),
        moduleDir,
        path.resolve(moduleDir, 'prompts'),
        path.resolve(moduleDir, '../server/agent/prompts'),
        path.resolve(process.cwd(), 'server/agent/prompts')
    ];
    for (const dir of candidates) {
        try {
            await fs.access(path.join(dir, 'context.md'));
            return dir;
        }
        catch {
        }
    }
    throw new Error('找不到提示词模板目录 server/agent/prompts');
}

export async function getPromptFilePath(filename: string): Promise<string> {
    const dir = await resolvePromptsDir();
    return path.join(dir, filename);
}

export async function loadPromptTemplate(filename: string): Promise<string> {
    const filePath = await getPromptFilePath(filename);
    return fs.readFile(filePath, 'utf8');
}

function lookupPath(scope: Record<string, unknown>, expr: string): unknown {
    if (expr in scope) {
        return scope[expr];
    }
    const parts = expr.split('.');
    let current: unknown = scope;
    for (const part of parts) {
        if (current === null || current === undefined || typeof current !== 'object') {
            return undefined;
        }
        current = (current as Record<string, unknown>)[part];
    }
    return current;
}

function isTruthy(val: unknown): boolean {
    if (Array.isArray(val))
        return val.length > 0;
    return Boolean(val);
}

function findMatchingClose(template: string, startIndex: number, tag: 'if' | 'each'): { closeStart: number; closeEnd: number; elseIndex: number } {
    const openToken = `{{#${tag} `;
    const closeToken = `{{/${tag}}}`;
    const elseToken = '{{else}}';
    let depth = 1;
    let cursor = startIndex;
    let elseIndex = -1;

    while (cursor < template.length) {
        const nextOpen = template.indexOf(openToken, cursor);
        const nextClose = template.indexOf(closeToken, cursor);
        const nextElse = tag === 'if' && depth === 1 ? template.indexOf(elseToken, cursor) : -1;

        if (nextClose === -1) {
            throw new Error(`模板缺少闭合标签 ${closeToken}`);
        }

        const earliest = Math.min(
            nextOpen === -1 ? Infinity : nextOpen,
            nextClose,
            nextElse === -1 ? Infinity : nextElse
        );

        if (earliest === nextElse) {
            if (elseIndex === -1)
                elseIndex = nextElse;
            cursor = nextElse + elseToken.length;
        }
        else if (earliest === nextOpen) {
            depth++;
            cursor = nextOpen + openToken.length;
        }
        else {
            depth--;
            if (depth === 0) {
                return { closeStart: nextClose, closeEnd: nextClose + closeToken.length, elseIndex };
            }
            cursor = nextClose + closeToken.length;
        }
    }
    throw new Error(`模板缺少闭合标签 ${closeToken}`);
}

export function renderTemplate(template: string, scope: Record<string, unknown>): string {
    let out = '';
    let cursor = 0;

    while (cursor < template.length) {
        const openIdx = template.indexOf('{{', cursor);
        if (openIdx === -1) {
            out += template.slice(cursor);
            break;
        }
        out += template.slice(cursor, openIdx);
        const closeIdx = template.indexOf('}}', openIdx + 2);
        if (closeIdx === -1) {
            out += template.slice(openIdx);
            break;
        }
        const tagBody = template.slice(openIdx + 2, closeIdx).trim();

        if (tagBody.startsWith('#each ')) {
            const key = tagBody.slice('#each '.length).trim();
            const match = findMatchingClose(template, closeIdx + 2, 'each');
            const body = template.slice(closeIdx + 2, match.closeStart);
            const items = lookupPath(scope, key);
            if (Array.isArray(items)) {
                items.forEach((item, idx) => {
                    const childScope: Record<string, unknown> = {
                        ...scope,
                        ...(item && typeof item === 'object' ? (item as Record<string, unknown>) : { this: item }),
                        '@index': idx + 1
                    };
                    out += renderTemplate(body, childScope);
                });
            }
            cursor = match.closeEnd;
        }
        else if (tagBody.startsWith('#if ')) {
            const key = tagBody.slice('#if '.length).trim();
            const match = findMatchingClose(template, closeIdx + 2, 'if');
            const truthy = isTruthy(lookupPath(scope, key));
            if (match.elseIndex !== -1) {
                const thenPart = template.slice(closeIdx + 2, match.elseIndex);
                const elsePart = template.slice(match.elseIndex + '{{else}}'.length, match.closeStart);
                out += renderTemplate(truthy ? thenPart : elsePart, scope);
            }
            else if (truthy) {
                const thenPart = template.slice(closeIdx + 2, match.closeStart);
                out += renderTemplate(thenPart, scope);
            }
            cursor = match.closeEnd;
        }
        else {
            const val = lookupPath(scope, tagBody);
            if (val !== undefined && val !== null) {
                out += String(val);
            }
            cursor = closeIdx + 2;
        }
    }

    return out;
}
