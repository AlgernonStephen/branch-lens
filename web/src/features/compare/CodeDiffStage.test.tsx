// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { VIEWPORT_PRESETS } from '../../stores';
import type {
  BranchDiffResponse,
  BranchNode,
  ChangedFileStat,
  DiffExplanationResult,
  PreviewInstance,
} from '../../types';
import { CodeDiffStage } from './CodeDiffStage';
import { CompareStage } from './CompareStage';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SAMPLE_FILES: ChangedFileStat[] = [
  {
    path: 'server/routes/orders.ts',
    status: 'M',
    additions: 12,
    deletions: 4,
    isFrontend: false,
    category: 'backend',
  },
  {
    path: 'web/src/OrderCard.tsx',
    status: 'M',
    additions: 6,
    deletions: 2,
    isFrontend: true,
    category: 'frontend',
  },
  {
    path: 'server/routes/orders.test.ts',
    status: 'A',
    additions: 30,
    deletions: 0,
    isFrontend: false,
    category: 'test',
  },
];

const ORDERS_PATCH = [
  'diff --git a/server/routes/orders.ts b/server/routes/orders.ts',
  '--- a/server/routes/orders.ts',
  '+++ b/server/routes/orders.ts',
  '@@ -1,3 +1,4 @@',
  ' export function listOrders() {',
  '-  return queryAll();',
  '+  return queryPaged({ limit: 50 });',
  '+  // <script>alert(1)</script>',
  ' }',
].join('\n');

const CARD_PATCH = [
  'diff --git a/web/src/OrderCard.tsx b/web/src/OrderCard.tsx',
  '--- a/web/src/OrderCard.tsx',
  '+++ b/web/src/OrderCard.tsx',
  '@@ -5,2 +5,2 @@',
  '-export const title = "旧订单";',
  '+export const title = "分页订单";',
].join('\n');

const SAMPLE_EXPLAIN: DiffExplanationResult = {
  cacheKey: 'k1',
  cached: true,
  aiPowered: true,
  aiProvider: 'gemini',
  aiModel: 'gemini-2.5-flash',
  baseRef: 'main',
  baseSha: 'aaa1111',
  targetRef: 'feat/orders',
  targetSha: 'bbb2222',
  overview: '为订单列表接口引入分页查询并同步更新前端卡片标题。',
  contractChanges: ['GET /api/orders 新增 limit 分页参数'],
  risks: ['旧客户端若依赖全量返回需适配分页游标'],
  files: [
    {
      path: 'server/routes/orders.ts',
      category: 'backend',
      summary: '将全量查询替换为默认 50 条分页查询',
      beforeLogic: '直接调用 queryAll() 返回整表数据',
      afterLogic: '改为调用 queryPaged({ limit: 50 }) 控制单页体积',
      impact: '订单列表 API 响应结构与吞吐量',
      reviewPoints: ['确认默认 limit 上限防止慢查询'],
    },
    {
      path: 'web/src/OrderCard.tsx',
      category: 'frontend',
      summary: '更新订单卡片标题文案',
      beforeLogic: '展示固定标题「旧订单」',
      afterLogic: '展示新标题「分页订单」',
      impact: '订单列表页卡片头部展示',
      reviewPoints: ['检查中英文换行宽度'],
    },
  ],
  createdAt: '2026-11-27T08:00:00Z',
};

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
    changedFrontendFilesCount: 1,
    changedBackendFilesCount: 1,
    changedFiles: [],
    recentCommits: [],
  };
}

function makeInstance(ref: string, previewUrl: string): PreviewInstance {
  return {
    id: ref,
    ref,
    sha: `${ref}-sha`,
    label: ref,
    status: 'ready',
    statusMessage: '就绪',
    upstreamPort: 4410,
    proxyPort: 4411,
    previewUrl,
    worktreePath: null,
    startedAt: 1,
    lastUsedAt: 1,
    logs: [],
  };
}

describe('REQ-002 CodeDiffStage 三栏工作台与混合分支舞台 Tab 切换', () => {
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

  it('三栏联动：分组筛选、Split/Unified 切换、单文件 patch 缓存与截断提示、AI 讲解缓存/兜底/刷新及双向高亮', async () => {
    const diffSpy = vi
      .spyOn(api, 'getBranchDiff')
      .mockImplementation(async (baseRef, targetRef, file): Promise<BranchDiffResponse> => {
        if (!file) {
          return {
            baseRef,
            targetRef,
            files: SAMPLE_FILES,
            selectedFile: 'server/routes/orders.ts',
            patch: ORDERS_PATCH,
            truncated: false,
          };
        }
        if (file === 'web/src/OrderCard.tsx') {
          return {
            baseRef,
            targetRef,
            files: SAMPLE_FILES,
            selectedFile: file,
            patch: CARD_PATCH,
            truncated: true,
          };
        }
        return {
          baseRef,
          targetRef,
          files: SAMPLE_FILES,
          selectedFile: file,
          patch: ORDERS_PATCH,
          truncated: false,
        };
      });

    const explainSpy = vi
      .spyOn(api, 'explainBranchDiff')
      .mockResolvedValueOnce(SAMPLE_EXPLAIN)
      .mockResolvedValueOnce({
        ...SAMPLE_EXPLAIN,
        cached: false,
        aiPowered: false,
        fallbackReason: '未配置 AI API Key，已降级为本地静态结构化总结',
      });

    await act(async () => {
      root.render(
        <CodeDiffStage
          baseRef="main"
          targetRef="feat/orders"
          changeSummary={{
            totalFiles: 3,
            frontendFiles: 1,
            backendFiles: 1,
            configOrTestFiles: 1,
            mode: 'mixed',
          }}
        />,
      );
      await Promise.resolve();
    });

    // 初始加载：Split 模式、缓存徽标、AI 全局概述/契约/风险与当前选中后端文件对应讲解
    expect(diffSpy).toHaveBeenCalledTimes(1);
    expect(explainSpy).toHaveBeenCalledWith({ baseRef: 'main', targetRef: 'feat/orders' });
    expect(container.querySelector('[data-diff-mode="split"]')).not.toBeNull();
    expect(container.textContent).toContain('已命中缓存');
    expect(container.textContent).toContain('为订单列表接口引入分页查询并同步更新前端卡片标题');
    expect(container.textContent).toContain('GET /api/orders 新增 limit 分页参数');
    expect(container.textContent).toContain('旧客户端若依赖全量返回需适配分页游标');
    expect(
      container.querySelector('[data-active-file-explain="server/routes/orders.ts"]')?.textContent,
    ).toContain('改为调用 queryPaged({ limit: 50 }) 控制单页体积');
    // XSS 安全：patch 中的 <script> 仅作为纯文本展示，绝不注入 script DOM
    expect(container.querySelectorAll('script')).toHaveLength(0);
    expect(container.textContent).toContain('<script>alert(1)</script>');

    // 切换为 Unified 视图
    const unifiedBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('统一 Unified'),
    )!;
    await act(async () => {
      unifiedBtn.click();
    });
    expect(container.querySelector('[data-diff-mode="unified"]')).not.toBeNull();

    // 按分组筛选「前端」
    const frontendFilter = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.startsWith('前端'),
    ) as HTMLButtonElement;
    await act(async () => {
      frontendFilter.click();
    });
    expect(container.querySelector('[data-diff-file="web/src/OrderCard.tsx"]')).not.toBeNull();
    expect(container.querySelector('[data-diff-file="server/routes/orders.ts"]')).toBeNull();

    // 点击前端文件：拉取单文件完整 patch、展示 truncated 提示，且右栏对应讲解自动切换
    const cardFileBtn = container.querySelector(
      '[data-diff-file="web/src/OrderCard.tsx"]',
    ) as HTMLButtonElement;
    await act(async () => {
      cardFileBtn.click();
      await Promise.resolve();
    });
    expect(diffSpy).toHaveBeenCalledWith('main', 'feat/orders', 'web/src/OrderCard.tsx');
    expect(container.textContent).toContain('512 KiB');
    expect(
      container.querySelector('[data-active-file-explain="web/src/OrderCard.tsx"]')?.textContent,
    ).toContain('展示新标题「分页订单」');

    // 从右栏「逐文件讲解索引」点回 server/routes/orders.ts：双向联动且命中前端缓存不重复请求 getBranchDiff
    const callsBeforeSwitchBack = diffSpy.mock.calls.length;
    const explainIdxBtn = container.querySelector(
      '[data-explain-index="server/routes/orders.ts"]',
    ) as HTMLButtonElement;
    await act(async () => {
      explainIdxBtn.click();
      await Promise.resolve();
    });
    expect(diffSpy).toHaveBeenCalledTimes(callsBeforeSwitchBack);
    expect(
      container.querySelector('[data-active-file-explain="server/routes/orders.ts"]'),
    ).not.toBeNull();

    // 点击「刷新 AI 讲解」携带 forceRefresh: true，并正确展示静态兜底 fallbackReason
    const refreshBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('刷新 AI 讲解'),
    )!;
    await act(async () => {
      refreshBtn.click();
      await Promise.resolve();
    });
    expect(explainSpy).toHaveBeenLastCalledWith({
      baseRef: 'main',
      targetRef: 'feat/orders',
      forceRefresh: true,
    });
    expect(container.textContent).toContain('静态兜底');
    expect(container.textContent).toContain('未配置 AI API Key，已降级为本地静态结构化总结');
  });

  it('混合分支默认在界面对比展示「代码对比 + AI 讲解（含 N 个后端文件）」Tab，切换至 code 舞台时不渲染预览 iframe', async () => {
    vi.spyOn(api, 'getBranchDiff').mockResolvedValue({
      baseRef: 'main',
      targetRef: 'feat/mixed',
      files: SAMPLE_FILES,
      selectedFile: 'server/routes/orders.ts',
      patch: ORDERS_PATCH,
    });
    vi.spyOn(api, 'explainBranchDiff').mockResolvedValue(SAMPLE_EXPLAIN);

    const onCompareSurfaceChange = vi.fn();
    const mixedSummary = {
      totalFiles: 3,
      frontendFiles: 1,
      backendFiles: 2,
      configOrTestFiles: 0,
      mode: 'mixed' as const,
    };

    const props = {
      branches: [makeBranch('main', true), makeBranch('feat/mixed')],
      instances: {
        main: makeInstance('main', 'http://127.0.0.1:4411'),
        'feat/mixed': makeInstance('feat/mixed', 'http://127.0.0.1:4412'),
      },
      baseRef: 'main',
      targetRef: 'feat/mixed',
      compareSurface: 'visual' as const,
      changeSummary: mixedSummary,
      onCompareSurfaceChange,
      route: '/orders',
      onRouteChange: vi.fn(),
      compareTargets: [],
      hasSavedSession: false,
      onSessionSaved: vi.fn(),
      onClearSession: vi.fn(),
      viewport: VIEWPORT_PRESETS[0],
      onViewportChange: vi.fn(),
      onBaseChange: vi.fn(),
      onTargetChange: vi.fn(),
      onSwap: vi.fn(),
      onRetryStart: vi.fn(),
      onGoAnnotate: vi.fn(),
      onBackToTree: vi.fn(),
      onOpenLogs: vi.fn(),
    };

    await act(async () => {
      root.render(<CompareStage {...props} />);
    });

    // 默认在界面对比模式，渲染双预览 iframe 且顶栏醒目标注后端文件数
    expect(container.querySelectorAll('iframe')).toHaveLength(2);
    const codeTab = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes('代码对比 + AI 讲解（含 2 个后端文件）'),
    ) as HTMLButtonElement;
    expect(codeTab).toBeTruthy();

    await act(async () => {
      codeTab.click();
    });
    expect(onCompareSurfaceChange).toHaveBeenCalledWith('code');

    // 切到 code 舞台后：不渲染任何预览 iframe，直接展示三栏 CodeDiffStage
    await act(async () => {
      root.render(<CompareStage {...props} compareSurface="code" />);
      await Promise.resolve();
    });
    expect(container.querySelectorAll('iframe')).toHaveLength(0);
    expect(container.textContent).toContain('AI 对应讲解');
    expect(container.textContent).toContain('server/routes/orders.ts');
  });
});
