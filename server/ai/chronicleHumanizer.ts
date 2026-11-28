import type { ChronicleNode } from '../types.js';

const conventional = /^(feat|fix|perf|refactor|chore|build|ci|docs|test|release|style|revert)(?:\([^)]*\))?!?[:：]\s*/i;
const refName = /^(?:[^\s/]+\/)+[^\s/]+$/;
const command = /(?:^|[\s`])(?:git\s+(?:diff|log|merge|status|commit)|npm\s+(?:run|test|install)|--[a-z][\w-]*)(?=\b)/i;
const han = /\p{Script=Han}/u;
const actions: Record<string, string> = {
    feat: '新增', fix: '修复', perf: '优化', refactor: '重构', chore: '维护', build: '调整', ci: '调整',
    docs: '补充', test: '补充', release: '发布', style: '调整', revert: '撤回'
};
const areas: Record<ChronicleNode['impactCategory'], string> = {
    frontend: '前端界面', backend: '后端服务', fullstack: '前后端协同', config: '工程配置', docs: '文档', unknown: '项目'
};
const namedChanges: [RegExp, string][] = [
    [/\bgit diff\b.*--name-only|\b(?:diff|change) file lists?\b/i, '改动文件识别'],
    [/\b(?:project )?chronicle (?:aggregation|canvas|swimlane|timeline)|\bchronicle\b/i, '开发历程'],
    [/\b(?:branch|worktree) tree\b/i, '分支树'],
    [/\b(?:topbar|titlebar|toolbar)\b/i, '顶部工具栏'],
    [/\bnotice|notifications?\b/i, '通知'],
    [/\bsearch\b/i, '搜索功能'],
    [/\b(?:sign[- ]?in|log[- ]?in|auth)\b/i, '登录流程'],
    [/\b(?:settings|preferences)\b/i, '设置'],
    [/\b(?:readme|docs|documentation)\b/i, '使用文档'],
    [/\b(?:test|tests|smoke)\b/i, '自动化测试'],
    [/\b(?:build|package|packaging|distribution)\b/i, '构建与打包'],
    [/\b(?:cache|caching)\b/i, '缓存'],
    [/\b(?:route|routing)\b/i, '页面与接口路由'],
    [/\b(?:session|conversation)\b/i, '会话'],
    [/\b(?:api|endpoint)\b/i, '接口']
];

const length = (text: string) => [...text].length;
function shorten(text: string, limit: number) {
    return length(text) <= limit ? text : [...text].slice(0, limit - 1).join('').trimEnd() + '…';
}

export function needsPlainTitle(title: string) {
    const text = title.trim();
    return length(text) > 22 || conventional.test(text) || refName.test(text) || command.test(text) ||
        /[`\n]|^#\s|\b(?:REQ-\d+|[\w.-]+\/[\w.-]+)\b/i.test(text) || !han.test(text);
}

export function isPlainAiTitle(title: string) {
    return !needsPlainTitle(title) && !/[.!?。！？]/.test(title.replace(/\bv?\d+(?:\.\d+)+\b/g, ''));
}

export function chronicleTitleWithTag(title: string, node: ChronicleNode, limit: number) {
    const tag = node.branchMeta?.tagNames?.[0];
    if (!tag) return shorten(title, limit);
    const shortVersion = length(tag) <= limit - 6 && /^v\d[\w.-]*$|^release[-/][\w.-]+$/i.test(tag);
    const label = shortVersion ? tag : 'tag:' + tag;
    const suffix = `（${shorten(label, limit - 6)}）`;
    const core = title === `发布版本 ${tag}` ? '发布版本' : title;
    return shorten(core, limit - length(suffix)) + suffix;
}

function plainChange(subject: string, area: string) {
    const prefix = conventional.exec(subject);
    const kind = prefix?.[1].toLowerCase() ?? '';
    const content = subject.slice(prefix?.[0].length ?? 0).trim();
    if (kind === 'release') {
        const version = /\bv?\d+(?:\.\d+)+(?:[-+][\w.-]+)?\b/i.exec(content)?.[0];
        return '发布版本' + (version ? ' ' + version : '');
    }
    if (han.test(content) && !command.test(content)) {
        const clean = content.replace(/^`+|`+$/g, '');
        const action = actions[kind] ?? '';
        return !action || /^(新增|增加|添加|加入|支持|升级|调整|完善|优化|修复|重构|维护|更新|补充|发布|移除|删除|撤回|合并|将|让)/.test(clean)
            ? clean : action + clean;
    }
    if (/^merge (?:branch|pull request|remote)/i.test(content)) return '合并分支改动';
    if (/^initial (?:commit|version)|^init$/i.test(content)) return '建立项目初版';
    const named = namedChanges.find(([pattern]) => pattern.test(content))?.[1];
    if (kind === 'perf') return `优化${named ?? area}性能`;
    if (kind === 'docs') return '补充使用文档';
    if (kind === 'test') return '补充自动化测试';
    if (kind === 'ci' || kind === 'build' || kind === 'chore') return (actions[kind] ?? '调整') + (named ?? '工程配置');
    const action = actions[kind] ?? (/^(add|introduce|enable|support)\b/i.test(content) ? '新增' :
        /^fix\b/i.test(content) ? '修复' : '更新');
    return action + (named ?? (area === '项目' ? '项目内容' : area));
}

export function humanizeChronicleNode(node: ChronicleNode, native?: { title: boolean; summary: boolean }) {
    const originalTitle = node.title;
    const requirement = node.requirementOrigin.trim();
    node.hasRecordedRequirement = node.origin.conversationSource !== 'git-inferred' && !!requirement &&
        requirement !== '原始需求尚未记录';
    const area = areas[node.impactCategory];
    const bareRef = node.status !== 'trunk' && originalTitle === node.ref;
    const subject = !bareRef ? originalTitle : node.evidence.commitMessages?.find(message => message.trim() &&
        !/^merge (?:branch|pull request|remote)/i.test(message) && message.trim() !== node.ref);
    const rewriteTitle = bareRef || !native?.title && needsPlainTitle(originalTitle);
    const change = rewriteTitle ? (subject ? plainChange(subject, area) :
        '分支迭代：' + node.ref.split('/').slice(1).join('·').replace(/^$/, node.ref)) : originalTitle;
    const title = chronicleTitleWithTag(change, node, rewriteTitle ? 28 : Math.max(28, length(change)));
    if (title !== originalTitle) {
        node.rawTitle ??= originalTitle;
        node.title = title;
    }

    const summary = node.summary.trim();
    if (summary && (native?.summary || node.requirementMeta?.outcomeSummary)) return;
    if (!summary || summary === originalTitle.trim() || summary === '尚未记录改进结论' ||
        /^涉及 \d+ 个改动文件$/.test(summary) || node.evidence.commitMessages?.some(message => message.trim() === summary)) {
        const commits = node.branchMeta?.commitCount ?? node.evidence.commitShas.length;
        const files = node.evidence.changedFilesCount;
        const core = !bareRef && node.evidence.commitMessages?.includes(summary) ? plainChange(summary, area) : change;
        const scope = [files ? `${files} 个改动文件` : '', commits ? `${commits} 个提交` : ''].filter(Boolean).join('、');
        node.summary = `${shorten(core.replace(/[。！？]+$/, ''), 72)}。` + (scope ? `本次涉及${area}，记录了 ${scope}。` : '');
    }
}
