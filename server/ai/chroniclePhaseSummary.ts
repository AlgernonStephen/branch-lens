import { cleanUserPrompt, excerpt } from '../agent/conversationFiles.js';
import type { ChronicleGranularity, ChronicleNode, ChroniclePhase } from '../types.js';
import { hasUserPromptTitle, plainChange } from './chronicleHumanizer.js';

export const mechanicalPhaseText = /共包含|个节点|模块化重构|状态收敛|架构演进|提升可维护性|赋能|沉淀|一级父链|汇总开发分支、任务交付与工作区改动/u;
const vagueTopic = /^(?:分支迭代|PR #\d+|开发提交|需求讨论$|更新(?:项目内容|前端界面|后端服务|代码)$|合并分支改动$|尚未记录|当前工作区|对应.+阶段调整|主要改动集中|整理(?:开发)?改动$|优化代码$|完善功能$|(?:裸|普通|临时)?提交[零一二三四五六七八九十\d]*$)/iu;

function topic(value: unknown) {
    const phrase = cleanUserPrompt(value, 120).split(/[，。！？；!?;]|\.(?=\s|$)/u, 1)[0].replace(/[、：:…]+$/u, '').trim();
    return /\p{Script=Han}/u.test(phrase) && !mechanicalPhaseText.test(phrase) && !vagueTopic.test(phrase) ? phrase : undefined;
}

function phaseItem(node: ChronicleNode) {
    const subtitle = topic(node.subtitle);
    if (subtitle) return { text: subtitle, node, rank: 3, discussion: false };
    let commit: string | undefined;
    for (const message of node.evidence.commitMessages ?? []) {
        commit = topic(plainChange(message));
        if (commit) break;
    }
    const outcome = topic(node.requirementMeta?.outcomeSummary);
    const discussion = hasUserPromptTitle(node) && !commit && !outcome && !node.evidence.commitShas.length;
    const text = discussion ? topic(node.title) : topic(node.title) ?? commit ?? outcome ?? topic(node.summary);
    if (text) return { text, node, rank: discussion ? 1 : 2, discussion };
    if (node.status === 'working') return { text: '检查手头还没提交的改动', node, rank: 1, discussion: false };
}

function listTopics(items: { text: string }[], limit: number) {
    const labels = items.map(({ text }) => `「${[...text].length <= limit ? text : excerpt(text, limit - 1) + '…'}」`);
    return labels.length < 2 ? labels.join('') : labels.slice(0, -1).join('、') + '和' + labels.at(-1);
}

export function buildLocalPhaseSummary(phase: ChroniclePhase, phaseNodes: ChronicleNode[], granularity: ChronicleGranularity) {
    const daily = phase.id.startsWith('date:');
    const lead = daily ? '这一天' : '这阶段';
    const unique = new Map<string, NonNullable<ReturnType<typeof phaseItem>>>();
    for (const node of phaseNodes) {
        const item = phaseItem(node);
        if (!item) continue;
        const key = item.text.replace(/[\s\p{P}]+/gu, '').toLowerCase();
        const previous = unique.get(key);
        if (!previous || item.rank >= previous.rank) unique.set(key, item);
    }
    const items = [...unique.values()].sort((a, b) => b.rank - a.rank || b.node.timestamp.localeCompare(a.node.timestamp));
    const changes = items.filter(item => !item.discussion).slice(0, 4);
    const discussions = items.filter(item => item.discussion).slice(0, changes.length ? 1 : 3);
    if (!changes.length) {
        if (discussions.length) return `${lead}主要聊了${listTopics(discussions, 18)}，对话里还没记下具体改动。`;
        if (phaseNodes.every(node => !node.evidence.commitShas.length) && granularity === 'requirement') {
            return `${lead}留下了对话记录，暂时还看不出具体讨论了什么或做了哪些改动。`;
        }
        if (phaseNodes.some(node => node.evidence.commitShas.length)) {
            return `${lead}有 Git 改动留下来，提交说明里没写清具体做了什么。`;
        }
        return `${lead}留了任务和分支记录，里面暂时没写清具体做了什么。`;
    }

    const mixed = changes.length < 4 && discussions.length > 0;
    const highlights = listTopics(changes, mixed ? 15 : changes.length === 4 ? 13 : 19);
    if (mixed) return `${lead}的改动主要是${highlights}。另外还聊了${listTopics(discussions, 15)}。`;
    const categories = new Set(changes.map(item => item.node.impactCategory));
    if (changes.length === 1 && changes[0].node.status === 'working') {
        return `${lead}的重点是${highlights}，这部分还在本地工作区，没提交。`;
    }
    if (categories.has('fullstack') || categories.has('frontend') && categories.has('backend')) {
        return `${lead}页面和服务都动了，主要做了${highlights}。`;
    }
    if (categories.has('frontend') || categories.has('backend')) {
        const side = categories.has('frontend') ? '页面' : '服务';
        return `${lead}的活儿主要在${side}这边，忙的是${highlights}。`;
    }
    if (phase.id === 'git-history') return `${lead}主干上主要做了${highlights}。`;
    if (phase.id === 'git-branches') return `${lead}分支上的工作主要是${highlights}。`;
    return `${lead}主要跟进了${highlights}。`;
}
