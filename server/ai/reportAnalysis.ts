import type { BranchAnalysis, BranchChangeReport, BranchNode } from '../types.js';

export function externalReportSource(report: BranchChangeReport) {
    return {
        aiPowered: true, sourceKind: 'external-agent' as const, agentName: report.agentName, reportSource: report.source,
        reportMarkdown: report.markdown, reportStale: !!report.stale, reportSha: report.headSha
    };
}

export function reportBranchAnalysis(report: BranchChangeReport, branch?: BranchNode): BranchAnalysis {
    const comparedToRef = report.baseRef ?? branch?.parentBranch ?? report.ref;
    return {
        ref: report.ref, sha: report.currentHeadSha ?? report.headSha, comparedToRef, comparedToLabel: comparedToRef,
        comparedToSha: report.baseSha ?? branch?.mergeBaseSha ?? '', summary: report.headline,
        highlights: report.plainChanges.length ? report.plainChanges.map(card => card.title) : [report.overview],
        tags: report.tags ?? [], usedScreenshots: false, createdAt: report.createdAt, ...externalReportSource(report)
    };
}

export function agentOnlyReason(report: BranchChangeReport | null) {
    return report ? `外部 Agent 说明基于旧提交 ${report.headSha.slice(0, 12)}，仅展示当前版本的本地差异。`
        : '仅使用外部开发 Agent 说明，尚未收到该分支的 Agent 提交报告。';
}
