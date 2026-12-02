// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChronicleEdge, ChronicleNode, ChroniclePhase } from '../../types';
import { ChronicleDetailDrawer } from './ChronicleDetailDrawer';
import { ChronicleSwimlaneGraph, type ChronicleCanvasHandle } from './ChronicleSwimlaneGraph';
import {
  SWIMLANE_NODE_H,
  SWIMLANE_PHASE_HEADER_H,
  SWIMLANE_ROW_GAP,
  SWIMLANE_STICKY_PILL_GUTTER_OFFSET,
  SWIMLANE_STICKY_PILL_H,
  sanitizeChroniclePreviewText,
} from './chronicleMeta';
import { useTaskStore } from '../../stores/taskStore';
import { useRepoStore } from '../../stores/repoStore';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makePhase(id: string, order: number, nodeIds: string[]): ChroniclePhase {
  return {
    id,
    order,
    title: `阶段 ${order}`,
    goal: `完成阶段 ${order} 关键交付`,
    summary: '',
    nodeIds,
  };
}

function makeRequirementNode(
  id: string,
  turnIndex: number,
  overrides: Partial<ChronicleNode> = {},
): ChronicleNode {
  return {
    id,
    phaseId: 'phase-1',
    ref: 'main',
    parentRef: 'main',
    sha: `sha-${id}-00000000`,
    shortSha: `88a99${String(turnIndex).padStart(2, '0')}`,
    mergeBaseSha: '1111111111111111',
    timestamp: `2026-11-29T10:${String(turnIndex).padStart(2, '0')}:00.000Z`,
    status: 'trunk',
    title: `需求卡片 #${turnIndex}`,
    rawTitle: `feat(REQ-026): raw technical commit title #${turnIndex}`,
    requirementOrigin: `# REQ-026-BACKEND · 视觉精修\n> - 修改 \`server/ai/chronicle.ts\` 的 **布局逻辑**，参见 [设计文档](https://example.com/spec)`,
    hasRecordedRequirement: true,
    summary: '完成对应模块的视觉收敛与可读性精修。',
    improvements: ['移除卡片多余胶囊边框', '抽屉头部高度收敛至 96-125px'],
    impactCategory: 'fullstack',
    origin: {
      kind: 'agent-chronicle',
      label: 'Codex 对话',
      conversationSource: 'codex',
      sourceChannel: 'codex-cli',
    },
    evidence: {
      changedFilesCount: 13,
      changedFiles: ['web/src/features/chronicle/ChronicleCanvasItems.tsx'],
      commitShas: ['88a9932000000000', '77b8811000000000'],
      commitMessages: ['polish(chronicle): card badges', 'polish(chronicle): sticky rail'],
      comparePair: { baseRef: '1111111', targetRef: 'main' },
    },
    requirementMeta: {
      turnIndex,
      conversationSource: 'codex',
      sessionId: `sess-${turnIndex}`,
      sessionTitle: `Codex 需求规划会话 #${turnIndex}`,
      userPrompt: `# REQ-026-BACKEND · 视觉精修\n> - 修改 \`server/ai/chronicle.ts\` 的 **布局逻辑**，参见 [设计文档](https://example.com/spec)`,
      outcomeSummary: '已完成全栈视觉精修并验证通过。',
      linkedCommitCount: 2,
      linkedRefs: ['main', 'feat/req-026'],
    },
    ...overrides,
  };
}

describe('REQ-026: 开发历程视觉精修（卡片去胶囊 + 抽屉瘦身 + 60fps 左侧粘性轨签）', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useTaskStore.setState({ composerDraft: null });
    useRepoStore.setState({ repo: null });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('1. sanitizeChroniclePreviewText 清洗 Markdown 噪声符号，且保留完整语义与标识名', () => {
    const raw = [
      '# REQ-024-BACKEND · 历史节点修复',
      '## 子标题说明',
      '> - 修改 `server/ai/chronicle.ts` 中的 **layout_engine** 与 __token_map__',
      '+ 同步查看 [架构文档](https://example.com/arch) 和 ![预览图](https://example.com/p.png)',
      '* 兼容 *斜体重点* 与 snake_case_identifier',
      '```ts',
      '```',
    ].join('\n');

    const cleaned = sanitizeChroniclePreviewText(raw);
    expect(cleaned).not.toMatch(/(^|\s)#{1,6}\s/);
    expect(cleaned).not.toContain('`');
    expect(cleaned).not.toContain('**');
    expect(cleaned).not.toContain('__');
    expect(cleaned).not.toContain('https://example.com/arch');
    expect(cleaned).not.toContain('```');
    expect(cleaned).toContain('REQ-024-BACKEND · 历史节点修复');
    expect(cleaned).toContain('server/ai/chronicle.ts');
    expect(cleaned).toContain('layout_engine');
    expect(cleaned).toContain('架构文档');
    expect(cleaned).toContain('斜体重点');
    expect(cleaned).toContain('snake_case_identifier');
    expect(cleaned).not.toContain('\n');
  });

  it('2. 卡片渲染去胶囊降噪：合并轮次+来源、单行等宽坐标+提交数、无裸 Markdown 符号，保留关键 testid', () => {
    // REQ-036 起对话节点以清洗后的用户原话为主标题（.bl-ch-node-title），下方摘要区展示改动总结（不再重复原话）
    const reqNode = makeRequirementNode('req:65', 65, {
      title: `# REQ-026-BACKEND · 视觉精修\n> - 修改 \`server/ai/chronicle.ts\` 的 **布局逻辑**，参见 [设计文档](https://example.com/spec)`,
      subtitle: '收敛卡片胶囊与布局逻辑',
      summary: '> 完成 `chronicle.css` 的 **视觉收敛** 与 [可读性](https://example.com/read) 精修。',
    });
    const branchNode = makeRequirementNode('branch:feat-1', 66, {
      status: 'merged',
      ref: 'feat/polish',
      shortSha: '99c1122',
      requirementMeta: undefined,
      hasRecordedRequirement: false,
      requirementOrigin: '',
      summary: '## 优化卡片信息密度与 `chronicle.css` 对比度',
      branchMeta: {
        commitCount: 17,
        absorbedTrunkCommits: 6,
      },
    });
    const noCommitNode = makeRequirementNode('req:67', 67, {
      shortSha: '',
      sha: '',
      requirementMeta: {
        turnIndex: 67,
        conversationSource: 'dsh',
        userPrompt: '> 记录一个尚未产生代码提交的方案讨论',
        linkedCommitCount: 0,
        linkedRefs: ['main'],
      },
    });

    const nodes = [reqNode, branchNode, noCommitNode];
    const edges: ChronicleEdge[] = [
      { id: 'e1', fromId: 'req:65', toId: 'branch:feat-1', kind: 'fork' },
      { id: 'e2', fromId: 'req:65', toId: 'req:67', kind: 'trunk' },
    ];
    const phases = [makePhase('phase-1', 1, nodes.map((n) => n.id))];

    act(() => {
      root.render(
        <ChronicleSwimlaneGraph
          repoKey="req026-cards"
          baseBranch="main"
          phases={phases}
          nodes={nodes}
          edges={edges}
          selectedNodeId={null}
          savedCamera={{ x: 24, y: 20, zoom: 1 }}
          cameraInitialized={true}
          onSelectNode={() => {}}
        />,
      );
    });

    const reqCard = container.querySelector('[data-chronicle-node-id="req:65"]') as HTMLElement;
    expect(reqCard).not.toBeNull();
    expect(reqCard.querySelector('[data-testid="chronicle-turn-badge"]')?.textContent).toBe('#65');
    expect(reqCard.textContent).toContain('✦ Codex 对话');
    expect(reqCard.querySelector('[data-testid="chronicle-req-commits"]')?.textContent).toBe('2 提交');
    // Card prompt title & summary preview both strip raw Markdown symbols (REQ-026 + REQ-036)
    const titleEl = reqCard.querySelector('.bl-ch-node-title') as HTMLElement;
    expect(titleEl.textContent).toContain('REQ-026-BACKEND · 视觉精修');
    expect(titleEl.textContent).toContain('server/ai/chronicle.ts');
    expect(titleEl.textContent).not.toContain('# REQ-026-BACKEND');
    expect(titleEl.textContent).not.toContain('`');
    expect(titleEl.textContent).not.toContain('**');
    expect(titleEl.textContent).not.toContain('https://example.com/spec');
    const previewEl = reqCard.querySelector('.bl-ch-node-origin') as HTMLElement;
    expect(previewEl.textContent).toContain('chronicle.css');
    expect(previewEl.textContent).toContain('视觉收敛');
    expect(previewEl.textContent).not.toContain('`');
    expect(previewEl.textContent).not.toContain('**');
    expect(previewEl.textContent).not.toContain('https://example.com/read');
    // No old .bl-ch-meta-chip pill box in Row 2
    expect(reqCard.querySelector('.bl-ch-meta-chip')).toBeNull();
    // Status uses minimal dot + text
    expect(reqCard.querySelector('.bl-ch-status-inline .bl-ch-status-dot')).not.toBeNull();

    const branchCard = container.querySelector('[data-chronicle-node-id="branch:feat-1"]') as HTMLElement;
    expect(branchCard.querySelector('[data-testid="chronicle-branch-commits"]')?.textContent).toBe('17 提交');
    expect(branchCard.querySelector('[data-testid="chronicle-absorbed-commits"]')?.textContent).toContain(
      '含 6 历史提交',
    );
    expect(branchCard.querySelector('.bl-ch-node-origin')?.textContent).not.toContain('## ');
    expect(branchCard.querySelector('.bl-ch-node-origin')?.textContent).not.toContain('`');

    const latestCard = container.querySelector('[data-chronicle-node-id="req:67"]') as HTMLElement;
    expect(latestCard.querySelector('[data-testid="chronicle-latest-badge"]')?.textContent).toBe('最新');
    expect(latestCard.querySelector('.bl-ch-node-ref')?.textContent).toContain('main');
    expect(latestCard.querySelector('.bl-ch-node-ref')?.textContent).toContain('无提交');
  });

  it('3. 需求抽屉头部瘦身（rawTitle/sessionTitle/linkedRefs 移入技术溯源），长原文默认折叠可展开且切换节点重置，底栏为「创建分支」且划词引用正常', () => {
    const longPrompt = [
      '# REQ-026-BACKEND · 保留完整原始 Markdown 需求',
      '第一行背景说明：完整原文在抽屉中绝不被清洗或删减，并且保持可选取。',
      '第二行细节说明：请确保 `server/ai/chronicle.ts` 返回完整的上下文结构。',
      '第三行验收要求：卡片去胶囊降噪且抽屉首屏直出改进结论。',
      '第四行边界要求：四套主题（浅色玻璃、暗色玻璃、浅色图纸、暗色图纸）全部保持高可读性。',
      '第五行补充说明：当内容超过 180 字或 4 行时默认折叠，并提供展开全文与收起原文切换按钮。',
    ].join('\n');

    const longNode = makeRequirementNode('req:long-1', 65, {
      requirementOrigin: longPrompt,
      requirementMeta: {
        turnIndex: 65,
        conversationSource: 'codex',
        sessionId: 'sess-65',
        sessionTitle: '长原文溯源会话',
        userPrompt: longPrompt,
        outcomeSummary: '首屏直接呈现的 AI 改进结论。',
        linkedCommitCount: 2,
        linkedRefs: ['main', 'feat/req-026'],
      },
    });
    const nextNode = makeRequirementNode('req:long-2', 66, {
      requirementOrigin: longPrompt,
      requirementMeta: {
        turnIndex: 66,
        conversationSource: 'codex',
        sessionId: 'sess-66',
        sessionTitle: '第二节点长原文会话',
        userPrompt: longPrompt,
        outcomeSummary: '第二节点 AI 改进结论。',
        linkedCommitCount: 1,
        linkedRefs: ['main'],
      },
    });

    act(() => {
      root.render(
        <ChronicleDetailDrawer
          node={longNode}
          baseBranch="main"
          phase={makePhase('phase-1', 5, ['req:long-1'])}
          onClose={() => {}}
        />,
      );
    });

    const drawer = container.querySelector('[data-testid="chronicle-detail-drawer"]') as HTMLElement;
    const head = drawer.querySelector('.bl-ch-drawer-head') as HTMLElement;
    expect(head.querySelector('[data-testid="chronicle-drawer-turn-badge"]')?.textContent).toBe('#65');
    // Slim header does NOT render rawTitle, sessionTitle, or linkedRefs
    expect(head.querySelector('[data-testid="chronicle-raw-title"]')).toBeNull();
    expect(head.querySelector('[data-testid="chronicle-drawer-session-title"]')).toBeNull();
    expect(head.querySelector('[data-testid="chronicle-drawer-linked-refs"]')).toBeNull();

    // Long requirement text keeps full untouched raw Markdown in DOM, clamped by default, expandable
    const reqBox = drawer.querySelector('[data-testid="chronicle-drawer-requirement-text"]') as HTMLElement;
    expect(reqBox.getAttribute('data-clamped')).toBe('true');
    expect(reqBox.getAttribute('data-chronicle-selectable')).toBe('true');
    expect(reqBox.textContent).toContain('# REQ-026-BACKEND · 保留完整原始 Markdown 需求');
    expect(reqBox.textContent).toContain('`server/ai/chronicle.ts`');

    const expandBtn = drawer.querySelector('[data-testid="chronicle-req-expand-btn"]') as HTMLButtonElement;
    expect(expandBtn).not.toBeNull();
    expect(expandBtn.textContent).toBe('展开全文');
    expect(expandBtn.getAttribute('aria-expanded')).toBe('false');

    act(() => {
      expandBtn.click();
    });
    expect(reqBox.getAttribute('data-clamped')).toBe('false');
    expect(expandBtn.textContent).toBe('收起原文');
    expect(expandBtn.getAttribute('aria-expanded')).toBe('true');

    // Footer button renamed from Fork -> 创建分支
    const forkBtn = drawer.querySelector('[data-testid="chronicle-fork-task-btn"]') as HTMLButtonElement;
    expect(forkBtn.textContent?.trim()).toBe('创建分支');

    // Expand tech details panel -> rawTitle, sessionTitle, linkedRefs all visible
    act(() => {
      (drawer.querySelector('[data-testid="chronicle-tech-details-toggle"]') as HTMLButtonElement).click();
    });
    const techPanel = drawer.querySelector('[data-testid="chronicle-tech-details-panel"]') as HTMLElement;
    expect(techPanel.querySelector('[data-testid="chronicle-raw-title"]')?.textContent).toContain(
      'feat(REQ-026): raw technical commit title #65',
    );
    expect(techPanel.querySelector('[data-testid="chronicle-drawer-session-title"]')?.textContent).toContain(
      '长原文溯源会话',
    );
    expect(techPanel.querySelector('[data-testid="chronicle-drawer-linked-refs"]')?.textContent).toContain(
      'feat/req-026',
    );

    // Selection-to-task quote still works cleanly on requirement text
    const textNode = reqBox.querySelector('.bl-ch-callout-text')?.firstChild;
    expect(textNode).not.toBeNull();
    const range = document.createRange();
    range.setStart(textNode as Node, 0);
    range.setEnd(textNode as Node, 20);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    act(() => {
      document.dispatchEvent(new Event('selectionchange'));
    });
    const selBar = drawer.querySelector('[data-testid="chronicle-selection-bar"]') as HTMLElement;
    expect(selBar).not.toBeNull();
    act(() => {
      (selBar.querySelector('[data-testid="chronicle-selection-to-task"]') as HTMLButtonElement).click();
    });
    expect(useTaskStore.getState().composerDraft?.defaultInstruction).toContain('REQ-026-BACKEND');

    // Switching node.id resets reqExpanded back to collapsed (data-clamped="true")
    act(() => {
      root.render(
        <ChronicleDetailDrawer
          node={nextNode}
          baseBranch="main"
          phase={makePhase('phase-1', 5, ['req:long-2'])}
          onClose={() => {}}
        />,
      );
    });
    const reqBoxAfterSwitch = container.querySelector(
      '[data-testid="chronicle-drawer-requirement-text"]',
    ) as HTMLElement;
    expect(reqBoxAfterSwitch.getAttribute('data-clamped')).toBe('true');
  });

  it('4. 左侧粘性轨签：世界左轨滚出且 zoom>=0.55 时显示并同步 translate3d；滚回左端或 zoom<0.55 时隐藏；空主干轨收拢时不渲染 data-trunk="true"', () => {
    const trunkNode = makeRequirementNode('trunk:1', 1, {
      ref: 'main',
      status: 'trunk',
    });
    const branchNode = makeRequirementNode('branch:1', 2, {
      ref: 'feat/lane-1',
      status: 'active',
    });
    const phases = [makePhase('phase-1', 1, ['trunk:1', 'branch:1'])];
    const edges: ChronicleEdge[] = [{ id: 'e-fork', fromId: 'trunk:1', toId: 'branch:1', kind: 'fork' }];
    const handleRef = React.createRef<ChronicleCanvasHandle>();

    // Case A: scrolled right past world left rail at zoom = 1 -> sticky rail visible & pills aligned to cam.y / cam.zoom
    act(() => {
      root.render(
        <ChronicleSwimlaneGraph
          repoKey="req026-sticky"
          baseBranch="main"
          phases={phases}
          nodes={[trunkNode, branchNode]}
          edges={edges}
          selectedNodeId={null}
          savedCamera={{ x: -240, y: 30, zoom: 1 }}
          cameraInitialized={true}
          canvasHandleRef={handleRef}
          onSelectNode={() => {}}
        />,
      );
    });

    const stickyRail = container.querySelector('[data-testid="chronicle-sticky-lane-rail"]') as HTMLElement;
    expect(stickyRail).not.toBeNull();
    expect(stickyRail.getAttribute('data-visible')).toBe('true');

    const pills = Array.from(stickyRail.querySelectorAll<HTMLElement>('.bl-ch-sticky-lane-pill'));
    expect(pills.length).toBe(2);
    expect(pills[0].getAttribute('data-trunk')).toBe('true');
    expect(pills[1].getAttribute('data-trunk')).toBe('false');

    const expectedY0 = Math.round(
      30 + (SWIMLANE_PHASE_HEADER_H + 20 - SWIMLANE_STICKY_PILL_GUTTER_OFFSET) * 1 - SWIMLANE_STICKY_PILL_H / 2,
    );
    const expectedY1 = Math.round(
      30 +
        (SWIMLANE_PHASE_HEADER_H + 20 + (SWIMLANE_NODE_H + SWIMLANE_ROW_GAP) - SWIMLANE_STICKY_PILL_GUTTER_OFFSET) *
          1 -
        SWIMLANE_STICKY_PILL_H / 2,
    );
    expect(stickyRail.getAttribute('data-placement')).toBe('lane-gutter');
    expect(pills[0].style.transform).toBe(`translate3d(0, ${expectedY0}px, 0)`);
    expect(pills[1].style.transform).toBe(`translate3d(0, ${expectedY1}px, 0)`);
    // BL-QA-26: Sticky lane pills stay strictly above each lane's card top (never overlapping card body!)
    const lane0CardTop = 30 + (SWIMLANE_PHASE_HEADER_H + 20);
    const lane1CardTop = 30 + (SWIMLANE_PHASE_HEADER_H + 20 + SWIMLANE_NODE_H + SWIMLANE_ROW_GAP);
    expect(expectedY0 + SWIMLANE_STICKY_PILL_H).toBeLessThanOrEqual(lane0CardTop);
    expect(expectedY1 + SWIMLANE_STICKY_PILL_H).toBeLessThanOrEqual(lane1CardTop);

    // Case B: pan back to left origin (world rail visible) -> sticky rail hides (no double ghost labels)
    act(() => {
      handleRef.current?.restoreCamera({ x: 24, y: 30, zoom: 1 });
    });
    expect(stickyRail.getAttribute('data-visible')).toBe('false');

    // Case C: scrolled past left rail but zoomed out to overview (< 0.55) -> sticky rail hides
    act(() => {
      handleRef.current?.restoreCamera({ x: -240, y: 30, zoom: 0.45 });
    });
    expect(stickyRail.getAttribute('data-visible')).toBe('false');

    // Case D: scrolled past left rail at zoom = 0.8 -> visible & scaled Y transform updated
    act(() => {
      handleRef.current?.restoreCamera({ x: -200, y: 15, zoom: 0.8 });
    });
    expect(stickyRail.getAttribute('data-visible')).toBe('true');
    const scaledY0 = Math.round(
      15 + (SWIMLANE_PHASE_HEADER_H + 20 - SWIMLANE_STICKY_PILL_GUTTER_OFFSET) * 0.8 - SWIMLANE_STICKY_PILL_H / 2,
    );
    expect(pills[0].style.transform).toBe(`translate3d(0, ${scaledY0}px, 0)`);

    // Case E: empty Lane 0 compacted (only branch node visible via status filter) -> NO data-trunk="true" sticky pill
    act(() => {
      root.render(
        <ChronicleSwimlaneGraph
          repoKey="req026-sticky"
          baseBranch="main"
          phases={phases}
          nodes={[trunkNode, branchNode]}
          edges={edges}
          filters={{ phaseId: 'all', originGroup: 'all', conversationSource: 'all', statusGroup: 'active', impact: 'all' }}
          selectedNodeId={null}
          savedCamera={{ x: -200, y: 15, zoom: 1 }}
          cameraInitialized={true}
          canvasHandleRef={handleRef}
          onSelectNode={() => {}}
        />,
      );
    });
    expect(stickyRail.querySelector('[data-trunk="true"]')).toBeNull();
    expect(stickyRail.textContent).not.toContain('主干 · main');
  });
});
