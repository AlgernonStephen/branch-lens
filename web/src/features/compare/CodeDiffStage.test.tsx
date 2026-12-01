// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { DiffModal } from '../../components/DiffModal';
import {
  CODE_DIFF_MODE_STORAGE_KEY,
  VIEWPORT_PRESETS,
  useDiffStore,
  useRepoStore,
  useUiStore,
} from '../../stores';
import type {
  BranchDiffResponse,
  BranchNode,
  ChangedFileStat,
  DiffExplanationResult,
  PreviewInstance,
} from '../../types';
import { CodeDiffStage } from './CodeDiffStage';
import { CompareStage } from './CompareStage';
import { BoundedLruCache, clearStageCaches } from './lib/stageCache';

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
  plainSummary: {
    headline: '订单列表现在每次只加载 50 条记录，页面打开更快，不会一次拉取全部历史数据。',
    highlights: [
      {
        title: '订单列表改为分页加载',
        category: '性能与稳定性',
        whatChanged: '原来每次打开订单页都会一次查出整张表；现在默认每页只查 50 条。',
        userImpact: '订单多的时候页面不再卡顿，翻页加载更流畅。',
        relatedFiles: ['server/routes/orders.ts'],
      },
      {
        title: '订单卡片标题同步说明 <script>alert(2)</script>',
        category: '体验与逻辑优化',
        whatChanged: '原来卡片顶部写着「旧订单」；现在更新为「分页订单」。',
        userImpact: '运营人员一眼就能区分已切换为分页列表。',
        relatedFiles: ['web/src/OrderCard.tsx'],
      },
    ],
    attentionPoints: [
      '打开订单页确认首屏只展示 50 条，并测试翻到下一页是否正常。',
      '通知旧版导出脚本检查是否需要传分页参数。',
    ],
  },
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

function mockDiffApi() {
  return vi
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
}

describe('REQ-002 & REQ-004 CodeDiffStage 双模式工作台与无视觉差异引导', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    window.localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    window.localStorage.clear();
    clearStageCaches();
    useRepoStore.setState({ repo: null });
    useDiffStore.setState({ diffOpen: false, diffData: null, diffLoading: false, diffError: null });
    vi.restoreAllMocks();
  });

  it('首次默认进入「AI 通俗总结」模式（隐藏代码墙）、支持静态兜底提示，且展开技术文件点击直达「代码差异」对应文件', async () => {
    const diffSpy = mockDiffApi();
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
            visualFrontendFiles: 0,
            backendFiles: 1,
            configOrTestFiles: 1,
            mode: 'code',
          }}
        />,
      );
      await Promise.resolve();
    });

    // 1. 默认处于 AI 通俗总结模式，不渲染任何代码补丁墙或文件目录树
    expect(container.querySelector('[data-diff-display="plain"]')?.getAttribute('aria-selected')).toBe('true');
    expect(container.querySelector('[data-plain-summary-view="true"]')).not.toBeNull();
    expect(container.querySelector('[data-diff-mode]')).toBeNull();
    expect(container.querySelector('[data-diff-file]')).toBeNull();

    // 2. 正确渲染大白话结论、分类胶囊、原来 vs 现在、业务影响、注意事项与来源徽标，且零 XSS
    expect(container.textContent).toContain('AI API 解读');
    expect(container.textContent).toContain('已命中缓存');
    expect(container.textContent).toContain('订单列表现在每次只加载 50 条记录');
    expect(container.textContent).toContain('性能与稳定性');
    expect(container.textContent).toContain('原来每次打开订单页都会一次查出整张表');
    expect(container.textContent).toContain('订单多的时候页面不再卡顿');
    expect(container.textContent).toContain('打开订单页确认首屏只展示 50 条');
    expect(container.textContent).toContain('<script>alert(2)</script>');
    expect(container.querySelectorAll('script')).toHaveLength(0);

    // 3. 在通俗模式下点击「刷新 AI 讲解」可切换展示本地静态总结与 fallbackReason
    const refreshBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('刷新 AI 讲解'),
    ) as HTMLButtonElement;
    await act(async () => {
      refreshBtn.click();
      await Promise.resolve();
    });
    expect(explainSpy).toHaveBeenLastCalledWith({
      baseRef: 'main',
      targetRef: 'feat/orders',
      forceRefresh: true,
    });
    expect(container.textContent).toContain('本地静态总结');
    expect(container.textContent).toContain('未配置 AI API Key，已降级为本地静态结构化总结');

    // 4. 底部技术改动文件默认折叠，展开后点击 web/src/OrderCard.tsx 自动切至「代码差异」并定位该文件
    const drawerToggle = container.querySelector(
      '[data-plain-files-drawer="true"] button[aria-expanded]',
    ) as HTMLButtonElement;
    expect(drawerToggle.getAttribute('aria-expanded')).toBe('false');
    expect(drawerToggle.textContent).toContain('涉及 3 个技术改动文件');
    expect(container.querySelector('[data-plain-jump-file="web/src/OrderCard.tsx"]')).toBeNull();

    await act(async () => {
      drawerToggle.click();
    });
    expect(drawerToggle.getAttribute('aria-expanded')).toBe('true');

    const jumpCardBtn = container.querySelector(
      '[data-plain-jump-file="web/src/OrderCard.tsx"]',
    ) as HTMLButtonElement;
    expect(jumpCardBtn).not.toBeNull();

    await act(async () => {
      jumpCardBtn.click();
      await Promise.resolve();
    });

    // 已切换为代码差异模式、持久化偏好，且选中 web/src/OrderCard.tsx（未被 preferBackendRef 覆盖）
    expect(container.querySelector('[data-diff-display="code"]')?.getAttribute('aria-selected')).toBe('true');
    expect(window.localStorage.getItem(CODE_DIFF_MODE_STORAGE_KEY)).toBe('code');
    expect(diffSpy).toHaveBeenCalledWith('main', 'feat/orders', 'web/src/OrderCard.tsx');
    expect(container.querySelector('[data-diff-mode="split"]')).not.toBeNull();
    expect(
      container.querySelector('[data-active-file-explain="web/src/OrderCard.tsx"]')?.textContent,
    ).toContain('展示新标题「分页订单」');
  });

  it('偏好持久化到 localStorage 且完整保留三栏联动、Split/Unified、分组筛选、patch 缓存/截断与 XSS 安全', async () => {
    window.localStorage.setItem(CODE_DIFF_MODE_STORAGE_KEY, 'code');
    const diffSpy = mockDiffApi();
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

    // 因 localStorage 已保存 'code'，重新挂载直接进入三栏代码差异模式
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

    // 从右栏「逐文件讲解索引」点回 server/routes/orders.ts：双向联动且命中前端缓存不重复请求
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

    // 点击「刷新 AI 讲解」携带 forceRefresh: true，并展示静态兜底与 fallbackReason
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

  it('CompareStage 双端 DOM 一致且含后端变动时展示无视觉差异引导横幅，点击直达对应模式（等待懒加载）；有 DOM 差异时隐藏横幅', async () => {
    mockDiffApi();
    vi.spyOn(api, 'explainBranchDiff').mockResolvedValue(SAMPLE_EXPLAIN);

    const onCompareSurfaceChange = vi.fn();
    const onCodeDiffModeChange = vi.fn();
    const mixedSummary = {
      totalFiles: 3,
      frontendFiles: 1,
      visualFrontendFiles: 1,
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
      onCodeDiffModeChange,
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

    // 预览尚未上报双端 DOM 快照前绝不误报横幅
    const iframes = Array.from(container.querySelectorAll('iframe'));
    expect(iframes).toHaveLength(2);
    expect(container.querySelector('[data-testid="no-visual-diff-banner"]')).toBeNull();

    const sameItems = [
      { key: 'h1:订单', tag: 'h1', text: '订单管理', x: 20, y: 20, w: 200, h: 32, bg: '#fff', color: '#111', fontSize: '20px' },
    ];

    // 双端 iframe 上报一致的 DOM 快照 -> liveDiffs.length === 0 且 backendFiles === 2 -> 展示引导横幅
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'http://127.0.0.1:4411',
          source: iframes[0].contentWindow,
          data: {
            __bl: true,
            type: 'bl:dom-snapshot',
            slot: 'a',
            route: '/orders',
            isLoginLike: false,
            scrollHeight: 800,
            items: sameItems,
          },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'http://127.0.0.1:4412',
          source: iframes[1].contentWindow,
          data: {
            __bl: true,
            type: 'bl:dom-snapshot',
            slot: 'b',
            route: '/orders',
            isLoginLike: false,
            scrollHeight: 800,
            items: sameItems,
          },
        }),
      );
    });

    const banner = container.querySelector('[data-testid="no-visual-diff-banner"]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain('当前前端界面未发现明显视觉差异，检测到 2 处后端变动');

    // 点击「查看 AI 通俗总结」与「查看代码差异」正确触发回调
    const plainBtn = Array.from(banner!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('查看 AI 通俗总结'),
    ) as HTMLButtonElement;
    const codeBtn = Array.from(banner!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('查看代码差异'),
    ) as HTMLButtonElement;

    await act(async () => {
      plainBtn.click();
    });
    expect(onCodeDiffModeChange).toHaveBeenLastCalledWith('plain');
    expect(onCompareSurfaceChange).toHaveBeenLastCalledWith('code');

    await act(async () => {
      codeBtn.click();
    });
    expect(onCodeDiffModeChange).toHaveBeenLastCalledWith('code');
    expect(onCompareSurfaceChange).toHaveBeenLastCalledWith('code');

    // 反向场景：B 端上报文字变动形成真实 DOM 差异 -> 横幅立即消失
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'http://127.0.0.1:4412',
          source: iframes[1].contentWindow,
          data: {
            __bl: true,
            type: 'bl:dom-snapshot',
            slot: 'b',
            route: '/orders',
            isLoginLike: false,
            scrollHeight: 800,
            items: [
              { key: 'h1:订单', tag: 'h1', text: '订单管理（新版）', x: 20, y: 20, w: 240, h: 32, bg: '#fff', color: '#111', fontSize: '20px' },
            ],
          },
        }),
      );
    });
    expect(container.querySelector('[data-testid="no-visual-diff-banner"]')).toBeNull();

    // 切到 code 舞台后（等待 React.lazy CodeDiffStage 解析）：一级安全保活隐藏视觉舞台且双 iframe 全部惰性化（零可见 iframe），同时默认展示通俗总结
    await act(async () => {
      await import('./CodeDiffStage');
      root.render(<CompareStage {...props} compareSurface="code" codeDiffMode="plain" />);
      await Promise.resolve();
    });
    const visualStage = container.querySelector('[data-testid="compare-visual-stage"]');
    expect(visualStage?.className).toContain('hidden');
    expect(visualStage?.getAttribute('data-stage-active')).toBe('false');
    expect(visualStage?.getAttribute('aria-hidden')).toBe('true');
    const keptIframes = Array.from(container.querySelectorAll('iframe'));
    expect(keptIframes).toHaveLength(2);
    expect(keptIframes[0]).toBe(iframes[0]);
    expect(keptIframes[1]).toBe(iframes[1]);
    expect(container.querySelectorAll('iframe:not([aria-hidden="true"])')).toHaveLength(0);
    expect(container.querySelector('[data-plain-summary-view="true"]')).not.toBeNull();
    expect(container.textContent).toContain('订单列表现在每次只加载 50 条记录');
  });

  it('REQ-005 外部 Agent 新鲜报告展示来源徽标与 MCP 渠道，并通过 SafeMarkdown 安全渲染详尽文档防 XSS', async () => {
    mockDiffApi();
    vi.spyOn(api, 'explainBranchDiff').mockResolvedValue({
      ...SAMPLE_EXPLAIN,
      sourceKind: 'external-agent',
      agentName: 'Claude Code',
      reportSource: 'mcp',
      reportStale: false,
      reportMarkdown: [
        '## 外部 Agent 详尽说明',
        '',
        '<script>window.__agentXss=1</script>',
        '[危险链接](javascript:alert(1))',
        '<img src="x" onerror="window.__agentXss=2" />',
        '',
        '该接口已添加默认分页保护与边界校验。',
      ].join('\n'),
    });

    await act(async () => {
      await import('../tasks/SafeMarkdownBody');
      root.render(<CodeDiffStage baseRef="main" targetRef="feat/orders" />);
      await Promise.resolve();
    });

    expect(container.textContent).toContain('✦ 开发 Agent 说明 · Claude Code');
    expect(container.textContent).toContain('MCP');

    const reportDoc = container.querySelector('[data-agent-report-markdown="true"]')!;
    expect(reportDoc).not.toBeNull();
    expect(reportDoc.querySelector('[data-markdown-ready="true"]')).not.toBeNull();
    expect(reportDoc.querySelector('script')).toBeNull();
    expect(reportDoc.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(reportDoc.querySelector('img[onerror]')).toBeNull();
    expect((window as unknown as { __agentXss?: unknown }).__agentXss).toBeUndefined();
    expect(reportDoc.textContent).toContain('该接口已添加默认分页保护与边界校验');
  });

  it('REQ-005 过期报告展示旧提交 SHA 提醒与 SafeMarkdown 对照，agent-only 缺报告提供一键复制联动规范', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });
    useUiStore.setState({ toasts: [] });

    mockDiffApi();
    vi.spyOn(api, 'explainBranchDiff').mockResolvedValue({
      ...SAMPLE_EXPLAIN,
      aiPowered: false,
      sourceKind: 'static',
      explainSourceMode: 'agent-only',
      reportStale: true,
      reportSha: 'abc123456789',
      staleReport: {
        id: 'rep-1',
        repoHash: 'h1',
        ref: 'feat/orders',
        headSha: 'abc123456789',
        agentName: 'Claude Code',
        source: 'cli',
        headline: '旧版分页实现说明',
        overview: '旧版说明概述',
        plainChanges: [],
        contractChanges: [],
        risks: [],
        attentionPoints: [],
        markdown: '### 旧版说明\n\n<script>window.__staleXss=1</script>\n旧提交时的实现细节。',
        createdAt: '2026-11-27T07:00:00Z',
        stale: true,
      },
    });

    await act(async () => {
      await import('../tasks/SafeMarkdownBody');
      root.render(<CodeDiffStage baseRef="main" targetRef="feat/orders" />);
      await Promise.resolve();
    });

    // 1. 过期提醒横幅 + 对照展开安全渲染
    const staleBanner = container.querySelector('[data-testid="stale-report-banner"]')!;
    expect(staleBanner).not.toBeNull();
    expect(staleBanner.textContent).toContain('此外部 Agent 说明基于旧提交 abc1234');

    const toggleStaleBtn = container.querySelector(
      '[data-toggle-stale-report="true"]',
    ) as HTMLButtonElement;
    await act(async () => {
      toggleStaleBtn.click();
      await Promise.resolve();
    });
    const staleDoc = container.querySelector('[data-stale-report-markdown="true"]')!;
    expect(staleDoc).not.toBeNull();
    expect(staleDoc.querySelector('script')).toBeNull();
    expect((window as unknown as { __staleXss?: unknown }).__staleXss).toBeUndefined();
    expect(staleDoc.textContent).toContain('旧提交时的实现细节');

    // 2. agent-only 缺报告引导与一键复制联动规范
    const emptyGuide = container.querySelector('[data-testid="agent-only-empty-guide"]')!;
    expect(emptyGuide).not.toBeNull();
    const copyBtn = Array.from(emptyGuide.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('一键复制 Agent 联动规范'),
    ) as HTMLButtonElement;
    await act(async () => {
      copyBtn.click();
      await Promise.resolve();
    });
    expect(writeTextMock).toHaveBeenCalledTimes(1);
    expect(writeTextMock.mock.calls[0][0]).toContain('submit_branch_report');
    expect(useUiStore.getState().toasts.some((t) => t.title.includes('已复制 Agent 联动规范'))).toBe(true);
  });

  it('BL-P1-02: Split 模式不含 min-w-max 挤出右栏，默认自动折行且支持切换折行，并可在静态降级框直达 AI 配置', async () => {
    window.localStorage.setItem(CODE_DIFF_MODE_STORAGE_KEY, 'code');
    const longLeftPatch = [
      'diff --git a/server/routes/orders.ts b/server/routes/orders.ts',
      '--- a/server/routes/orders.ts',
      '+++ b/server/routes/orders.ts',
      '@@ -1,2 +1,2 @@',
      `-export const veryLongLeftLine = "${'x'.repeat(240)}";`,
      '+export const newRightAddedCode = "clean-added-line";',
    ].join('\n');
    vi.spyOn(api, 'getBranchDiff').mockResolvedValue({
      baseRef: 'main',
      targetRef: 'feat/orders',
      files: SAMPLE_FILES,
      selectedFile: 'server/routes/orders.ts',
      patch: longLeftPatch,
      truncated: false,
    });
    vi.spyOn(api, 'explainBranchDiff').mockResolvedValue({
      ...SAMPLE_EXPLAIN,
      aiPowered: false,
      fallbackReason: '未配置 AI API Key，已降级为本地静态总结',
    });
    useUiStore.setState({ settingsOpen: false, settingsTab: 'repo' });

    await act(async () => {
      root.render(<CodeDiffStage baseRef="main" targetRef="feat/orders" />);
      await Promise.resolve();
    });

    const fileBody = container.querySelector('[data-diff-file-body="true"]') as HTMLDivElement;
    expect(fileBody).not.toBeNull();
    expect(fileBody.className).not.toContain('min-w-max');

    const wrapBtn = container.querySelector('[data-diff-wrap]') as HTMLButtonElement;
    expect(wrapBtn).not.toBeNull();
    expect(wrapBtn.getAttribute('aria-pressed')).toBe('true');

    const splitRow = container.querySelector('.bl-diff-split-row') as HTMLDivElement;
    expect(splitRow.getAttribute('data-wrap')).toBe('true');
    const codeSpans = Array.from(splitRow.querySelectorAll('.bl-diff-code'));
    expect(codeSpans[0].className).toContain('whitespace-pre-wrap');
    expect(splitRow.textContent).toContain('clean-added-line');

    // 关闭自动折行：Split 仍不得退回 min-w-max，改为双栏独立滚动（data-wrap="false" + whitespace-pre）
    await act(async () => {
      wrapBtn.click();
    });
    expect(wrapBtn.getAttribute('aria-pressed')).toBe('false');
    expect(fileBody.className).not.toContain('min-w-max');
    expect(splitRow.getAttribute('data-wrap')).toBe('false');
    expect(codeSpans[0].className).toContain('whitespace-pre');

    // 静态降级提示框内点击「去配置 AI →」直达 AI 设置页
    const goAiBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('去配置 AI →'),
    ) as HTMLButtonElement;
    expect(goAiBtn).toBeDefined();
    await act(async () => {
      goAiBtn.click();
    });
    expect(useUiStore.getState().settingsOpen).toBe(true);
    expect(useUiStore.getState().settingsTab).toBe('ai');
  });

  it('Phase 2 虚拟滚动: 2500 行大文件在 Split / Unified 与 DiffModal 下常驻 DOM 均 <= 500 节点，且滚动后正确渲染目标行', async () => {
    window.localStorage.setItem(CODE_DIFF_MODE_STORAGE_KEY, 'code');
    const bigLines: string[] = [
      'diff --git a/server/catalog.ts b/server/catalog.ts',
      '--- a/server/catalog.ts',
      '+++ b/server/catalog.ts',
      '@@ -1,2500 +1,2500 @@',
    ];
    for (let i = 1; i <= 2500; i += 1) {
      if (i % 20 === 0) {
        bigLines.push(`-export const oldLine_${i} = ${i};`);
        bigLines.push(`+export const newLine_${i} = ${i * 2};`);
      } else {
        bigLines.push(` export const ctxLine_${i} = "line-${i}";`);
      }
    }
    const bigPatch = bigLines.join('\n');

    vi.spyOn(api, 'getBranchDiff').mockResolvedValue({
      baseRef: 'main',
      targetRef: 'feat/big-diff',
      files: [
        {
          path: 'server/catalog.ts',
          status: 'M',
          additions: 125,
          deletions: 125,
          isFrontend: false,
          category: 'backend',
        },
      ],
      selectedFile: 'server/catalog.ts',
      patch: bigPatch,
      truncated: false,
    });
    vi.spyOn(api, 'explainBranchDiff').mockResolvedValue(SAMPLE_EXPLAIN);

    await act(async () => {
      root.render(<CodeDiffStage baseRef="main" targetRef="feat/big-diff" />);
      await Promise.resolve();
    });

    // 1. Split 模式：jsdom clientHeight === 0 自动兜底 600px，非空渲染且常驻 DOM 节点 <= 500
    const splitBody = container.querySelector('[data-diff-file-body="true"]') as HTMLElement;
    expect(splitBody).not.toBeNull();
    expect(splitBody.getAttribute('data-virtualized')).toBe('true');
    expect(splitBody.getAttribute('data-diff-mode')).toBe('split');
    expect(splitBody.querySelectorAll('.bl-diff-split-row').length).toBeGreaterThan(10);
    expect(splitBody.querySelectorAll('*').length).toBeLessThanOrEqual(500);
    expect(splitBody.textContent).toContain('ctxLine_1');
    expect(splitBody.querySelector('[data-virtual-spacer="bottom"]')).not.toBeNull();

    // 模拟滚动到中段（约第 1000 行附近）：DOM 仍 <= 500 且出现顶部 spacer 与目标行内容
    const scrollBox = container.querySelector(
      '[data-testid="codediff-scroll-container"]',
    ) as HTMLDivElement;
    await act(async () => {
      scrollBox.scrollTop = 22000;
      scrollBox.dispatchEvent(new Event('scroll'));
    });
    expect(splitBody.querySelector('[data-virtual-spacer="top"]')).not.toBeNull();
    expect(splitBody.textContent).toContain('ctxLine_1001');
    expect(splitBody.querySelectorAll('*').length).toBeLessThanOrEqual(500);

    // 2. 切至 Unified 模式：同样虚拟化且常驻 DOM <= 500
    const unifiedBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('统一 Unified'),
    ) as HTMLButtonElement;
    await act(async () => {
      unifiedBtn.click();
    });
    const unifiedBody = container.querySelector('[data-diff-file-body="true"]') as HTMLElement;
    expect(unifiedBody.getAttribute('data-virtualized')).toBe('true');
    expect(unifiedBody.getAttribute('data-diff-mode')).toBe('unified');
    expect(unifiedBody.querySelectorAll('.bl-diff-unified-row').length).toBeGreaterThan(10);
    expect(unifiedBody.querySelectorAll('*').length).toBeLessThanOrEqual(500);

    // 3. DiffModal 同样支持 2500 行大补丁虚拟滚动，常驻 DOM <= 500
    useDiffStore.setState({
      diffOpen: true,
      diffLoading: false,
      diffError: null,
      diffData: {
        baseRef: 'main',
        targetRef: 'feat/big-diff',
        files: [],
        selectedFile: 'server/catalog.ts',
        patch: bigPatch,
        truncated: false,
      },
    });
    await act(async () => {
      root.render(<DiffModal />);
    });
    const modalScroll = container.querySelector(
      '[data-testid="diff-modal-scroll-container"]',
    ) as HTMLDivElement;
    const modalVirtual = modalScroll.querySelector('[data-virtualized="true"]') as HTMLElement;
    expect(modalVirtual).not.toBeNull();
    expect(modalVirtual.querySelectorAll('*').length).toBeLessThanOrEqual(500);
    expect(modalVirtual.textContent).toContain('ctxLine_1');

    await act(async () => {
      modalScroll.scrollTop = 20000;
      modalScroll.dispatchEvent(new Event('scroll'));
    });
    expect(modalVirtual.querySelector('[data-virtual-spacer="top"]')).not.toBeNull();
    expect(modalVirtual.querySelectorAll('*').length).toBeLessThanOrEqual(500);
  });

  it('Phase 2 子舞台有界 LRU 缓存: 上限 6 组淘汰最旧项，CodeDiffStage 卸载重建免重拉且按 repoHash 严格隔离', async () => {
    const lru = new BoundedLruCache<number>(6);
    for (let i = 1; i <= 6; i += 1) lru.set(`k${i}`, i);
    // 访问 k1 将其提升为最新，新增 k7 应淘汰最旧的 k2
    expect(lru.get('k1')).toBe(1);
    lru.set('k7', 7);
    expect(lru.size).toBe(6);
    expect(lru.get('k2')).toBeUndefined();
    expect(lru.get('k1')).toBe(1);
    expect(lru.get('k7')).toBe(7);

    window.localStorage.setItem(CODE_DIFF_MODE_STORAGE_KEY, 'code');
    const diffSpy = mockDiffApi();
    const explainSpy = vi.spyOn(api, 'explainBranchDiff').mockResolvedValue(SAMPLE_EXPLAIN);

    useRepoStore.setState({
      repo: {
        repoPath: '/repo-a',
        repoHash: 'repo-hash-a',
        repoName: 'repo-a',
        baseBranch: 'main',
        currentBranch: 'feat/orders',
        framework: 'vite',
        packageManager: 'npm',
        detectedDevCommand: 'npm run dev',
        branches: [makeBranch('main', true), makeBranch('feat/orders')],
        instances: {},
      },
    });

    await act(async () => {
      root.render(<CodeDiffStage baseRef="main" targetRef="feat/orders" />);
      await Promise.resolve();
    });
    expect(diffSpy).toHaveBeenCalledTimes(1);
    expect(explainSpy).toHaveBeenCalledTimes(1);

    // 卸载重建同 repoHash + 同分支对：直接命中 stageCache，零重复网络请求
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root.render(<CodeDiffStage baseRef="main" targetRef="feat/orders" />);
      await Promise.resolve();
    });
    expect(diffSpy).toHaveBeenCalledTimes(1);
    expect(explainSpy).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('为订单列表接口引入分页查询并同步更新前端卡片标题');

    // 切换 repoHash：严格按仓库隔离，绝不串用旧仓库缓存
    useRepoStore.setState({
      repo: {
        ...useRepoStore.getState().repo!,
        repoPath: '/repo-b',
        repoHash: 'repo-hash-b',
        repoName: 'repo-b',
      },
    });
    await act(async () => {
      root.render(<CodeDiffStage baseRef="main" targetRef="feat/orders" />);
      await Promise.resolve();
    });
    expect(diffSpy).toHaveBeenCalledTimes(2);
    expect(explainSpy).toHaveBeenCalledTimes(2);
  });

  it('REQ-042 CodeDiffStage 真流式渲染：通俗总结与三栏代码讲解边吐字边增量呈现，done 后锁定最终结果', async () => {
    mockDiffApi();
    let streamHandlers: Parameters<typeof api.streamBranchDiffExplain>[1] | undefined;
    let resolveStream!: (res: DiffExplanationResult) => void;
    const streamSpy = vi
      .spyOn(api, 'streamBranchDiffExplain')
      .mockImplementation((_payload, handlers) => {
        streamHandlers = handlers;
        return new Promise<DiffExplanationResult>((resolve) => {
          resolveStream = resolve;
        });
      });

    await act(async () => {
      root.render(<CodeDiffStage baseRef="main" targetRef="feat/orders" />);
      await Promise.resolve();
    });

    expect(streamSpy).toHaveBeenCalledTimes(1);

    // 1. 收到 status 阶段消息
    await act(async () => {
      streamHandlers?.onStatus?.('正在生成 AI 差异讲解…');
    });
    expect(container.querySelector('[data-testid="codediff-stream-status"]')?.textContent).toContain(
      '正在生成 AI 差异讲解…',
    );

    // 2. 收到增量 delta：在通俗总结视图立刻呈现流式核心变化 + 风险 + 光标
    await act(async () => {
      streamHandlers?.onDelta?.(
        '{"overview":"引入分页查询保护数据库","risks":["旧导出脚本需传 limit"],"files":[{"path":"server/routes/orders.ts","summary":"改用分页查询"}],',
      );
    });
    expect(container.querySelector('[data-testid="plain-summary-streaming"]')).not.toBeNull();
    expect(container.textContent).toContain('引入分页查询保护数据库');
    expect(container.textContent).toContain('旧导出脚本需传 limit');
    expect(container.querySelector('[data-testid="plain-stream-cursor"]')).not.toBeNull();

    // 3. 续接 plainSummary.headline 与 highlights
    await act(async () => {
      streamHandlers?.onDelta?.(
        '"plainSummary":{"headline":"订单列表改为每次加载 50 条","highlights":[{"title":"订单分页加载","category":"性能与稳定性","whatChanged":"不再一次查全表","userImpact":"列表打开更快"}]}}',
      );
    });
    expect(container.textContent).toContain('订单列表改为每次加载 50 条');
    expect(container.textContent).toContain('不再一次查全表');

    // 4. 切到三栏「代码差异」视图，右侧 AI 讲解面板同样实时展示流式增量内容
    const codeTab = container.querySelector<HTMLButtonElement>('[data-diff-display="code"]')!;
    await act(async () => {
      codeTab.click();
    });
    expect(container.querySelector('[data-testid="codediff-explain-streaming"]')).not.toBeNull();
    expect(container.textContent).toContain('改用分页查询');

    // 5. 流完成 -> 锁定完整结果并移除流式态
    await act(async () => {
      resolveStream(SAMPLE_EXPLAIN);
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="codediff-explain-streaming"]')).toBeNull();
    expect(container.textContent).toContain('为订单列表接口引入分页查询并同步更新前端卡片标题');
  });
});
