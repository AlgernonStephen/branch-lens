// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { VIEWPORT_PRESETS, useRepoStore } from '../../stores';
import type {
  BranchNode,
  PreviewInstance,
  SpotlightExplainRequest,
  SpotlightExplainResponse,
} from '../../types';
import { CompareStage } from './CompareStage';
import { buildSpotlightExplainCacheKey } from './hooks/useSpotlightExplain';
import { computeExplainPopoverPosition, isVisibleCssColor } from './SpotlightExplainPopover';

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
    changedFilesCount: 0,
    changedFrontendFilesCount: 0,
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

function makeExplainResponse(overrides: Partial<SpotlightExplainResponse> = {}): SpotlightExplainResponse {
  return {
    spotId: 1,
    title: '主标题排版与品牌色切换',
    summary: '主标题从无衬线暗黑字重调整为森系衬线字体，背景和字色同步切换为暖白配墨绿。',
    beforeSummary: '旧版使用 Inter 36px，纯白背景与深灰文字。',
    afterSummary: '新版使用 Playfair Display 44px，暖纸底配深林绿文字。',
    differences: [
      '字体家族由 Inter 切换为 Playfair Display 衬线体',
      '字号从 36px 提升至 44px，视觉层级更醒目',
    ],
    impact: '首屏品牌氛围更具杂志编辑感，但需留意窄屏换行高度。',
    relatedFiles: ['web/src/Hero.tsx', 'web/src/styles/theme.css'],
    provider: 'openai',
    isFallback: false,
    cached: false,
    ...overrides,
  };
}

function findButton(container: HTMLElement, text: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll('button')).find(
    (el) => el.textContent?.trim() === text,
  );
  if (!btn) throw new Error(`Button not found: ${text}`);
  return btn;
}

describe('REQ-035 SpotlightExplainPopover 纯函数定位与色值校验', () => {
  it('computeExplainPopoverPosition 按 右 → 左 → 下 → 上 → 角落 智能避让且不超出视口', () => {
    // 1. 右侧空间充足 -> right
    const rightPos = computeExplainPopoverPosition(
      { left: 100, top: 120, width: 160, height: 40 },
      360,
      320,
      1280,
      800,
    );
    expect(rightPos.placement).toBe('right');
    expect(rightPos.left).toBe(272);

    // 2. 右侧不足但左侧充足 -> left
    const leftPos = computeExplainPopoverPosition(
      { left: 900, top: 140, width: 220, height: 40 },
      360,
      320,
      1280,
      800,
    );
    expect(leftPos.placement).toBe('left');
    expect(leftPos.left).toBe(528);

    // 3. 左右都不足但下方充足 -> bottom
    const bottomPos = computeExplainPopoverPosition(
      { left: 260, top: 60, width: 320, height: 60 },
      360,
      300,
      800,
      720,
    );
    expect(bottomPos.placement).toBe('bottom');
    expect(bottomPos.top).toBe(132);

    // 4. 左右和下方都不足但上方充足 -> top
    const topPos = computeExplainPopoverPosition(
      { left: 260, top: 520, width: 320, height: 80 },
      360,
      300,
      800,
      720,
    );
    expect(topPos.placement).toBe('top');
    expect(topPos.top).toBeGreaterThanOrEqual(12);
  });

  it('isVisibleCssColor 正确过滤 transparent 与全透明 rgba，放行合法颜色', () => {
    expect(isVisibleCssColor('rgb(22, 101, 52)')).toBe(true);
    expect(isVisibleCssColor('rgba(22, 101, 52, 0.9)')).toBe(true);
    expect(isVisibleCssColor('#166534')).toBe(true);
    expect(isVisibleCssColor('transparent')).toBe(false);
    expect(isVisibleCssColor('rgba(0, 0, 0, 0)')).toBe(false);
    expect(isVisibleCssColor('rgba(255, 255, 255, 0.0)')).toBe(false);
    expect(isVisibleCssColor('')).toBe(false);
  });

  it('BL-QA-12: 640×800 窄视口走 bottom 时严格限制 maxHeight 使底栏不裁出视口，上方空间明显更大时优先翻转 top', () => {
    // 1. 复现 repro-03 场景：640×800 窄窗、顶部偏中红框（下方空间 441px > 上方 256px）-> bottom + 动态 maxHeight
    const narrowBottom = computeExplainPopoverPosition(
      { left: 20, top: 280, width: 260, height: 55 },
      368,
      480,
      640,
      800,
    );
    expect(narrowBottom.placement).toBe('bottom');
    expect(narrowBottom.top).toBe(347);
    expect(narrowBottom.maxHeight).toBeLessThanOrEqual(480);
    expect(narrowBottom.top + narrowBottom.maxHeight).toBeLessThanOrEqual(800 - 12);

    // 2. 下方放不下完整浮窗且上方空间明显更大（上方 456px vs 下方 236px）-> 自动翻转到 top
    const flipTop = computeExplainPopoverPosition(
      { left: 20, top: 480, width: 260, height: 60 },
      368,
      440,
      640,
      800,
    );
    expect(flipTop.placement).toBe('top');
    expect(flipTop.top).toBeGreaterThanOrEqual(12);
    expect(flipTop.top + flipTop.maxHeight).toBeLessThanOrEqual(800 - 12);
  });

  it('BL-QA-30: buildSpotlightExplainCacheKey 包含 repoPath / aiFingerprint / reloadNonce，避免跨仓命中旧缓存', () => {
    const req: SpotlightExplainRequest = {
      baseRef: 'main',
      targetRef: 'feat/ui',
      route: '/',
      spotId: 1,
      kind: 'style',
      label: '主标题',
      sideClicked: 'b',
    };
    const keyRepoA = buildSpotlightExplainCacheKey(req, { repoPath: '/tmp/repo-a' });
    const keyRepoB = buildSpotlightExplainCacheKey(req, { repoPath: '/tmp/repo-b' });
    const keyAiChanged = buildSpotlightExplainCacheKey(req, {
      repoPath: '/tmp/repo-a',
      aiFingerprint: 'openai|gpt-4o||1',
    });
    const keyReloaded = buildSpotlightExplainCacheKey(req, {
      repoPath: '/tmp/repo-a',
      reloadNonce: 1,
    });
    expect(keyRepoA).not.toBe(keyRepoB);
    expect(keyRepoA).not.toBe(keyAiChanged);
    expect(keyRepoA).not.toBe(keyReloaded);
  });
});

describe('REQ-035 CompareStage 实时对比红框「AI 讲解」交互闭环', () => {
  let container: HTMLDivElement;
  let root: Root;

  const originA = 'http://127.0.0.1:4411';
  const originB = 'http://127.0.0.1:4412';
  const instances: Record<string, PreviewInstance> = {
    main: makeInstance('main', originA),
    'feat/forest': makeInstance('feat/forest', originB),
  };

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

  async function mountWithTwoDiffs(onCompareSurfaceChange = vi.fn()) {
    await act(async () => {
      root.render(
        <CompareStage
          branches={[makeBranch('main', true), makeBranch('feat/forest')]}
          instances={instances}
          baseRef="main"
          targetRef="feat/forest"
          route="/"
          onRouteChange={vi.fn()}
          onCompareSurfaceChange={onCompareSurfaceChange}
          compareTargets={[]}
          hasSavedSession={false}
          onSessionSaved={vi.fn()}
          onClearSession={vi.fn()}
          viewport={VIEWPORT_PRESETS[0]}
          onViewportChange={vi.fn()}
          onBaseChange={vi.fn()}
          onTargetChange={vi.fn()}
          onSwap={vi.fn()}
          onRetryStart={vi.fn()}
          onGoAnnotate={vi.fn()}
          onBackToTree={vi.fn()}
          onOpenLogs={vi.fn()}
        />,
      );
    });

    const iframes = container.querySelectorAll('iframe');
    const winA = iframes[0].contentWindow!;
    const winB = iframes[1].contentWindow!;
    const postA = vi.spyOn(winA, 'postMessage').mockImplementation(() => {});
    const postB = vi.spyOn(winB, 'postMessage').mockImplementation(() => {});

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winA,
          origin: originA,
          data: {
            __bl: true,
            slot: 'a',
            type: 'bl:dom-snapshot',
            route: '/',
            isLoginLike: false,
            scrollHeight: 900,
            items: [
              {
                idx: 0,
                tag: 'H1',
                text: '枝镜工作台',
                x: 40,
                y: 60,
                w: 240,
                h: 48,
                bg: 'rgb(255, 255, 255)',
                color: 'rgb(17, 24, 39)',
                fontFamily: 'Inter, sans-serif',
                fontSize: '36px',
                fontWeight: '600',
                borderRadius: '0px',
                selector: 'header h1',
              },
              {
                idx: 1,
                tag: 'BUTTON',
                text: '开始体验',
                x: 40,
                y: 180,
                w: 120,
                h: 36,
                bg: 'rgb(37, 99, 235)',
                color: 'rgb(255, 255, 255)',
                borderRadius: '6px',
                selector: 'button.cta',
              },
            ],
          },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winB,
          origin: originB,
          data: {
            __bl: true,
            slot: 'b',
            type: 'bl:dom-snapshot',
            route: '/',
            isLoginLike: false,
            scrollHeight: 900,
            items: [
              {
                idx: 0,
                tag: 'H1',
                text: '枝镜工作台',
                x: 40,
                y: 60,
                w: 260,
                h: 56,
                bg: 'rgb(250, 249, 245)',
                color: 'rgb(20, 83, 45)',
                fontFamily: '"Playfair Display", serif',
                fontSize: '44px',
                fontWeight: '700',
                borderRadius: '0px',
                selector: 'header h1',
              },
              {
                idx: 1,
                tag: 'BUTTON',
                text: '探索森系主题',
                x: 40,
                y: 180,
                w: 150,
                h: 40,
                bg: 'rgb(20, 83, 45)',
                color: 'rgb(255, 255, 255)',
                borderRadius: '999px',
                selector: 'button.cta',
              },
            ],
          },
        }),
      );
    });

    return { winA, winB, postA, postB, onCompareSurfaceChange };
  }

  it('开关激活、双侧悬停同步、点击红框加载 AI 讲解（含严格去 idx + 色块 + 缓存 + 重新讲解 + 下一处 + 跳代码 + Esc 关闭）', async () => {
    const explainSpy = vi
      .spyOn(api, 'explainSpotlightDiff')
      .mockImplementation(async (payload: SpotlightExplainRequest) =>
        makeExplainResponse({
          spotId: payload.spotId,
          title: payload.spotId === 1 ? '主标题排版与品牌色切换' : '主按钮文案与圆角改版',
          summary: payload.spotId === 1 ? '主标题切为森系衬线风' : '按钮改为胶囊森绿',
        }),
      );

    const onCompareSurfaceChange = vi.fn();
    const { winA, winB, postA, postB } = await mountWithTwoDiffs(onCompareSurfaceChange);

    // 1. LiveDiffPanel 出现「AI 讲解」按钮，点击开启交互模式
    const aiBtn = container.querySelector<HTMLButtonElement>('[data-testid="live-diff-ai-explain-btn"]');
    expect(aiBtn).not.toBeNull();
    expect(aiBtn?.getAttribute('aria-pressed')).toBe('false');

    postA.mockClear();
    postB.mockClear();
    await act(async () => {
      aiBtn!.click();
    });
    expect(aiBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('[data-testid="spotlight-explain-guide"]')?.textContent).toContain(
      '悬停并点击任意红框查看 AI 对比讲解',
    );
    expect(postA).toHaveBeenCalledWith(
      expect.objectContaining({
        __bl_cmd: true,
        type: 'bl:highlight',
        interactive: true,
        hoverId: null,
      }),
      originA,
    );
    expect(postB).toHaveBeenCalledWith(
      expect.objectContaining({
        __bl_cmd: true,
        type: 'bl:highlight',
        interactive: true,
        hoverId: null,
      }),
      originB,
    );

    // 2. A 侧发送合法 bl:spotlight-hover -> 双侧同步 hoverId；伪造 origin 被丢弃
    postA.mockClear();
    postB.mockClear();
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winA,
          origin: 'https://evil.example',
          data: { __bl: true, slot: 'a', type: 'bl:spotlight-hover', id: 2 },
        }),
      );
    });
    expect(postB).not.toHaveBeenCalled();

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winA,
          origin: originA,
          data: { __bl: true, slot: 'a', type: 'bl:spotlight-hover', id: 2 },
        }),
      );
    });
    expect(postA).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'bl:highlight', interactive: true, hoverId: 2 }),
      originA,
    );
    expect(postB).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'bl:highlight', interactive: true, hoverId: 2 }),
      originB,
    );

    // 移出清空 hoverId
    postB.mockClear();
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winA,
          origin: originA,
          data: { __bl: true, slot: 'a', type: 'bl:spotlight-hover', id: null },
        }),
      );
    });
    expect(postB).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'bl:highlight', interactive: true, hoverId: null }),
      originB,
    );

    // 3. B 侧点击红框 #1 -> 请求 explainSpotlightDiff，严格不含 idx，并渲染色块、双栏摘要与关联文件
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winB,
          origin: originB,
          data: {
            __bl: true,
            slot: 'b',
            type: 'bl:spotlight-click',
            id: 1,
            rect: { left: 40, top: 60, width: 260, height: 56 },
            clientX: 120,
            clientY: 88,
          },
        }),
      );
    });

    expect(explainSpy).toHaveBeenCalledTimes(1);
    const firstPayload = explainSpy.mock.calls[0][0];
    expect(firstPayload).toMatchObject({
      baseRef: 'main',
      targetRef: 'feat/forest',
      route: '/',
      spotId: 1,
      kind: 'style',
      sideClicked: 'b',
    });
    expect(firstPayload.elementA).toBeTruthy();
    expect(firstPayload.elementB).toBeTruthy();
    expect('idx' in (firstPayload.elementA as unknown as Record<string, unknown>)).toBe(false);
    expect('idx' in (firstPayload.elementB as unknown as Record<string, unknown>)).toBe(false);

    const popover = document.body.querySelector<HTMLElement>('[data-testid="spotlight-explain-popover"]');
    expect(popover).not.toBeNull();
    expect(container.querySelector('[data-testid="spotlight-explain-guide"]')).toBeNull();
    expect(popover?.textContent).toContain('主标题排版与品牌色切换');
    expect(popover?.textContent).toContain('主标题切为森系衬线风');
    expect(popover?.textContent).toContain('Playfair Display');
    expect(popover?.textContent).toContain('web/src/Hero.tsx');
    expect(popover?.querySelector('[data-testid="spotlight-swatch-a-bg"]')).not.toBeNull();
    expect(popover?.querySelector('[data-testid="spotlight-swatch-b-bg"]')).not.toBeNull();
    expect(popover?.querySelector('[data-testid="spotlight-swatch-a-color"]')).not.toBeNull();
    expect(popover?.querySelector('[data-testid="spotlight-swatch-b-color"]')).not.toBeNull();

    // 4. 点击「重新讲解」强制携带 refresh: true 重新请求
    await act(async () => {
      document.body
        .querySelector<HTMLButtonElement>('[data-testid="spotlight-explain-refresh"]')!
        .click();
    });
    expect(explainSpy).toHaveBeenCalledTimes(2);
    expect(explainSpy.mock.calls[1][0].refresh).toBe(true);

    // 5. 点击「下一处」切换到红框 #2，向双侧发送 bl:focus（带 interactive: true）并加载 #2 讲解
    postA.mockClear();
    postB.mockClear();
    await act(async () => {
      document.body
        .querySelector<HTMLButtonElement>('[data-testid="spotlight-explain-next"]')!
        .click();
    });
    expect(postA).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'bl:focus', activeId: 2, interactive: true }),
      originA,
    );
    expect(postB).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'bl:focus', activeId: 2, interactive: true }),
      originB,
    );
    expect(explainSpy).toHaveBeenCalledTimes(3);
    expect(explainSpy.mock.calls[2][0].spotId).toBe(2);
    expect(
      document.body.querySelector('[data-testid="spotlight-explain-popover"]')?.textContent,
    ).toContain('主按钮文案与圆角改版');

    // 6. 再次点回「上一处」命中前端内存缓存，不再发起新网络请求并显示「已缓存」
    await act(async () => {
      document.body
        .querySelector<HTMLButtonElement>('[data-testid="spotlight-explain-prev"]')!
        .click();
    });
    expect(explainSpy).toHaveBeenCalledTimes(3);
    expect(
      document.body.querySelector('[data-testid="spotlight-explain-popover"]')?.textContent,
    ).toContain('已缓存');

    // 7. 按 Esc 关闭浮窗（引导胶囊恢复可见，仍保持在 AI 讲解模式）
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.body.querySelector('[data-testid="spotlight-explain-popover"]')).toBeNull();
    expect(container.querySelector('[data-testid="spotlight-explain-guide"]')).not.toBeNull();

    // 8. 再次点红框打开后点击「看代码差异」关闭浮窗并切到 code 视图
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winB,
          origin: originB,
          data: {
            __bl: true,
            slot: 'b',
            type: 'bl:spotlight-click',
            id: 1,
            rect: { left: 40, top: 60, width: 260, height: 56 },
            clientX: 120,
            clientY: 88,
          },
        }),
      );
    });
    await act(async () => {
      document.body
        .querySelector<HTMLButtonElement>('[data-testid="spotlight-explain-open-code"]')!
        .click();
    });
    expect(document.body.querySelector('[data-testid="spotlight-explain-popover"]')).toBeNull();
    expect(onCompareSurfaceChange).toHaveBeenCalledWith('code');
  });

  it('与「点选元素」及「高亮:关」保持双向互斥：互切时自动关闭另一模式并同步 interactive: false', async () => {
    vi.spyOn(api, 'explainSpotlightDiff').mockResolvedValue(makeExplainResponse());
    const { winA, postA, postB } = await mountWithTwoDiffs();

    const aiBtn = container.querySelector<HTMLButtonElement>('[data-testid="live-diff-ai-explain-btn"]')!;
    const pickBtn = container.querySelector<HTMLButtonElement>('.bl-picker-toggle')!;

    // 先关闭高亮 -> 点 AI 讲解应自动打开高亮
    await act(async () => {
      findButton(container, '高亮:开').click();
    });
    expect(findButton(container, '高亮:关')).toBeTruthy();

    await act(async () => {
      aiBtn.click();
    });
    expect(aiBtn.getAttribute('aria-pressed')).toBe('true');
    expect(findButton(container, '高亮:开')).toBeTruthy();

    // 点选红框打开浮窗后，再点「高亮:开」关闭高亮 -> 自动退出 AI 讲解、关闭浮窗并推送 interactive: false
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winA,
          origin: originA,
          data: {
            __bl: true,
            slot: 'a',
            type: 'bl:spotlight-click',
            id: 1,
            rect: { left: 40, top: 60, width: 240, height: 48 },
            clientX: 100,
            clientY: 80,
          },
        }),
      );
    });
    expect(document.body.querySelector('[data-testid="spotlight-explain-popover"]')).not.toBeNull();

    postA.mockClear();
    postB.mockClear();
    await act(async () => {
      findButton(container, '高亮:开').click();
    });
    expect(aiBtn.getAttribute('aria-pressed')).toBe('false');
    expect(document.body.querySelector('[data-testid="spotlight-explain-popover"]')).toBeNull();
    expect(postA).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'bl:highlight', interactive: false, hoverId: null }),
      originA,
    );

    // 重新开启 AI 讲解，然后点击「点选元素」 -> AI 讲解自动关闭
    await act(async () => {
      aiBtn.click();
    });
    expect(aiBtn.getAttribute('aria-pressed')).toBe('true');

    await act(async () => {
      pickBtn.click();
    });
    expect(pickBtn.getAttribute('aria-pressed')).toBe('true');
    expect(aiBtn.getAttribute('aria-pressed')).toBe('false');

    // 点选元素开启状态下点击 AI 讲解 -> 自动关闭点选元素
    await act(async () => {
      aiBtn.click();
    });
    expect(aiBtn.getAttribute('aria-pressed')).toBe('true');
    expect(pickBtn.getAttribute('aria-pressed')).toBe('false');

    // 点击引导胶囊内「退出」按钮退出 AI 讲解
    const exitBtn = container.querySelector<HTMLButtonElement>('.bl-spotlight-guide-exit')!;
    await act(async () => {
      exitBtn.click();
    });
    expect(aiBtn.getAttribute('aria-pressed')).toBe('false');
  });

  it('无 AI 密钥本地兜底显示「本地即时对比」徽章，请求失败时支持点击「重试」恢复', async () => {
    const explainSpy = vi
      .spyOn(api, 'explainSpotlightDiff')
      .mockRejectedValueOnce(new Error('网络波动'))
      .mockResolvedValueOnce(
        makeExplainResponse({
          provider: 'local',
          isFallback: true,
          summary: '本地即时分析：文字颜色与背景对比度调整。',
        }),
      );

    const { winA } = await mountWithTwoDiffs();
    const aiBtn = container.querySelector<HTMLButtonElement>('[data-testid="live-diff-ai-explain-btn"]')!;

    await act(async () => {
      aiBtn.click();
    });
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winA,
          origin: originA,
          data: {
            __bl: true,
            slot: 'a',
            type: 'bl:spotlight-click',
            id: 1,
            rect: { left: 40, top: 60, width: 240, height: 48 },
            clientX: 100,
            clientY: 80,
          },
        }),
      );
    });

    expect(document.body.querySelector('[data-testid="spotlight-explain-error"]')?.textContent).toContain(
      '网络波动',
    );

    await act(async () => {
      document.body
        .querySelector<HTMLButtonElement>('[data-testid="spotlight-explain-retry"]')!
        .click();
    });
    expect(explainSpy).toHaveBeenCalledTimes(2);
    const popoverText =
      document.body.querySelector('[data-testid="spotlight-explain-popover"]')?.textContent ?? '';
    expect(popoverText).toContain('本地即时对比');
    expect(popoverText).toContain('本地即时分析：文字颜色与背景对比度调整。');
  });

  it('BL-QA-12 & BL-QA-30: 浮窗写入动态 maxHeight 且切换 repoPath 后绝不复用旧仓库的讲解缓存', async () => {
    const prevRepo = useRepoStore.getState().repo;
    const explainSpy = vi
      .spyOn(api, 'explainSpotlightDiff')
      .mockResolvedValueOnce(makeExplainResponse({ summary: '仓库 A 的红框讲解' }))
      .mockResolvedValueOnce(makeExplainResponse({ summary: '仓库 B 的红框讲解' }));

    try {
      useRepoStore.setState({
        repo: {
          repoPath: '/tmp/repo-a',
          repoHash: 'hash-a',
          repoName: 'repo-a',
          baseBranch: 'main',
          currentBranch: 'main',
          framework: 'vite',
          packageManager: 'npm',
          detectedDevCommand: 'npm run dev',
          branches: [],
          instances: {},
        },
      });
      const { winB } = await mountWithTwoDiffs();
      const aiBtn = container.querySelector<HTMLButtonElement>('[data-testid="live-diff-ai-explain-btn"]')!;
      await act(async () => {
        aiBtn.click();
      });

      const dispatchClick = async () => {
        await act(async () => {
          window.dispatchEvent(
            new MessageEvent('message', {
              source: winB,
              origin: originB,
              data: {
                __bl: true,
                slot: 'b',
                type: 'bl:spotlight-click',
                id: 1,
                rect: { left: 20, top: 280, width: 260, height: 55 },
                clientX: 100,
                clientY: 300,
              },
            }),
          );
        });
      };

      await dispatchClick();
      const popover = document.body.querySelector<HTMLElement>('[data-testid="spotlight-explain-popover"]');
      expect(popover).not.toBeNull();
      expect(popover?.style.maxHeight).toMatch(/^\d+px$/);
      expect(popover?.textContent).toContain('仓库 A 的红框讲解');
      expect(explainSpy).toHaveBeenCalledTimes(1);

      // 切换仓库后再次点击相同 spotId，必须重新请求而非命中仓库 A 缓存
      await act(async () => {
        useRepoStore.setState({
          repo: {
            repoPath: '/tmp/repo-b',
            repoHash: 'hash-b',
            repoName: 'repo-b',
            baseBranch: 'main',
            currentBranch: 'main',
            framework: 'vite',
            packageManager: 'npm',
            detectedDevCommand: 'npm run dev',
            branches: [],
            instances: {},
          },
        });
      });
      await dispatchClick();
      expect(explainSpy).toHaveBeenCalledTimes(2);
      expect(
        document.body.querySelector('[data-testid="spotlight-explain-popover"]')?.textContent,
      ).toContain('仓库 B 的红框讲解');
    } finally {
      await act(async () => {
        useRepoStore.setState({ repo: prevRepo });
      });
    }
  });

  it('REQ-042 红框 AI 讲解真流式逐字渲染（status -> 增量 delta 部分字段 + 光标 -> done 锁定）与后台 spotlight-batch 静默预热', async () => {
    vi.useFakeTimers();
    try {
      const preloadSpy = vi.spyOn(api, 'preloadAi').mockResolvedValue({ ok: true, status: 'started' });

      let streamHandlers: Parameters<typeof api.streamSpotlightExplain>[1] | undefined;
      let resolveStream!: (res: SpotlightExplainResponse) => void;
      const streamSpy = vi
        .spyOn(api, 'streamSpotlightExplain')
        .mockImplementation((_payload, handlers) => {
          streamHandlers = handlers;
          return new Promise<SpotlightExplainResponse>((resolve) => {
            resolveStream = resolve;
          });
        });

      const { winB } = await mountWithTwoDiffs();

      // 1. 扫出 2 处红框后 500ms 防抖触发 spotlight-batch 后台预加载
      await act(async () => {
        vi.advanceTimersByTime(520);
      });
      expect(preloadSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'spotlight-batch',
          baseRef: 'main',
          targetRef: 'feat/forest',
          route: '/',
          spots: expect.arrayContaining([
            expect.objectContaining({ spotId: 1, kind: 'style' }),
            expect.objectContaining({ spotId: 2, kind: 'changed' }),
          ]),
        }),
      );

      // 2. 开启 AI 讲解并点击红框 #1 -> 走 streamSpotlightExplain
      const aiBtn = container.querySelector<HTMLButtonElement>('[data-testid="live-diff-ai-explain-btn"]')!;
      await act(async () => {
        aiBtn.click();
      });
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent('message', {
            source: winB,
            origin: originB,
            data: {
              __bl: true,
              slot: 'b',
              type: 'bl:spotlight-click',
              id: 1,
              rect: { left: 40, top: 60, width: 260, height: 56 },
              clientX: 120,
              clientY: 88,
            },
          }),
        );
      });

      expect(streamSpy).toHaveBeenCalledTimes(1);
      expect(document.body.querySelector('[data-testid="spotlight-explain-loading"]')).not.toBeNull();

      // 3. 收到首条 status -> 展示真实阶段文案
      await act(async () => {
        streamHandlers?.onStatus?.('正在生成 AI 红框讲解…');
      });
      expect(document.body.querySelector('[data-testid="spotlight-stream-status"]')?.textContent).toContain(
        '正在生成 AI 红框讲解…',
      );

      // 4. 收到首个部分 JSON delta -> 立刻退出干转圈并逐字呈现正文 + 光标
      await act(async () => {
        streamHandlers?.onDelta?.('{"title":"主标题森系升级","summary":"主标题切换为暖白配深林绿');
      });
      const streamingEl = document.body.querySelector('[data-testid="spotlight-explain-streaming"]');
      expect(streamingEl).not.toBeNull();
      expect(document.body.querySelector('[data-testid="spotlight-explain-popover"]')?.textContent).toContain(
        '主标题森系升级',
      );
      expect(streamingEl?.textContent).toContain('主标题切换为暖白配深林绿');
      expect(document.body.querySelector('[data-testid="spotlight-stream-cursor"]')).not.toBeNull();

      // 5. 续接差异要点与影响
      await act(async () => {
        streamHandlers?.onDelta?.(
          '","beforeSummary":"原版深灰无衬线","afterSummary":"对比版衬线深林绿","differences":["字号放大至 44px"]}',
        );
      });
      expect(streamingEl?.textContent).toContain('原版深灰无衬线');
      expect(streamingEl?.textContent).toContain('字号放大至 44px');

      // 6. 收到 done -> 锁定最终结果，移除流式态并缓存
      const finalResp = makeExplainResponse({ title: '主标题森系升级（最终版）' });
      await act(async () => {
        streamHandlers?.onDone?.(finalResp, false);
        resolveStream(finalResp);
        await Promise.resolve();
      });
      expect(document.body.querySelector('[data-testid="spotlight-explain-streaming"]')).toBeNull();
      expect(document.body.querySelector('[data-testid="spotlight-explain-popover"]')?.textContent).toContain(
        '主标题森系升级（最终版）',
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
