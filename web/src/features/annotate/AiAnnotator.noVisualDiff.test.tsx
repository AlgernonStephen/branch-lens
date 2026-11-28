// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnnotationResult, BranchNode, CompareTargetsResponse } from '../../types';
import { AiAnnotator } from './AiAnnotator';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeBranch(ref: string, isBase = false): BranchNode {
  return {
    ref,
    label: ref,
    sha: `${ref}-sha`,
    shortSha: ref.slice(0, 7),
    subject: 'commit',
    author: 'dev',
    date: '2026-01-01T00:00:00Z',
    relativeDate: '刚刚',
    isWorkingTree: false,
    isCurrent: isBase,
    isBase,
    parentBranch: isBase ? null : 'main',
    mergeBaseSha: null,
    mergeBaseShortSha: null,
    ahead: isBase ? 0 : 1,
    behind: 0,
    aheadOfParent: isBase ? 0 : 1,
    lane: isBase ? 0 : 1,
    colorIndex: isBase ? 0 : 1,
    changedFilesCount: 2,
    changedFrontendFilesCount: 0,
    changedBackendFilesCount: 2,
    changedFiles: [],
    recentCommits: [],
  };
}

function makeAnnotation(overrides: Partial<AnnotationResult> = {}): AnnotationResult {
  return {
    cacheKey: '0123456789abcdef',
    cached: false,
    aiPowered: true,
    baseRef: 'main',
    baseSha: '1111111',
    targetRef: 'feat/backend-tune',
    targetSha: '2222222',
    route: '/orders',
    viewport: { width: 1280, height: 800 },
    imageSize: { width: 1280, height: 800 },
    baseImageUrl: '/api/assets/h/0123456789abcdef/base.png',
    targetImageUrl: '/api/assets/h/0123456789abcdef/target.png',
    diffImageUrl: '/api/assets/h/0123456789abcdef/diff.png',
    annotatedImageUrl: '/api/assets/h/0123456789abcdef/annotated.png',
    totalDiffRatio: 0,
    summary: '画面基本一致',
    highlights: [],
    regions: [],
    changedFiles: [
      { path: 'server/orders.ts', status: 'M', additions: 14, deletions: 4, isFrontend: false, category: 'backend' },
      { path: 'server/auth.ts', status: 'M', additions: 6, deletions: 1, isFrontend: false, category: 'backend' },
    ],
    createdAt: '2026-11-27T11:00:00Z',
    ...overrides,
  };
}

describe('REQ-004 AiAnnotator 无明显视觉差异引导横幅', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('regions 为空或 totalDiffRatio < 0.001 且存在后端变动时展示引导横幅，点击触发 onOpenBackendDiff', async () => {
    const onOpenBackendDiff = vi.fn();
    const branches = [makeBranch('main', true), makeBranch('feat/backend-tune')];
    const changeSummary: CompareTargetsResponse['changeSummary'] = {
      totalFiles: 3,
      frontendFiles: 1,
      visualFrontendFiles: 1,
      backendFiles: 3,
      configOrTestFiles: 0,
      mode: 'mixed',
    };

    const baseProps = {
      branches,
      baseRef: 'main',
      targetRef: 'feat/backend-tune',
      route: '/orders',
      onRouteChange: vi.fn(),
      compareTargets: [],
      changeSummary,
      result: makeAnnotation({ regions: [], totalDiffRatio: 0.0002 }),
      loading: false,
      progressText: '',
      error: null,
      onBaseChange: vi.fn(),
      onTargetChange: vi.fn(),
      onRunAnnotate: vi.fn(),
      onOpenSettings: vi.fn(),
      onOpenFileDiff: vi.fn(),
      onBackToLiveCompare: vi.fn(),
      onBackToTree: vi.fn(),
      onOpenBackendDiff,
    };

    await act(async () => {
      root.render(<AiAnnotator {...baseProps} />);
    });

    const banner = container.querySelector('[data-testid="annotate-no-visual-diff-banner"]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain('当前前端界面未发现明显视觉差异，检测到 3 处后端变动');

    const plainBtn = Array.from(banner!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('查看 AI 通俗总结'),
    ) as HTMLButtonElement;
    const codeBtn = Array.from(banner!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('查看代码差异'),
    ) as HTMLButtonElement;

    await act(async () => {
      plainBtn.click();
      codeBtn.click();
    });
    expect(onOpenBackendDiff).toHaveBeenNthCalledWith(1, 'plain');
    expect(onOpenBackendDiff).toHaveBeenNthCalledWith(2, 'code');

    // 反向场景：存在明显视觉差异（regions 非空且 totalDiffRatio >= 0.001）时不显示横幅
    await act(async () => {
      root.render(
        <AiAnnotator
          {...baseProps}
          result={makeAnnotation({
            totalDiffRatio: 0.025,
            regions: [
              {
                id: 1,
                box: { x: 10, y: 10, width: 100, height: 40 },
                normBox: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 },
                diffPixels: 500,
                diffRatio: 0.025,
                category: '样式调整',
                title: '按钮配色变动',
                description: '主按钮背景变蓝',
                relatedFiles: ['web/src/Button.tsx'],
                domHints: ['button.primary'],
              },
            ],
          })}
        />,
      );
    });
    expect(container.querySelector('[data-testid="annotate-no-visual-diff-banner"]')).toBeNull();

    // 反向场景：无后端文件变动时不显示横幅
    await act(async () => {
      root.render(
        <AiAnnotator
          {...baseProps}
          changeSummary={{
            totalFiles: 1,
            frontendFiles: 1,
            visualFrontendFiles: 1,
            backendFiles: 0,
            configOrTestFiles: 0,
            mode: 'visual',
          }}
          result={makeAnnotation({ regions: [], totalDiffRatio: 0, changedFiles: [] })}
        />,
      );
    });
    expect(container.querySelector('[data-testid="annotate-no-visual-diff-banner"]')).toBeNull();
  });
});
