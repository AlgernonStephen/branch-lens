import type { BranchChangeReport, DiffPlainHighlight } from '../types.js';
import { HttpError } from '../http/errors.js';

type ReportContent = Pick<BranchChangeReport, 'headline' | 'overview' | 'plainChanges' | 'contractChanges' | 'risks' | 'attentionPoints'>;
type MarkdownMeta = Partial<ReportContent & Pick<BranchChangeReport, 'headSha' | 'baseSha' | 'baseRef' | 'agentName' | 'tags' | 'affectedRoutes' | 'requirementOrigin'>>;

function unquote(value: string) {
    return value.trim().replace(/^(["'])([\s\S]*)\1$/, '$2');
}

// 仅解释报告契约中的标量与一维列表，其他 Frontmatter 原样留在 Markdown 中。
const gitSha = /^[0-9a-f]{7,40}$/i;

function validateSha(field: 'headSha' | 'baseSha', value: string) {
    if (!gitSha.test(value)) throw new HttpError(400, `分支说明的 ${field} 必须为 7 至 40 位十六进制 Git SHA`);
}

function frontmatter(header: string, validateShas: boolean): MarkdownMeta {
    const meta: MarkdownMeta = {};
    let list: string[] | undefined;
    for (const line of header.split('\n')) {
        const item = /^\s*-\s+(.+)$/.exec(line);
        if (list && item) {
            list.push(unquote(item[1]));
            continue;
        }
        const field = /^([\w]+):\s*(.*?)\s*$/.exec(line);
        list = undefined;
        if (!field) continue;
        const [, key, value] = field;
        switch (key) {
            case 'tags': case 'affectedRoutes':
                list = meta[key] = [];
                for (const entry of value.replace(/^\[|\]$/g, '').match(/(?:[^,"']+|"[^"]*"|'[^']*')+/g) ?? []) {
                    const text = unquote(entry);
                    if (text) list.push(text);
                }
                break;
            case 'agent': case 'agentName': meta.agentName = unquote(value); break;
            case 'headSha': case 'baseSha': {
                const sha = unquote(value);
                if (validateShas && sha) validateSha(key, sha);
                meta[key] = sha;
                break;
            }
            case 'headline': case 'baseRef': case 'requirementOrigin': meta[key] = unquote(value); break;
        }
    }
    return meta;
}

function sectionName(heading: string) {
    if (/^(需求由来|需求背景)$/.test(heading)) return 'requirement';
    if (/^(概述|总结|overview|summary)/i.test(heading)) return 'overview';
    if (/^(业务变化|核心变化|changes)/i.test(heading)) return 'changes';
    if (/^(接口|契约|contracts?)/i.test(heading)) return 'contracts';
    if (/^(风险|risks?)/i.test(heading)) return 'risks';
    if (/^(验收|注意事项|attention)/i.test(heading)) return 'attention';
    return 'other';
}

function listItems(lines: string[] = []) {
    const items: string[] = [];
    for (const line of lines) {
        const text = line.trim();
        if (!text) continue;
        const bullet = /^(?:[-*+]|\d+[.)])\s+(.+)$/.exec(text);
        if (bullet || !items.length || !/^\s/.test(line)) items.push(bullet?.[1] ?? text);
        else items[items.length - 1] += ' ' + text;
    }
    return items;
}

function changeCard(text: string): DiffPlainHighlight {
    const match = /^(?:\*\*(.+?)\*\*|([^：:]+)[：:])\s*[：:]?\s*(.*)$/.exec(text);
    const title = match?.[1] || match?.[2] || text;
    return { title, whatChanged: match?.[3] || text, userImpact: match?.[3] || title, category: '体验与逻辑优化' };
}

export function parseBranchReportMarkdown(markdown: string, meta: MarkdownMeta = {}, validateShas = false) {
    const normalized = markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const header = /^---[ \t]*\n([\s\S]*?)^---[ \t]*(?:\n|$)/m.exec(normalized);
    const hasHeader = header?.index === 0;
    const fields = hasHeader ? frontmatter(header[1], validateShas) : {};
    if (validateShas) {
        if (meta.headSha !== undefined) validateSha('headSha', meta.headSha);
        if (meta.baseSha !== undefined) validateSha('baseSha', meta.baseSha);
    }
    const body = hasHeader ? normalized.slice(header[0].length) : normalized;
    const sections = new Map<string, string[]>();
    let section = 'intro', title = '', fence = '';
    for (const line of body.split('\n')) {
        const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
        if (!fence && !marker) {
            const heading = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line);
            if (heading && (heading[1] !== '###' || section === 'requirement' || sectionName(heading[2]) === 'requirement')) {
                if (heading[1] === '#') title ||= heading[2];
                else section = sectionName(heading[2]);
                continue;
            }
        }
        if (marker && (!fence || marker.startsWith(fence))) fence = fence ? '' : marker;
        if (!sections.has(section)) sections.set(section, []);
        sections.get(section)!.push(line);
    }
    const plainChanges = meta.plainChanges ?? listItems(sections.get('changes')).map(changeCard);
    const intro = sections.get('intro')?.join('\n').trim().split(/\n\s*\n/, 1)[0];
    const overview = meta.overview || sections.get('overview')?.join('\n').trim() || intro;
    const firstParagraph = [...sections.values()].map(lines => lines.join('\n').trim()).find(Boolean)?.split(/\n\s*\n/, 1)[0];
    const headline = meta.headline || fields.headline || title || overview?.match(/^[^。！？.!?\n]+[。！？.!?]?/)?.[0]
        || plainChanges[0]?.title || firstParagraph?.split('\n', 1)[0] || '';
    const requirementOrigin = meta.requirementOrigin || fields.requirementOrigin || sections.get('requirement')?.join('\n').trim();
    return {
        ...fields, ...meta, agentName: meta.agentName || fields.agentName || 'External Agent',
        ...(requirementOrigin ? { requirementOrigin } : {}),
        headline, overview: overview || headline, plainChanges,
        contractChanges: meta.contractChanges ?? listItems(sections.get('contracts')),
        risks: meta.risks ?? listItems(sections.get('risks')),
        attentionPoints: meta.attentionPoints ?? listItems(sections.get('attention')), markdown
    };
}

export function renderBranchReportMarkdown(report: ReportContent & MarkdownMeta) {
    const lines = [`# ${report.headline}`, '', '## 概述', '', report.overview];
    if (report.requirementOrigin) lines.push('', '## 需求由来', '', report.requirementOrigin);
    const sections: [string, string[] | undefined][] = [
        ['业务变化', report.plainChanges.map(card => [
            `**${card.title}** ${card.whatChanged}`, card.userImpact,
            card.relatedFiles?.length ? `涉及文件：${card.relatedFiles.join('、')}` : ''
        ].filter(Boolean).join('\n  '))],
        ['接口与契约', report.contractChanges], ['风险', report.risks], ['验收与注意事项', report.attentionPoints],
        ['涉及路由', report.affectedRoutes], ['标签', report.tags]
    ];
    for (const [name, items] of sections) {
        if (items?.length) lines.push('', '## ' + name, '', ...items.map(item => '- ' + item));
    }
    return lines.join('\n') + '\n';
}
