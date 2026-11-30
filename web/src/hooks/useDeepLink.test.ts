// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import {
  useAnnotationStore,
  useCompareStore,
  useRepoStore,
  useUiStore,
} from '../stores';
import type { BranchNode, RepoTreeResponse } from '../types';
import { parseDeepLinkParams, useDeepLink } from './useDeepLink';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeBranch(ref: string, isBase = false): BranchNode {
  return {
    ref,
    label: ref,
    sha: `${ref}-sha`,
    shortSha: ref.slice(0, 7),
    subject: 'commit',
    author: 'dev',
    date: '2026-11-28T00:00:00Z',
    relativeDate: '刚刚',
    isWorkingTree: ref === '__working__',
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
    changedFilesCount: 0,
    changedFrontendFilesCount: 0,
    changedFiles: [],
    recentCommits: [],
  };
}

function makeRepo(): RepoTreeResponse {
  return {
    repoPath: '/tmp/demo',
    repoHash: 'aabbccddeeff',
    repoName: 'demo',
    baseBranch: 'main',
    currentBranch: 'feat/demo',
    framework: 'vite',
    packageManager: 'npm',
    detectedDevCommand: 'npm run dev',
    branches: [
      makeBranch('main', true),
      makeBranch('feat/demo'),
      makeBranch('__working__'),
    ],
    trunkCommits: [
      {
        sha: '1111111aaaa',
        shortSha: '1111111',
        subject: 'init',
        author: 'dev',
        date: '2026-11-20T00:00:00Z',
        relativeDate: '8 天前',
      },
    ],
    instances: {},
  };
}

const DeepLinkHarness: React.FC = () => {
  useDeepLink();
  return null;
};

describe('REQ-010 useDeepLink URL 深链接白名单解析与单次直达跳转', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState({}, '', '/');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useUiStore.setState({ mode: 'tree' });
    useCompareStore.setState({
      compareBaseRef: null,
      compareTargetRef: null,
      route: '/',
      compareSurface: 'visual',
      codeDiffMode: 'plain',
      compareTargets: [],
      allRoutes: [],
      changeSummary: null,
    });
    useAnnotationStore.setState({
      annotation: null,
      annotating: false,
      annotateError: null,
    });
    useRepoStore.setState({
      booting: false,
      repo: makeRepo(),
      instances: {},
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    window.history.replaceState({}, '', '/');
  });

  it('parseDeepLinkParams 严格执行白名单，拦截非法分支名与非站内路由', () => {
    const valid = parseDeepLinkParams(
      '?host=harness-panel&mode=compare&base=main&target=__working__&surface=code&codeDiffMode=plain&route=/orders/42',
    );
    expect(valid).toEqual({
      mode: 'compare',
      base: 'main',
      target: '__working__',
      surface: 'code',
      codeDiffMode: 'plain',
      route: '/orders/42',
    });

    const malicious = parseDeepLinkParams(
      '?mode=exec&base=-evil&target=feat..bad&surface=iframe&codeDiffMode=raw&route=//evil.com/phish',
    );
    expect(malicious).toEqual({});

    expect(parseDeepLinkParams('?route=/%2fevil.com').route).toBeUndefined();
    expect(parseDeepLinkParams('?route=/%5cevil').route).toBeUndefined();
    expect(parseDeepLinkParams('?route=https://evil.com').route).toBeUndefined();
    expect(parseDeepLinkParams('?route=/foo\\bar').route).toBeUndefined();
    expect(parseDeepLinkParams('?base=bad ref&target=feat@{0}').base).toBeUndefined();
    expect(parseDeepLinkParams('?base=bad ref&target=feat@{0}').target).toBeUndefined();
  });

  it('mode=chronicle 直达开发历程模式且绝不拉起任何预览服务', async () => {
    const startSpy = vi.spyOn(api, 'startInstance').mockResolvedValue({} as never);
    window.history.replaceState({}, '', '/?host=harness-panel&mode=chronicle');

    await act(async () => {
      root.render(React.createElement(DeepLinkHarness));
    });

    expect(useUiStore.getState().mode).toBe('chronicle');
    expect(startSpy).not.toHaveBeenCalled();
  });

  it('mode=compare&surface=code&codeDiffMode=code 直达后端代码差异，保留显式 route 且不启动视觉预览实例', async () => {
    const startSpy = vi.spyOn(api, 'startInstance').mockResolvedValue({} as never);
    const targetsSpy = vi.spyOn(api, 'getCompareTargets').mockResolvedValue({
      baseRef: 'main',
      targetRef: 'feat/demo',
      recommendedRoute: '/auto-picked',
      targets: [],
      hasSavedSession: false,
    });
    window.history.replaceState(
      {},
      '',
      '/?host=harness-panel&mode=compare&base=main&target=feat/demo&surface=code&codeDiffMode=code&route=/orders/42',
    );

    await act(async () => {
      root.render(React.createElement(DeepLinkHarness));
    });

    expect(useUiStore.getState().mode).toBe('compare');
    expect(useCompareStore.getState().compareSurface).toBe('code');
    expect(useCompareStore.getState().codeDiffMode).toBe('code');
    expect(useCompareStore.getState().compareBaseRef).toBe('main');
    expect(useCompareStore.getState().compareTargetRef).toBe('feat/demo');
    expect(useCompareStore.getState().route).toBe('/orders/42');
    expect(targetsSpy).toHaveBeenCalledWith('main', 'feat/demo');
    expect(startSpy).not.toHaveBeenCalled();
  });

  it('mode=compare&surface=visual 进入可视化对比且显式 route 不被 recommendedRoute 覆盖', async () => {
    vi.spyOn(api, 'getCompareTargets').mockResolvedValue({
      baseRef: 'main',
      targetRef: 'feat/demo',
      recommendedRoute: '/recommended-other',
      targets: [],
      hasSavedSession: false,
      changeSummary: {
        totalFiles: 2,
        frontendFiles: 2,
        backendFiles: 0,
        configOrTestFiles: 0,
        mode: 'visual',
      },
    });
    const startSpy = vi.spyOn(api, 'startInstance').mockImplementation(async ({ ref }) => ({
      id: ref,
      ref,
      sha: 'aaa',
      label: ref,
      status: 'ready',
      statusMessage: '就绪',
      upstreamPort: 4410,
      proxyPort: 4411,
      previewUrl: 'http://127.0.0.1:4411',
      worktreePath: null,
      startedAt: 1,
      lastUsedAt: 1,
      logs: [],
    }));
    window.history.replaceState(
      {},
      '',
      '/?host=harness-panel&mode=compare&base=main&target=feat/demo&surface=visual&route=/checkout',
    );

    await act(async () => {
      root.render(React.createElement(DeepLinkHarness));
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(useUiStore.getState().mode).toBe('compare');
    expect(useCompareStore.getState().compareSurface).toBe('visual');
    expect(useCompareStore.getState().route).toBe('/checkout');
    expect(startSpy).toHaveBeenCalledTimes(2);
  });

  it('mode=compare&surface=matrix 与 mode=annotate 及 mode=tree 均准确切换，并保留显式 route', async () => {
    vi.spyOn(api, 'getCompareTargets').mockResolvedValue({
      baseRef: 'main',
      targetRef: 'feat/demo',
      recommendedRoute: '/auto',
      targets: [],
      hasSavedSession: false,
    });
    const annotateSpy = vi.spyOn(api, 'runAnnotation').mockResolvedValue({
      cacheKey: 'k1',
      cached: false,
      baseRef: 'main',
      baseSha: '1111111',
      targetRef: 'feat/demo',
      targetSha: '2222222',
      route: '/pricing',
      viewport: { width: 1280, height: 800 },
      imageSize: { width: 1280, height: 800 },
      baseImageUrl: '/b.png',
      targetImageUrl: '/t.png',
      diffImageUrl: '/d.png',
      annotatedImageUrl: '/a.png',
      totalDiffRatio: 0.1,
      summary: 'ok',
      highlights: [],
      regions: [],
      changedFiles: [],
      aiPowered: false,
      createdAt: '2026-11-28T00:00:00Z',
    });

    // matrix
    window.history.replaceState(
      {},
      '',
      '/?mode=compare&base=main&target=feat/demo&surface=matrix',
    );
    await act(async () => {
      root.render(React.createElement(DeepLinkHarness));
    });
    expect(useUiStore.getState().mode).toBe('compare');
    expect(useCompareStore.getState().compareSurface).toBe('matrix');

    // 重新挂载测试 annotate
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    window.history.replaceState(
      {},
      '',
      '/?mode=annotate&base=main&target=feat/demo&route=/pricing',
    );
    await act(async () => {
      root.render(React.createElement(DeepLinkHarness));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(useUiStore.getState().mode).toBe('annotate');
    expect(useCompareStore.getState().route).toBe('/pricing');
    expect(annotateSpy).toHaveBeenCalledWith(expect.objectContaining({ route: '/pricing' }));

    // 重新挂载测试 tree
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    window.history.replaceState({}, '', '/?mode=tree&base=1111111&target=__working__');
    await act(async () => {
      root.render(React.createElement(DeepLinkHarness));
    });
    expect(useUiStore.getState().mode).toBe('tree');
    expect(useCompareStore.getState().compareBaseRef).toBe('1111111aaaa');
    expect(useCompareStore.getState().compareTargetRef).toBe('__working__');
  });

  it('缺失或不存在分支温和回退且深链接仅首次执行一次，不覆盖后续手动操作', async () => {
    const startSpy = vi.spyOn(api, 'startInstance').mockResolvedValue({} as never);
    useRepoStore.setState({ booting: true, repo: null });
    window.history.replaceState(
      {},
      '',
      '/?mode=compare&base=non-existent-base&target=non-existent-target',
    );

    await act(async () => {
      root.render(React.createElement(DeepLinkHarness));
    });
    // booting 期间不触发
    expect(useUiStore.getState().mode).toBe('tree');

    // 初始化完成拿到 repo 后触发一次：base 回退到 main，不存在的 target 温和降级不抛错
    await act(async () => {
      useRepoStore.setState({ booting: false, repo: makeRepo() });
    });
    expect(useUiStore.getState().mode).toBe('compare');
    expect(useCompareStore.getState().compareBaseRef).toBe('main');
    expect(useCompareStore.getState().compareTargetRef).toBeNull();
    expect(startSpy).not.toHaveBeenCalled();

    // 用户手动切回 tree 后再发生 repo 刷新，绝不能被深链接覆盖回 compare
    await act(async () => {
      useUiStore.getState().setMode('tree');
      useRepoStore.setState({ repo: makeRepo() });
    });
    expect(useUiStore.getState().mode).toBe('tree');
  });

  it('BL-QA-04: REQ-032 已删 --no-ff 合并分支精确 40 位 SHA 深链保留 base/target 而不被清空', async () => {
    const baseSha = '1234567890abcdef1234567890abcdef12345678';
    const targetSha = 'fedcba0987654321fedcba0987654321fedcba09';
    const startSpy = vi.spyOn(api, 'startInstance').mockResolvedValue({} as never);
    const targetsSpy = vi.spyOn(api, 'getCompareTargets').mockResolvedValue({
      baseRef: baseSha,
      targetRef: targetSha,
      recommendedRoute: '/',
      targets: [],
      hasSavedSession: false,
    });
    window.history.replaceState(
      {},
      '',
      `/?mode=compare&base=${baseSha}&target=${targetSha}&surface=code`,
    );

    await act(async () => {
      root.render(React.createElement(DeepLinkHarness));
    });

    expect(useUiStore.getState().mode).toBe('compare');
    expect(useCompareStore.getState().compareSurface).toBe('code');
    expect(useCompareStore.getState().compareBaseRef).toBe(baseSha);
    expect(useCompareStore.getState().compareTargetRef).toBe(targetSha);
    expect(targetsSpy).toHaveBeenCalledWith(baseSha, targetSha);
    expect(startSpy).not.toHaveBeenCalled();
  });
});
