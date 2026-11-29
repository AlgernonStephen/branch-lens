import { cleanUserPrompt } from '../agent/conversationFiles.js';
import type { ChronicleNode } from '../types.js';

const conventional = /^(feat|fix|perf|refactor|chore|build|ci|docs|test|release|style|revert)(?:\(([^)]*)\))?!?[:：]\s*/i;
const refName = /^(?:[^\s/]+\/)+[^\s/]+$/;
const command = /(?:^|[\s`])(?:git\s+(?:diff|log|merge|status|commit)|npm\s+(?:run|test|install)|--[a-z][\w-]*)(?=\b)/i;
const han = /\p{Script=Han}/u;
const mergeSubject = /^(?:merge(?:[:：]|\s+(?:branch|branches|pull request|remote|tag|commit)\b)|合(?:并|入)(?:分支|主干|远程|拉取请求))/i;
const placeholderSubject = /^(?:(?:裸|普通|临时|空白)?提交|更新|修改|改动)(?:\s*#?[\d零一二三四五六七八九十]+)?$/u;
const issuePrefix = /^(?:(?:REQ-\d+|\[#\d+\]|#\d+(?=[\s:：-]))[\s:：-]*)+/i;
const chineseAction = /^(实现|微调|防止|采用|编写|开启|记录|补齐|优化|清理|合并|重塑|梳理|对齐|引入|增强|放宽|限制|替换|校验|支持|提供|移除|禁用|启用|关闭|打开|切换|处理|拦截|兜底|同步|持久化|暴露|展示|隐藏|解决|改善|提升|降低|加速|重构|拆分|提取|整理|完善|补充|修改|更新|修复|新增|添加|增加|删除|去掉|调整|改用|改为|加入|升级|修正|维护|发布|撤回|完成|将|让)/;
const actions: Record<string, string> = {
    feat: '新增', fix: '修复', perf: '优化', refactor: '重构', chore: '维护', build: '调整', ci: '调整',
    docs: '补充', test: '补充', release: '发布', style: '调整', revert: '撤回'
};
const areas: Record<ChronicleNode['impactCategory'], string> = {
    frontend: '前端界面', backend: '后端服务', fullstack: '前后端协同', config: '工程配置', docs: '文档', unknown: '项目'
};
const namedChanges: [RegExp, string][] = [
    [/\bgit diff\b.*--name-only|\b(?:diff|change) file lists?\b/i, '改动文件识别'],
    [/\b(?:branch|worktree) tree\b/i, '分支树'],
    [/\b(?:topbar|titlebar|toolbar)\b/i, '顶部工具栏'],
    [/\bwebhooks?\b/i, 'Webhook 回调'],
    [/\b(?:billing|invoices?)\b/i, '账单'],
    [/\bdsh[- ]plugin\b/i, 'DSH 插件'],
    [/\b(?:desktop|electron)\b/i, '桌面端'],
    [/\b(?:canvases|canvas)\b/i, '画布'],
    [/\bdrawers?\b/i, '详情抽屉'],
    [/\bpreviews?\b/i, '预览'],
    [/\b(?:diffs?|compare|comparison)\b/i, '改动对比'],
    [/\bsidebars?\b/i, '侧栏'],
    [/\bshortcuts?\b/i, '快捷键'],
    [/\bfilters?\b/i, '筛选功能'],
    [/\b(?:selects?|dropdowns?)\b/i, '下拉选择'],
    [/\b(?:switch(?:er|es|ing)?|toggles?)\b/i, '切换功能'],
    [/\bplugins?\b/i, '插件'],
    [/\bmcp\b/i, 'MCP 工具'],
    [/\bprox(?:y|ies)\b/i, '代理服务'],
    [/\bworktrees?\b/i, 'Git 工作树'],
    [/\bthemes?\b/i, '主题'],
    [/\blayouts?\b/i, '布局'],
    [/\bchronicle\b/i, '开发历程'],
    [/\b(?:notice|notifications?)\b/i, '通知'],
    [/\bsearch\b/i, '搜索功能'],
    [/\b(?:sign[- ]?in|log[- ]?in|auth)\b/i, '登录流程'],
    [/\b(?:settings|preferences)\b/i, '设置'],
    [/\b(?:readme|docs|documentation)\b/i, '使用文档'],
    [/\b(?:test|tests|smoke)\b/i, '自动化测试'],
    [/\b(?:cache|caching)\b/i, '缓存'],
    [/\b(?:session|conversation)\b/i, '会话'],
    [/\btasks?\b/i, '任务流程'],
    [/\bagents?\b/i, 'Agent 协作'],
    [/\b(?:health|uptime|status)\b/i, '健康检查'],
    [/\b(?:routes?|routing)\b/i, '页面与接口路由'],
    [/\b(?:api|endpoints?|handlers?)\b/i, '接口'],
    [/\b(?:build|package|bundle|packaging|distribution)\b/i, '构建与打包']
];
const genericDirectories = new Set([
    'src', 'server', 'web', 'packages', 'features', 'components', 'lib', 'utils', 'tests', 'test', '__tests__',
    'app', 'apps', 'client', 'frontend', 'backend', 'shared', 'common', 'modules', 'services', 'api', 'routes',
    'hooks', 'internal', 'fixtures', 'dist', 'build'
]);

const length = (text: string) => [...text].length;
const tokenChar = /[\w./@#-]/;
const incompleteGroup = /(?:\([^)]*|（[^）]*|\[[^\]]*|【[^】]*)$/u;
const trailingEllipsis = /(?:\.{2,}|…)+$/u;
function shorten(text: string, limit: number) {
    const clean = text.trim().replace(trailingEllipsis, '…');
    const chars = [...clean];
    if (chars.length <= limit) return clean.replace(incompleteGroup, '').trimEnd();
    const edge = limit - 1;
    let end = edge;
    if (tokenChar.test(chars[edge])) {
        while (end > 0 && tokenChar.test(chars[end - 1])) end--;
        if (end === 0) end = edge;
    }
    const core = chars.slice(0, end).join('').replace(incompleteGroup, '').replace(/[\s,，、:：;；.…-]+$/u, '');
    return core + '…';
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

export function plainChange(subject: string, area?: string) {
    subject = subject.replace(issuePrefix, '');
    const prefix = conventional.exec(subject);
    const kind = prefix?.[1].toLowerCase() ?? '';
    const content = subject.slice(prefix?.[0].length ?? 0).trim().replace(issuePrefix, '');
    if (!area && (mergeSubject.test(content) || placeholderSubject.test(summaryKey(content)))) return;
    if (kind === 'release') {
        const version = /\bv?\d+(?:\.\d+)+(?:[-+][\w.-]+)?\b/i.exec(content)?.[0];
        return '发布版本' + (version ? ' ' + version : '');
    }
    if (han.test(content) && !command.test(content)) {
        const clean = content.replace(/^`+|`+$/g, '');
        const action = actions[kind] ?? '';
        return !action || chineseAction.test(clean) ? clean : action + clean;
    }
    if (mergeSubject.test(content)) return '合并分支改动';
    if (/^initial (?:commit|version)|^init$/i.test(content)) return '建立项目初版';
    const scope = prefix?.[2] ?? '';
    const named = namedChanges.find(([pattern]) => pattern.test(content) || pattern.test(scope))?.[1];
    if (kind === 'docs') return '补充使用文档';
    if (kind === 'test') return '补充自动化测试';
    const maintenance = kind === 'ci' || kind === 'build' || kind === 'chore';
    const topic = named ?? (area && (maintenance ? '工程配置' : kind !== 'perf' && area === '项目' ? '项目内容' : area));
    if (!topic) return;
    const label = /^[A-Z]/.test(topic) ? ` ${topic}` : topic;
    if (kind === 'perf') return `优化${label}性能`;
    const action = actions[kind] ?? (/^(add|introduce|enable|support)\b/i.test(content) ? '新增' :
        /^fix\b/i.test(content) ? '修复' : '更新');
    return action + label;
}

function summaryKey(text: string) {
    return text.trim().replace(/^`+|[\s`，,。！？.!?]+$/gu, '').replace(/\s+/g, ' ').toLowerCase();
}

function changedModules(files: string[]) {
    const modules = new Map<string, string>();
    for (const file of files) {
        const parts = file.split('/');
        const stem = parts.pop()!.split('.')[0];
        const directory = parts.find(part => part && !part.startsWith('.') &&
            !genericDirectories.has(part.toLowerCase()));
        const module = directory ?? (namedChanges.some(([pattern]) => pattern.test(stem)) ? stem : undefined);
        if (!module) continue;
        const key = module.toLowerCase();
        if (!modules.has(key)) modules.set(key, module);
        if (modules.size === 3) break;
    }
    return [...modules.values()].join('、');
}

function changedFileNames(files: string[]) {
    return [...new Set(files.map(file => file.slice(file.lastIndexOf('/') + 1)))].slice(0, 3).join('、');
}

function fallbackSummary(node: ChronicleNode, titles: string[], area: string, working: boolean) {
    if (!working) {
        const titleKeys = new Set(titles.map(summaryKey));
        const points = new Map<string, string>();
        for (const message of node.evidence.commitMessages ?? []) {
            const subject = message.trim();
            if (!subject || mergeSubject.test(subject) || titleKeys.has(summaryKey(subject))) continue;
            const change = plainChange(subject);
            if (!change) continue;
            const point = shorten(change.split(/[。！？!?]/, 1)[0].replace(/[，,、.：:；;\s]+$/u, ''), 48);
            const key = summaryKey(point);
            if (!key || titleKeys.has(key)) continue;
            points.set(key, point);
            if (points.size === 2) break;
        }
        if (points.size) return `同时${[...points.values()].join('，并')}。`;
    }

    const files = node.evidence.changedFiles ?? [];
    const modules = changedModules(files);
    if (working) return modules ? `本地工作区有未提交改动，涉及 ${modules} 模块。` : '本地有尚未提交的改动，可直接对比或继续调整。';
    if (files.length && (node.evidence.commitShas.length === 1 || !modules)) {
        return `改动涉及 ${changedFileNames(files)}。`;
    }
    if (modules) return `主要改动集中在 ${modules} 模块。`;
    return `对应${area}的阶段调整，展开详情可查看提交记录。`;
}

function requirementTitle(title: string, ref: string) {
    const text = title.replace(issuePrefix, '');
    const first = /^[^\s:：]+/.exec(text)?.[0];
    if (first === ref || first && /^(?:feat(?:ure)?|fix|chore|refactor|docs|release|dev|task|hotfix)\/\S+$/i.test(first)) {
        return text.slice(first.length).replace(/^[\s:：]+/u, '').replace(issuePrefix, '');
    }
    return text;
}

export function hasUserPromptTitle(node: ChronicleNode) {
    return node.hasRecordedRequirement === true && !!node.requirementMeta && node.origin.conversationSource !== 'git-inferred';
}

function subtitleKey(text: string) {
    return text.replace(issuePrefix, '').replace(/^(?:(?:麻烦|请|帮我|能不能|能否|已经|已)[\s：:]*)+/u, '')
        .replace(/[\s\p{P}]+/gu, '').toLowerCase();
}

export function chronicleSubtitle(node: ChronicleNode, value: unknown) {
    const phrase = cleanUserPrompt(value).split(/[。！？!?；;]|\.(?=\s|$)/u, 1)[0]
        .replace(/[\s，,、：:]+$/u, '');
    const subtitle = shorten(phrase, 24);
    const key = subtitleKey(subtitle);
    if (!key || placeholderSubject.test(key)) return;
    for (const title of [node.title, node.requirementMeta?.userPrompt ?? '']) {
        const original = subtitleKey(title);
        if (original === key || (key.length >= 6 && original.includes(key) &&
            (subtitle.endsWith('…') || key.length >= original.length * 0.8))) return;
    }
    return subtitle;
}

export function humanizeChronicleNode(node: ChronicleNode, native?: { title: boolean; summary: boolean }) {
    const originalTitle = node.title;
    const requirement = node.requirementOrigin.trim();
    node.hasRecordedRequirement = node.origin.conversationSource !== 'git-inferred' && !!requirement &&
        requirement !== '原始需求尚未记录';
    const area = areas[node.impactCategory];
    if (hasUserPromptTitle(node)) {
        const outcome = node.requirementMeta?.outcomeSummary;
        node.subtitle = chronicleSubtitle(node, node.subtitle);
        for (const message of node.evidence.commitMessages ?? []) {
            if (node.subtitle) break;
            node.subtitle = chronicleSubtitle(node, plainChange(message));
        }
        node.subtitle ??= chronicleSubtitle(node, outcome && plainChange(outcome));
        const summary = node.summary.trim();
        const repeatsChange = !outcome && [node.title, node.subtitle, ...node.evidence.commitMessages ?? []]
            .some(candidate => candidate && summaryKey(candidate) === summaryKey(summary));
        if (!summary || repeatsChange || summary === '尚未记录改进结论' && node.evidence.commitShas.length > 0) {
            node.summary = fallbackSummary(node, [node.title, node.subtitle ?? ''], area, node.status === 'working');
        }
        return;
    }
    const displayTitle = node.requirementMeta ? requirementTitle(originalTitle, node.ref) : originalTitle.trim().replace(issuePrefix, '');
    const bareRef = (!displayTitle || node.status !== 'trunk' && displayTitle === node.ref);
    const subject = !bareRef ? displayTitle : node.evidence.commitMessages?.find(message => {
        const text = message.trim();
        return text && !mergeSubject.test(text) && text !== node.ref;
    })?.trim();
    const rewriteTitle = bareRef || !native?.title && needsPlainTitle(displayTitle);
    const fallbackTitle = node.requirementMeta ? '需求讨论' : '分支迭代：' + node.ref.split('/').slice(1).join('·').replace(/^$/, node.ref);
    const restoredMerge = node.id.startsWith('merged:');
    const mergeTopic = restoredMerge && !bareRef && !native?.title && !conventional.test(displayTitle)
        ? displayTitle.replace(/^merge[:：]\s*/i, '') : '';
    const change = mergeTopic || (rewriteTitle
        ? (subject && plainChange(subject, restoredMerge ? undefined : area)) || (restoredMerge && displayTitle) || fallbackTitle
        : displayTitle);
    const title = chronicleTitleWithTag(change, node, rewriteTitle && !mergeTopic ? 28 : Math.max(28, length(change)));
    if (title !== originalTitle) {
        node.rawTitle ??= originalTitle;
        node.title = title;
    }

    const summary = node.summary.trim();
    if (summary && (native?.summary || node.requirementMeta?.outcomeSummary)) return;
    const working = node.ref === '__working__' || ['working', 'working-tree'].includes(node.status);
    const titles = [originalTitle, node.rawTitle ?? '', subject ?? '', change, title];
    if (!summary || titles.some(candidate => summaryKey(candidate) === summaryKey(summary)) || summary === '尚未记录改进结论' ||
        working && summary === '当前工作区存在未提交的改动' ||
        /^涉及 \d+ 个改动文件$/.test(summary) || node.evidence.commitMessages?.some(message => summaryKey(message) === summaryKey(summary))) {
        node.summary = fallbackSummary(node, titles, area, working);
    }
}
